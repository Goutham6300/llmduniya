# Database Agent & Worker Threads — Architecture & Workflow

This document describes two things:

1. **The Database Monitoring Agent** — what it is, how a request flows through it, the tools it has, and the safety rules.
2. **All worker threads / off-main-thread work** in the application — what runs off the event loop, how each is spawned and managed, and how to reason about them.

> Source of truth for this doc: `agents/`, `agentWorker.js`, `services/embedding.js`, `services/embeddingWorker.js`, `services/embedder.js`, `speechAudio.js`, `routes/admin.js`, `admin.html`, `server.js`.

---

## Part 1 — Off-main-thread map (at a glance)

The Node.js main thread runs Express and handles HTTP requests. Anything CPU-heavy or long-running is pushed off it so chat streaming (TTFB) and normal requests stay responsive.

| # | Offload | Mechanism | Producer file | Worker file | Used by |
|---|---------|-----------|---------------|-------------|---------|
| 1 | **Embedding inference** (MiniLM) | `worker_threads.Worker` | `services/embedding.js` | `services/embeddingWorker.js` | memory, semantic index, codebase index |
| 2 | **Embedding facade** ("Librarian") | delegates to #1 (no 2nd model load) | `services/embedder.js` | reuses `embeddingWorker.js` | `services/semanticIndex.js`, seed scripts |
| 3 | **DB Monitoring Agent** (LLM + DB tools) | `worker_threads.Worker` | `agentWorker.js` | `agents/worker.js` → `agents/agent.js` | admin chat endpoint |
| 4 | **Audio transcode** (ffmpeg) | `child_process.spawn` (not a thread) | `speechAudio.js` | external `ffmpeg-static` binary | speech audio pipeline |
| — | Background timers | `setInterval(...).unref()` | `server.js` | — | purge speech audio, etc. |

Only **#1/#2** and **#3** are `worker_threads`. #4 is a separate OS process; timers are the main thread but `unref()`'d so they don't hold the loop open.

---

## Part 2 — Embedding worker thread (`services/embedding.js`)

### Purpose
Run `Xenova/all-MiniLM-L6-v2` (384-dim, mean-pooled, L2-normalized) ONNX inference off the main loop. Loading the ~80 MB model and running inference are both CPU-bound; doing them inline would stall chat streaming.

### Lifecycle
- **Spawn**: lazily on first `runOnWorker()` call, or eagerly at boot via `warmupEmbedder()` (called from `server.js`).
- **Warm**: `warmupEmbedder()` posts `{ type: 'warmup' }` so the model downloads/loads during boot, not on a live request.
- **Idle**: after each reply, if nothing else is pending, the worker is `unref()`'d so the process can exit if nothing else keeps it alive. It is `ref()`'d again while a request is in-flight.
- **Failure**: on `error`/non-zero `exit`, all pending calls are rejected and `workerDisabled = true`; the facade falls back to **inline** inference (`inlineEmbed`) so embeddings still work (slower).
- **Request correlation**: monotonically increasing `id`; `pending = Map<id, {resolve, reject}>`.

### Protocol
```
main -> worker : { id, type: 'warmup' }            -> { id, ok: true }
main -> worker : { id, type: 'embed', text }       -> { id, ok: true, embedding: number[384] }
                                                 -> { id, ok: false, error }
```
Input text is normalized and truncated to **1500 chars**.

### Facade: `services/embedder.js` ("Librarian")
A 384-dim contract wrapper. To avoid loading the model **twice**, it **delegates** to `services/embedding.js` (the same warm worker) instead of creating its own. It exposes `EMBEDDING_DIM = 384`, `MODEL_ID`, `warmup()`, `generateEmbedding(text)`. If the delegate is unavailable it falls back to an inline `@huggingface/transformers` pipeline.

### Consumers
- `services/memory.js` — memory recall/store (wrapped in `withTimeout`).
- `services/semanticIndex.js` — the codebase vector index (`project_embeddings`).
- `scripts/seed-cves.js` — seeding.

---

## Part 3 — The Database Monitoring Agent

### 3.1 What it is
A **read-only**, LLM-driven agent that answers questions about and monitors the application's Postgres database (users, usage/cost, security events, messages, DB health, and — via generic introspection — **any** table). It can **propose** actions (e.g. flag a user, kill a query) but can never execute them; a human must approve.

- **Model**: DeepSeek via the OpenAI-compatible SDK (`baseURL: https://api.deepseek.com`, default model `deepseek-chat`, override with `AGENT_MODEL`).
- **Wiring**: `admin.html` (Agent Actions tab) → `POST {ADMIN_PATH}/api/agent/chat` → `agentWorker.chat()` → `agents/worker.js` → `agents/agent.js#chatWithAgent()` → `agents/tools.js`.

### 3.2 End-to-end request flow

```
Browser (admin.html "Database Monitoring Agent" chat)
   │  POST {ADMIN_PATH}/api/agent/chat   { history: [{role, content}...] }
   ▼
routes/admin.js  (requireAdmin + rate limit)          ── MAIN THREAD
   │  filters/trim history (≤20 turns, ≤4000 chars each)
   │  await agentWorker.chat(clean)                    ── hands off to WORKER THREAD
   ▼
agentWorker.js  (main-thread manager)
   │  posts { id, type:'chat', history } to the worker
   ▼
agents/worker.js  (WORKER THREAD)                      ── OFF THE EVENT LOOP
   │  calls chatWithAgent(history)
   ▼
agents/agent.js#runLoop()
   │  system prompt + history → loop:
   │     DeepSeek chat.completions(tools)
   │       ├─ if tool_calls → run handler in agents/tools.js → feed results back → loop
   │       └─ if no tool_calls → return { report(markdown), steps, tokens, stopped }
   ▼
agents/tools.js  handlers
   │  read-only queries via pg Pool (ro) + proposals via proposer Pool
   ▼
Postgres
   │
   ▲ result bubbles back up:
   │   worker →{id, ok:true, result}→ agentWorker → resolves promise
   ▼
routes/admin.js
   │  compute costInr (deepseek-flash tier) · log run to `logs` (model='agent-monitor')
   ▼
Browser renders reply as sanitized Markdown (marked + DOMPurify)
```

### 3.3 The agent loop (`agents/agent.js`)

`runLoop(history)` is the shared engine; `chatWithAgent(history)` and `runMonitor(task)` both call it.

**Hard limits (enforced by the harness, not the prompt):**

| Limit | Value | Effect |
|-------|-------|--------|
| `MAX_STEPS` | 15 | max model↔tool round-trips per turn |
| `MAX_REPEAT` | 3 | same tool+args failing 3× → blocked |
| `MAX_TOTAL_TOKENS` | 150,000 | stop before overspending |
| `DEADLINE_MS` | 120,000 | wall-clock cap per run |
| `MAX_HISTORY` | 20 | last N chat turns kept for context |

**Each iteration:**
1. Call DeepSeek with `tools` and `tool_choice: auto`.
2. Accumulate `inputTokens` / `outputTokens` (from `resp.usage`).
3. If the assistant returns **no** `tool_calls` → finished; return the markdown report + usage.
4. Else, for each tool call: parse arguments, run the handler, push a `role:'tool'` message. Errors are caught, counted for `MAX_REPEAT`, and returned to the model as text (it can adapt).

### 3.4 Tools (`agents/tools.js`)

**Curated views & health (PII-masked):**
- `get_log_summary` — security events by level + top event types.
- `get_error_logs` — recent security events (messages truncated + masked).
- `get_user_stats` — totals, new signups, wallet/credits (no PII).
- `find_suspicious_ips` — IPs with many high/medium events.
- `get_message_stats` — volume by role, avg length, top chats (no content).
- `get_usage_stats` — model call volume, tokens, cost (INR) by model.
- `get_blocked_ips` — active IP blocks.
- `check_db_health` — connections, long queries, locks, cache hit, DB size.

**Generic introspection (read the whole DB):**
- `list_tables` — every table/view in `public` with type, column count, row estimate.
- `describe_table` — columns + exact row count for one relation.
- `query_table` — read-only aggregate/SELECT on **one** table (validated).

**Action (proposal only):**
- `propose_action` — insert a **pending** row into `agent_actions` (`flag_user`, `kill_query`).

**Curated views** (created by `agents/setup.sql`, anonymized over real tables):
`agent_security_events_v`, `agent_usage_logs_v`, `agent_users_v`, `agent_messages_v`, `agent_blocked_ips_v`.

### 3.5 `query_table` safety model
Guarantees it can never mutate data or escape the sandbox:
1. **Table allow-list** — table name must match a real relation in `information_schema.tables` (cached).
2. **Identifier regex** — names must be `^[A-Za-z_][A-Za-z0-9_]*$` (no schema dot in `query_table`).
3. **Danger filter** — `;`, NUL, `--`, `/* */` rejected in `where`/`columns`/`group_by`/`order_by`.
4. **Only `SELECT`** is ever built (the tool constructs the statement; the model never writes raw SQL).
5. **Row cap** — `limit` clamped to 1–200.
6. **Read-only pool** — queries run on the `ro` pool with `statement_timeout: 5000ms`.
7. **Masking** — result sets are labeled untrusted; PII masked before reporting.

### 3.6 Pools & privileges (`agents/tools.js`)
Two separate `pg.Pool`s:
- **`ro`** (read-only): `AGENT_RO_URL`, falls back to `DATABASE_URL`. `max: 3`, `statement_timeout: 5000`.
- **`proposer`** (insert-only): `AGENT_PROPOSER_URL`, falls back to `DATABASE_URL`. `max: 1`.

In production, point these at dedicated low-privilege roles created by `agents/setup.sql` (`agent_readonly`, `agent_proposer`). In local/dev they reuse `DATABASE_URL`.

### 3.7 Human approval (`agent_actions`)
The agent can only **insert** a `pending` proposal. Approval is a separate, admin-only path in `routes/admin.js`:

| Endpoint | Purpose |
|----------|---------|
| `GET  {ADMIN_PATH}/api/agent-actions?status=` | list proposals by status |
| `POST {ADMIN_PATH}/api/agent-actions/:id/approve` | claim (row must be `pending`) → run fixed SQL → `done` |
| `POST {ADMIN_PATH}/api/agent-actions/:id/reject` | mark `rejected` |
| `POST {ADMIN_PATH}/api/agent/chat` | conversational turn (worker thread) |
| `GET  {ADMIN_PATH}/api/agent/stats?hours=` | cost/usage summary for the agent |

`agent_actions` columns: `id uuid, run_id text, action text, params jsonb, reason text, status text, created_at timestamptz, decided_by text, decided_at timestamptz`. Status lifecycle: `pending → approved → done` (or `rejected` / `failed`). Executors use **fixed, parameterized SQL**; the execute-once guarantee is the `UPDATE ... WHERE status='pending' RETURNING` claim.

### 3.8 Cost tracking
Each chat turn returns `inputTokens`, `outputTokens`, `totalTokens`, and `costInr`. Cost uses the `deepseek-flash` price tier (`inrFor('deepseek-flash', …)`) since `deepseek-chat` isn't in the app catalog. Every run is logged to the `logs` table with `model = 'agent-monitor'` so it appears in usage dashboards; `GET /api/agent/stats` aggregates it.

### 3.9 Output formatting
The system prompt requires GitHub-flavored Markdown (bold summary, `##` sections, bullet lists, tables). The admin UI renders assistant replies via `marked` + `DOMPurify` (sanitized) with CSS for headings/tables/code; user messages render as escaped plain text.

### 3.10 Configuration
| Env | Default | Meaning |
|-----|---------|---------|
| `AGENT_MODEL` | `deepseek-chat` | model slug |
| `DEEPSEEK_API_KEY` | falls back to `DEEPSEEK_KEY_1` | API key |
| `AGENT_RO_URL` | falls back to `DATABASE_URL` | read-only pool |
| `AGENT_PROPOSER_URL` | falls back to `DATABASE_URL` | insert-only pool |
| `AGENT_ACTOR` | `monitor-agent` | actor recorded in audit for `flag_user` |

---

## Part 4 — The Agent worker thread (`agentWorker.js` ↔ `agents/worker.js`)

### Why a worker thread
The agent does network I/O (DeepSeek) plus many DB queries per turn. Running it on the main thread could stall other requests. The worker keeps the event loop free and isolates agent state.

Note: `agents/` is an **ESM** package (`agents/package.json` `"type": "module"`); the server is **CommonJS**. The manager bridges them via `worker_threads` (the worker inherits ESM resolution by being loaded as `agents/worker.js`).

### `agentWorker.js` (main-thread manager)
- **`spawn()`** — `new Worker(agents/worker.js, { cwd: agents, env, resourceLimits: { maxOldGenerationSizeMb: 256 } })`.
- **Env bridge** — `ensureEnv()` sets `AGENT_RO_URL ← DATABASE_URL` and `DEEPSEEK_API_KEY ← DEEPSEEK_KEY_1` if unset, so the worker/agent can run.
- **Correlation** — `pending = Map<id, {resolve,reject,timer}>`; each request gets a fresh `crypto.randomUUID()` id and a **150 s timeout**.
- **Resilience** — on worker `error` or non-zero `exit`, all in-flight requests are rejected and the worker is **auto-respawned** (500 ms debounce). `{ fatal: true }` messages from the worker also trigger respawn.
- **Lifecycle hooks** — `warm()` at boot (`server.js`), `stop()` on `SIGTERM`/`SIGINT`.
- **API** — `chat(history)`, `monitor(task)`, `warm()`, `stop()`.

### `agents/worker.js` (the thread)
- Listens on `parentPort`.
- `{ type: 'chat', history }` → `chatWithAgent(history)`.
- `{ type: 'monitor', task }` → `runMonitor(task)`.
- Posts `{ id, ok: true, result }` or `{ id, ok: false, error }`; uncaught errors/rejections are reported as `{ fatal: true }`.

### Sequence (single chat turn)
```
admin POST /api/agent/chat
  → agentWorker.chat(history)
     → [worker] chatWithAgent → runLoop → DeepSeek + tools
     ← result { report, inputTokens, outputTokens, steps, stopped }
  → costInr computed, run logged to `logs`
  → JSON response { reply, runId, steps, stopped, inputTokens, outputTokens, totalTokens, costInr }
```

---

## Part 5 — Audio transcode (`speechAudio.js`) — not a thread
Uses `child_process.spawn(ffmpeg-static)` to transcode audio (WAV buffer in, output chunks out). This is a **separate OS process**, so the CPU work is still off the Node event loop, but it is not a `worker_thread` and shares no memory. Treat it as a third offload class when profiling: three workers + one child process can run concurrently.

---

## Part 6 — Operational notes
- **Startup**: `server.js` warms the embedding worker (`services/embedder.warmup()`) and the agent worker (`agentWorker.warm()`), both non-fatal.
- **Shutdown**: `SIGTERM`/`SIGINT` calls `agentWorker.stop()`; the embedding worker `unref()`s itself when idle.
- **Failure isolation**: embedding falls back inline; the agent worker respawns; chat requests get a 500 rather than hanging (timeout).
- **Data snapshot observed during docs**: `users≈7, messages≈263, chats≈72, logs≈196, security_events=0, payments=0, blocked_ips=0, admin_audit≈10`. `security_events` being empty means the agent's security findings will be "none" until the app records events.

### File map
```
agents/
  agent.js        agent loop (limits, tools schema, runMonitor/chatWithAgent, CLI)
  tools.js        tool definitions + handlers, safe query_table, ro/proposer pools
  worker.js       worker_threads entrypoint (chat/monitor jobs)
  approvals.js    standalone Express approval routes (optional; admin.js is canonical)
  setup.sql       views, roles, agent_actions
  package.json    { "type": "module" }
agentWorker.js    main-thread manager: spawn, correlate, timeout, respawn, stop
services/
  embedding.js         embedding facade + worker manager (fallback inline)
  embeddingWorker.js   MiniLM inference worker thread
  embedder.js          "Librarian" 384-dim facade delegating to embedding.js
routes/admin.js       agent endpoints (chat/stats/actions) — requireAdmin
admin.html            Agent Actions tab: chat UI, markdown render, approvals
```
