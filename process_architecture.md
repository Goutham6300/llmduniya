# Advanced Process Architecture: Chat & Autonomous Agent Engines

> [!NOTE]
> This document maps the complete technical lifecycle of LLMDuniya's two primary execution engines: **Playground Chat** (`POST /api/chat`) and the **Autonomous Coding Agent** (`POST /api/agent/code`). It details every verification, security scan, token budget calculation, and sandbox isolation step performed before, during, and after model actions.

---

## 1. System Topology Overview

```mermaid
flowchart TD
    Client["Client Interface\n(Playground / Agent Workspace)"]
    
    subgraph Gateway["Pre-Flight Gateway & Security Shield"]
        Auth["1. Auth & Identity\n(Session Cookie / SHA-256 API Key)"]
        Rate["2. Rate Limiting\n(Redis / In-Memory Bucket)"]
        SIEM["3. SIEM & Injection Scanner\n(checkAttack: Delimiter, SQLi, XSS, SSRF, Jailbreak)"]
        Sanitize["4. Input Sanitizer\n(Zero-width strip, null-byte purge)"]
        ModelPolicy["5. Model Policy & Context Window\n(Rough tokenizer, Context Limits, Auto-Summarizer)"]
        WalletReserve["6. Atomic Balance Reservation\n(inrFor: USD × 96 × 1.30, Free Model Bypass)"]
    end

    subgraph ChatEngine["Chat Streaming Engine (/api/chat)"]
        MemRAG["Semantic Memory Retrieval\n(all-MiniLM-L6-v2 Embeddings)"]
        PromptAssembler["System Prompt Assembler\n(User Preferences: Style, Depth, Format)"]
        ChatRouter["Provider Dispatcher\n(OpenAI, Anthropic, DeepSeek, Grok, Gemini, Local Ollama)"]
        StreamHandler["SSE Streamer & Usage Collector\n(TTFT / TTCO Metrics, Chunks)"]
    end

    subgraph AgentEngine["Autonomous Agent Engine (/api/agent/code)"]
        ProjectLock["Concurrency Lock\n(1 Run per Project)"]
        CodeRAG["Packed files (20k chars)\n+ excerpts only if a file was left out"]
        SecAudit["One global_knowledge query\n(4 rows: WSTG, ASVS, cheat sheets, CVEs)"]
        E2BSandbox["E2B Sandbox\n(/home/user/project_<id>/)"]
        SupplyGate["Supply-Chain Gate\n(PATH Shim for npm/pip install)"]
        AgentLoop["8-step loop\n(packed files are not reread into the prompt)"]
    end

    subgraph Persistence["Post-Action Settlement & Persistence"]
        Settle["Wallet Settlement & Refund\n(Actual Token Cost Calculation)"]
        DBStore["PostgreSQL Storage\n(AES-256-GCM Encrypted Messages / User Files)"]
        Logs["Audit & Telemetry Logs\n(Cost INR, Token Breakdown, TTFT)"]
    end

    Client --> Gateway
    Gateway -->|Interactive Chat| ChatEngine
    Gateway -->|Project Code Task| AgentEngine
    ChatEngine --> Persistence
    AgentEngine --> Persistence
    Persistence --> Client
```

---

## 2. Pre-Flight Phase: What Happens *Before* Any Action

Before any request touches an LLM or touches a file, it passes through 7 rigorous gates:

| Step | Gate / Component | Purpose | Action on Failure |
| :--- | :--- | :--- | :--- |
| **1** | **Authentication** | Verifies `req.session.user` or SHA-256 hashed Bearer API key against `api_keys`. | Returns `401 Unauthorized`. |
| **2** | **Rate Limiting** | Evaluates user and IP sliding window limits (e.g. 20/min for Chat, 10/min for Agent). | Returns `429 Too Many Requests`. |
| **3** | **SIEM & Attack Scanner** | Inspects prompt using `checkAttack()` for jailbreaks, prompt injection, delimiter hijacking, SQL injection, XSS, SSRF, and command injection. | High severity triggers automatic IP ban in `ip_blocklist` and returns `403 Forbidden`. |
| **4** | **Input Sanitizer** | Strips zero-width characters, null bytes (`\0`), and malicious control characters via `sanitizeInput()`. | Sanitizes payload in place. |
| **5** | **Catalog & Context Policy** | Resolves model in `platform_models`. Evaluates hard context caps (`contextPolicyFor()`). Triggers summarization of older history if safe limit is exceeded. | Rejects with `400` if prompt exceeds hard model limit. |
| **6** | **Atomic Wallet Reserve** | Computes projected cost: `inrFor(model, estIn, outReserve)`. Executes atomic PostgreSQL decrement: `UPDATE users SET bal = bal - wanted WHERE email = $1 AND bal >= wanted`. | Returns `402 Payment Required` (bypassed if cost is ₹0 for local models). |
| **7** | **Concurrency Guard** *(Agent only)* | Checks `AGENT_RUNNING` lock for `projectId`. Guarantees exactly one active agent run per project directory. | Returns `409 Conflict`. |

---

## 3. Engine 1: Playground Chat (`POST /api/chat`)

Typed text, uploaded images, and speech recordings follow a unified SSE pipeline.

```mermaid
sequenceDiagram
    autonumber
    actor User as User Browser
    participant API as Express (/api/chat)
    participant SEC as Security & SIEM
    participant DB as PostgreSQL
    participant RAG as MiniLM Embedder
    participant LLM as Provider (Local / Cloud)

    User->>API: POST /api/chat { chatId, model, messages, speechAudioId }
    Note over API: Pre-flight: Auth + Rate limit + Model catalog check
    API->>SEC: checkAttack(lastUserText)
    alt Malicious Content Detected
        SEC-->>API: Threat detected (High severity)
        API->>DB: Block IP + Insert security_events log
        API-->>User: 403 Forbidden (Blocked)
    end
    API->>API: sanitizeInput(lastUserText)
    API->>DB: Verify or create chat row; INSERT encrypted user message
    opt Audio transcription was used
        API->>DB: UPDATE speech_audio SET message_id = savedMessage.id
    end
    
    par Async RAG & History Retrieval
        API->>RAG: getRelevantContext(userId, userText)
        RAG-->>API: Top semantic memory snippets
    and Database History
        API->>DB: Fetch last 40 messages + User preferences
        DB-->>API: History rows (AES-256 decrypted)
    end

    API->>DB: Atomic reserve debit: inrFor(model, estTokens, reserveTokens)
    
    API-->>User: HTTP 200 SSE Headers (text/event-stream)
    
    API->>LLM: Stream completion (System prompt + Preferences + Memories + History)
    loop Token Streaming
        LLM-->>API: Chunk deltas (reasoning / content)
        API-->>User: data: {"chunk": "..."}
    end
    LLM-->>API: Stream complete + Usage tokens (prompt, completion)

    API->>DB: Settle wallet: refund unspent reserve (diff = reserved - actual)
    API-->>User: data: {"done": true, "remainingCredits": ..., "tokenData": {...}}
    
    par Post-Response Asynchronous Tasks
        API->>DB: INSERT encrypted assistant message
        API->>DB: INSERT logs (tokens, cost_inr)
        API->>LLM: Async background memory extractor (utility model)
    end
```

### Deep-Dive: System Prompt & Preference Synthesis
Before dispatching to the LLM, the system synthesizes:
1. **Behavior Preferences**: `reasoning_mode` (default / deep), `output_format` (markdown / concise), and `response_style` (creative / balanced / precise).
2. **Personal Semantic Memories**: Retrieved via vector similarity (`services/embedder.js`) and injected under `RELEVANT CONTEXT FROM PREVIOUS CONVERSATIONS:`.
3. **Multi-Turn Rolling Window**: Last 40 turns. If estimated tokens exceed 65% of model capacity, the older messages are automatically summarized by a fast utility model.

---

## 4. Engine 2: Autonomous Coding Agent (`POST /api/agent/code`)

The agent is an isolated sandbox workspace that reads and edits project files stored in PostgreSQL without touching the host disk.

```mermaid
sequenceDiagram
    autonumber
    actor User as Agent Workspace
    participant API as Express (/api/agent/code)
    participant DB as PostgreSQL
    participant RAG as Codebase & Knowledge Search
    participant E2B as E2B Isolated VM
    participant LLM as Planning LLM

    User->>API: POST /api/agent/code { projectId, prompt, filesToEdit, model, securityMode, osintMode }
    Note over API: Pre-flight: Auth, Project ownership, AGENT_RUNNING lock
    
    API->>DB: Fetch user_files for projectId
    API->>API: Coding and security pack up to 20,000 chars of file bodies. OSINT packs none.
    alt A selected file did not fit in the pack
        API->>RAG: getRelevantContext(projectId, prompt, 3) on the existing index
        RAG-->>API: Short excerpts only. The turn does not rebuild the index.
    else Every selected file is already in the prompt
        Note over API: Semantic search is skipped so the same code is not billed twice
    end
    opt Security Audit Mode
        API->>E2B: bandit if .py; npm audit only when package-lock.json exists; pip-audit if requirements.txt
        API->>RAG: one getGlobalKnowledgeText(prompt + signals + deps, 4)
        RAG-->>API: Up to 4 standards or CVEs
    end
    opt OSINT Mode
        API->>RAG: one getGlobalKnowledgeText(prompt slice 800, 3)
    end

    API->>DB: Reserve inrFor(input, OUTPUT_RESERVE_TOKENS × 8)
    API->>E2B: Warm or start sandbox; one mkdir -p for every directory; write files

    API-->>User: SSE stream started

    loop Up to 8 steps
        API->>API: Abort if messages exceed 160,000 characters
        API->>DB: ensureBudget() tops up if the next call costs more than the reserve
        API->>LLM: System prompt (packed files stay here) + user task. Findings are not pasted back onto the user message.
        LLM-->>API: JSON { reasoning, explanation, edits, writes, commands, done }
        opt edits or writes
            API->>E2B: Apply the change and drop that path from the packed-file set
        end
        opt commands
            alt cat/head/tail/nl/sed/less/more/stat/file of a file still in the pack
                Note over API: Do not run it. Tell the model the body is already in the prompt.
            else other command
                API->>E2B: Run it
                API->>API: Keep 600 chars per command, 900 chars for the next step
            end
        end
        API->>API: If messages.length > 8, drop the oldest plan/result pair
    end

    API->>E2B: Read back changed files
    API->>DB: settleAgent(): refund unspent reserve
    API->>API: Release AGENT_RUNNING project lock
    API-->>User: SSE done with diffs. Postgres is updated only when the user accepts (POST /api/agent/approve).
```

### Key Defensive Gates in the Agent Loop

> [!IMPORTANT]
> 1. **Packed files, no double read**: Coding and security put up to 20,000 characters of source in the system prompt (`packProjectContext`). A later `cat` / `head` / `tail` / `nl` / `sed` / `less` / `more` / `stat` / `file` of those paths is not executed and the body is not sent again. Semantic excerpts are added only for files that did not fit. The run does not call `indexProject`.
> 2. **History and output caps**: Each command result kept for the model is 600 characters; the step message is 900. If `messages.length > 8`, the oldest plan/result pair is removed. The run aborts above 160,000 characters.
> 3. **Supply-Chain Gate (`SHIM_PREFIX`)**: Intercepts `npm install` and `pip install` through shell shims.
> 4. **Project directory**: Files for a run live under `/home/user/project_<id>/`. Current sandbox options allow outbound network (`allow: true`, empty `denyOut`).
> 5. **Accept before save**: Diffs go back on the SSE `done` event. `user_files` changes when the workspace calls `POST /api/agent/approve`.
> 6. **Security audit**: Bandit when `.py` exists, `npm audit` only if `package-lock.json` is already in the project, pip-audit when `requirements.txt` exists, then one knowledge query (4 rows). OSINT does not inline project files and uses one short knowledge query (3 rows).

---

## 5. Architectural Comparison Matrix

| Capability | Playground Chat (`/api/chat`) | Autonomous Agent (`/api/agent/code`) |
| :--- | :--- | :--- |
| **Transport** | Server-Sent Events (SSE) streaming tokens | Server-Sent Events (SSE) streaming logs, writes, & diffs |
| **Model Protocol** | OpenAI-compatible, Anthropic SDK, DeepSeek | Universal OpenAI-compatible (Local Ollama, Cloud, OpenRouter) |
| **Execution Loop** | Single-turn streaming with rolling history | Multi-turn autonomous ReAct loop (up to 8 iterations) |
| **Context Strategy** | Last 40 turns + vector memory + auto-summary | Up to 20,000 chars of selected files in the system prompt. Repeat reads of those files add a one-line note, not the body. Excerpts only for files left out. Security: 1 query, 4 knowledge rows. OSINT: no file pack, 1 query, 3 rows. |
| **Sandboxing** | Stateless server-side generation | E2B microVM per project. Current options allow outbound network. npm/pip still go through the supply-chain shim. |
| **File I/O** | Read-only image & speech attachments | Sandbox reads and writes during the run. Postgres `user_files` updates on Accept (`POST /api/agent/approve`). |
| **Cost Model** | Split input/output USD formula settled live | Iterative top-up reservation, settled atomically on completion |
| **Local Model Support** | Yes (`local-qwen`, Ollama, LocalAI, vLLM) | Yes (`local-qwen`, Ollama, LocalAI, vLLM) |

---

## 6. Model Provider Routing Architecture

When a request reaches the dispatch layer, `openaiCompatFor(provider, base_url)` resolves the target runtime dynamically:

```mermaid
flowchart LR
    Req["Incoming Request\n(provider, upstream_model, base_url)"]
    
    Req --> CheckProvider{Provider Type}
    
    CheckProvider -->|local| Ollama["Local Daemon\nhttp://127.0.0.1:11434/v1\n(localPool / Qwen 2.5)"]
    CheckProvider -->|openai| OpenAI["OpenAI API\napi.openai.com\n(openaiPool / GPT-4o, Astra)"]
    CheckProvider -->|anthropic| Anthropic["Anthropic SDK\napi.anthropic.com\n(anthropicPool / Claude)"]
    CheckProvider -->|deepseek| DeepSeek["DeepSeek API\napi.deepseek.com\n(deepseekPool / V4 Pro, Flash)"]
    CheckProvider -->|grok| Grok["xAI API\napi.x.ai/v1\n(grokPool / Grok 4.7)"]
    CheckProvider -->|gemini| Gemini["Google Generative Language\ngenerativelanguage.googleapis.com\n(geminiPool / Flash, Pro)"]
    CheckProvider -->|openrouter| OpenRouter["OpenRouter API\nopenrouter.ai/api/v1\n(openrouterPool)"]
    CheckProvider -->|custom / custom base_url| Custom["Custom Endpoint\nSpecified baseURL\n(Dedicated client instance)"]
```

---

## 7. Financial Engine: Cost Reservation → Settlement → Refund

Every request that touches an LLM runs through a three-phase atomic financial cycle.

### 7.1 Cost Formula

$$\text{cost\_inr} = \left(\frac{\text{inputTokens}}{1{,}000{,}000} \times \text{input\_usd} + \frac{\text{outputTokens}}{1{,}000{,}000} \times \text{output\_usd}\right) \times 96 \times 1.30$$

| Variable | Meaning |
| :--- | :--- |
| `input_usd` | Model's per-million input token price in USD (from `MODEL_PRICING` / `platform_models`) |
| `output_usd` | Model's per-million output token price in USD |
| `× 96` | USD → INR conversion rate |
| `× 1.30` | 30% platform margin |

**Free-model bypass:** If the computed `wanted` cost is `₹0` (e.g. local/Ollama models priced at 0), the atomic SQL `WHERE bal >= wanted` step is skipped entirely — no reservation deducted.

### 7.2 Three-Phase Lifecycle

```mermaid
flowchart TD
    A["Request Arrives\n(model, estimated input tokens)"] --> B["Estimate output tokens\n(Chat: 4096 reserve\nAgent: iterations x 4096)"]
    B --> C["inrFor(model, estIn, outReserve)\n=  wanted in rupees"]
    C --> D{wanted > 0?}
    D -- No: Free/local model --> E["Bypass wallet decrement\n(set reserved=0)"]
    D -- Yes --> F["Atomic SQL:\nUPDATE users\nSET wallet_balance = wallet_balance - wanted\nWHERE email = $1 AND wallet_balance >= wanted\nRETURNING wallet_balance"]
    F --> G{Rows returned?}
    G -- 0 rows --> H["402 Payment Required\n(insufficient balance)"]
    G -- 1 row --> I["reserved = wanted\nProceed to LLM call"]
    E --> I

    I --> J["LLM call executes\n(actual tokens consumed)"]
    J --> K["inrFor(model, actualIn, actualOut)\n= actual_cost"]
    K --> L["refund = reserved - actual_cost"]
    L --> M{refund > 0?}
    M -- Yes --> N["UPDATE users\nSET wallet_balance = wallet_balance + refund\nWHERE email = $1"]
    M -- No (used more than reserved) --> O["No refund\n(agent budget top-up\nhad already pre-covered)"]
    N --> P["Log INSERT:\ntokens, cost_inr, refund"]
    O --> P
```

### 7.3 Agent Iterative Budget Top-Up

1. **Initial reserve**: `inrFor(model, estimated input, OUTPUT_RESERVE_TOKENS × 8)` before the loop starts.
2. **`ensureBudget()` before each step**: if the next call's input estimate plus another output reserve costs more than what is still reserved, the difference is debited.
3. **Final `settleAgent()`**: refunds what was reserved but not spent.

> [!TIP]
> The loop stops at 8 steps. Packed file bodies stay in the system message; they are not copied into later user messages, so later steps do not re-bill the same source.

---

## 8. Security & SIEM Architecture

Every user input — chat messages, prompts, file names, model slugs — is scanned through a layered security pipeline before any processing occurs.

### 8.1 `checkAttack()` Rule Hierarchy

```mermaid
flowchart TD
    Input["Raw User Input"] --> Normalize["Normalize: lowercase, strip accents"]
    Normalize --> H{High Severity Rules}
    H -- "SQL injection patterns\n(UNION SELECT, DROP TABLE, xp_cmdshell)" --> Block["BLOCK: Insert security_event\nSeverity: HIGH\nAuto-ban IP for 60 min"]
    H -- "Command injection\n(;rm -rf, &&curl, dollar-paren)" --> Block
    H -- "Delimiter hijacking\n([SYSTEM], im_start, ###Instruction)" --> Block
    H -- No match --> M{Medium Severity Rules}
    M -- "Jailbreak attempts\n(DAN, ignore previous instructions)" --> Warn["WARN: Log security_event\nSeverity: MEDIUM\nReturn 400 Bad Request"]
    M -- "SSRF patterns\n(169.254.x, metadata.internal)" --> Warn
    M -- "XSS vectors\n(script tag, onerror, javascript:)" --> Warn
    M -- No match --> L{Low Severity Rules}
    L -- "Path traversal\n(../../, %2e%2e)" --> Log["LOG: Insert security_event\nSeverity: LOW\nSanitize and continue"]
    L -- No match --> Pass["Clean: proceed to sanitizeInput()"]
```

### 8.2 IP Escalation Ladder

Repeated attacks from the same IP trigger progressive bans:

| Offense Count | Ban Duration | Action |
| :--- | :--- | :--- |
| 1st offense (HIGH severity) | 60 minutes | INSERT into `ip_blocklist` with expiry |
| 2nd offense within 24h | 120 minutes | UPDATE `ip_blocklist`, double duration |
| 3rd+ offense | Permanent | `expires_at = NULL` (never expires) |

Every request checks `ip_blocklist` before authentication — a banned IP never reaches the auth layer.

### 8.3 `security_events` Table Structure

| Column | Type | Description |
| :--- | :--- | :--- |
| `id` | UUID | Primary key |
| `user_id` | UUID | FK to users (nullable for pre-auth blocks) |
| `ip_address` | INET | Attacker IP |
| `event_type` | TEXT | `sql_injection`, `jailbreak`, `ssrf`, `xss`, `delimiter_hijack`, etc. |
| `severity` | TEXT | `HIGH`, `MEDIUM`, `LOW` |
| `payload_snippet` | TEXT | First 200 chars of flagged input |
| `created_at` | TIMESTAMPTZ | UTC timestamp |

### 8.4 Input Sanitization Pipeline

After `checkAttack()` clears (or downgrades to LOW), `sanitizeInput()` runs:

1. Strip **zero-width characters** (`\u200B`, `\uFEFF`, `\u00AD`, etc.)
2. Remove **null bytes** (`\0`)
3. Collapse **excessive whitespace** (>3 consecutive newlines → 2)
4. Trim leading/trailing whitespace

> [!WARNING]
> `sanitizeInput()` is a best-effort safety net — it does not guarantee semantic safety. `checkAttack()` is the primary defence; sanitization cleans residual byte-level garbage.

---

## 9. Semantic RAG Pipeline

Two independent RAG pipelines serve different scopes of retrieval context.

### 9.1 Architecture Overview

```mermaid
flowchart LR
    Query["User Query / Agent Prompt"]

    subgraph Embed["Embedding Layer"]
        MiniLM["all-MiniLM-L6-v2\n(384-dim, ~30ms per query)"]
    end

    subgraph RAG1["Personal Memory RAG"]
        MemStore["user_memories table\n(pgvector HNSW index)"]
        MemResult["Top-5 memories\n(cosine similarity > 0.6)"]
    end

    subgraph RAG2["Codebase RAG"]
        CodeChunks["project_embeddings table\n(500-char chunks, 50-char overlap)"]
        CodeResult["Top 3-5 code chunks\n(pgvector cosine distance)"]
    end

    subgraph RAG3["Global Knowledge RAG"]
        GlobalKB["global_knowledge table\n(WSTG, ASVS, cheat sheets, code review, NIST, CVEs)"]
        GlobalResult["Security: 4 rows\nOSINT: 3 rows"]
    end

    Query --> MiniLM
    MiniLM -->|"embedding vector"| MemStore
    MiniLM --> CodeChunks
    MiniLM --> GlobalKB
    MemStore --> MemResult
    CodeChunks --> CodeResult
    GlobalKB --> GlobalResult

    MemResult --> Inject["Context Injection\ninto LLM System Prompt"]
    CodeResult --> Inject
    GlobalResult --> Inject
```

### 9.2 Chunking Strategy

| Parameter | Value | Reason |
| :--- | :--- | :--- |
| Chunk size | 500 chars | Fits within MiniLM's 256-token limit comfortably |
| Overlap | 50 chars | Preserves semantic context across chunk boundaries |
| Top-K returned | Code excerpts only when a file was left out of the 20,000-char pack (`getRelevantContext` limit 3). Security knowledge: 4. OSINT knowledge: 3. | Avoids paying for the same file as both a full body and a chunk |
| Similarity threshold | 0.55–0.6 (L2 normalized cosine) | Filters irrelevant chunks that would confuse the model |

### 9.3 Embedding Warm Worker

`services/embedder.js` pre-warms the MiniLM model at server startup:

1. **Download** model weights from HuggingFace on first run (cached in `.cache/`)
2. **Warm-up inference** on a dummy sentence to JIT-compile the ONNX runtime
3. **Singleton export** — all routes share the same loaded model instance (no reload per request)

> [!NOTE]
> Memory extraction runs asynchronously **after** the response is sent. A background call fires `extractAndStoreMemory()` using a fast utility model (e.g. `deepseek-flash`) to summarize key facts, store as `user_memories` rows, and compute + store their embeddings. This keeps response latency unaffected.

---

### 9.4 Token Context Management

Four complementary guards work together to keep prompt costs predictable and prevent wallet-blowouts during long autonomous agent runs.

| Guard | Mechanism | Limit / Action |
| :--- | :--- | :--- |
| **Packed source, once** | `packProjectContext` inlines selected text files, manifests first, up to 20,000 characters. OSINT inlines none. | Same bytes stay in the system prompt |
| **No reread billing** | `knownFileReadNote` matches a plain `cat`/`head`/`tail`/`nl`/`sed`/`less`/`more`/`stat`/`file` whose every path is still packed | One-line note. Command is not run. Body is not appended. |
| **Edit invalidates the pack** | After an edit or write, that path is removed from `packedLengths` | The next read of that file can return new contents |
| **Excerpts only for leftovers** | If `packed.omitted` is empty, semantic search is skipped. Otherwise one `getRelevantContext(..., 3)` against the existing index | No `indexProject` during the turn |
| **One knowledge query** | Security: prompt + signal + dependency text, sliced to 1,200 chars, 4 rows. OSINT: first 800 chars of the prompt, 3 rows. | Replaces five separate embedding calls |
| **Command output** | 600 characters per command in the step log; 900 characters in the user message for the next step | Default `truncateAgentOutput` remains 1,500 for scanner logs |
| **History trim** | `messages.length > 8` drops the oldest pair with `splice(2, 2)` | System + user task stay |
| **Hard character cap** | Sum of message characters before each model call | Abort above 160,000 characters |

```mermaid
flowchart TD
    A["Agent step starts"] --> B["Count total chars in messages[]"]
    B --> C{"> 160,000 chars?"}
    C -- Yes --> D["Abort: context too large"]
    C -- No --> E["Call LLM. Packed files stay in the system message."]
    E --> F{"Read of a file still in the pack?"}
    F -- Yes --> G["Append a one-line note. Do not append the file body."]
    F -- No --> H["Run the command. Keep 600 chars."]
    G --> I["Append plan + result. Cap the result message at 900 chars."]
    H --> I
    I --> J{"messages.length > 8?"}
    J -- Yes --> K["messages.splice(2, 2)"]
    J -- No --> L["Next step"]
    K --> L
    L --> B
```

---

### 9.5 Model Reasoning Capture

The agent JSON schema now includes a `"reasoning"` field alongside `"action"` and `"action_input"`. The agent loop captures this per-iteration, accumulates it in `reasoningList[]`, and emits it in the final `done` SSE event.

**Agent JSON schema (relevant extract):**
```json
{
  "reasoning": "Why I'm taking this action and what I expect to find",
  "action": "bash | write_file | read_file | done",
  "action_input": "..."
}
```

**Data flow:**
1. Each loop iteration: `plan.reasoning || plan.thought || plan.thoughts` → pushed to `reasoningList[]`
2. On completion: `doneMsg.reasoning = reasoningList` (array of strings)
3. Frontend `renderResponseCard()` reads `doneMsg.reasoning` and renders a collapsible `<details class="response-reasoning" open>` block with a 🧠 badge

> [!TIP]
> The reasoning field is especially useful for security audit runs — the model explains *why* it flagged a particular code pattern before showing the fix, giving the user full auditability of AI decisions.

---

### 9.6 Global Knowledge Base (Security Intelligence)

`scripts/seed-cves.js` populates the `global_knowledge` table with **40+ curated entries** across three intelligence categories. All entries are embedded with MiniLM-L6-v2 and retrieved via pgvector cosine similarity during security audit prompts.

| Category | Count | Source | Example IDs |
| :--- | :---: | :--- | :--- |
| **OWASP WSTG v4.2** | 18 | OWASP Web Security Testing Guide | `OWASP-WSTG-INPV-05`, `OWASP-WSTG-SESS-04` |
| **PortSwigger Writeups** | 10 | PortSwigger Web Security Academy | `PORTSWIGGER-SQLI-BLIND`, `PORTSWIGGER-REQ-SMUGGLING` |
| **CVEs** | 12 | NIST NVD, vendor advisories | `CVE-2021-44228`, `CVE-2022-22965`, `CVE-2023-23397` |

**Coverage highlights:**
- SQL Injection (classic, blind, time-based, UNION-based)
- XSS (reflected, stored, DOM-based, CSP bypass)
- SSRF, XXE, Path Traversal, Command Injection
- Authentication flaws: session fixation, IDOR, JWT forgery
- Supply chain: Log4Shell, Spring4Shell, MOVEit Transfer
- Protocol attacks: HTTP Request Smuggling, OAuth CSRF

The seeder exports three symbols for testing without DB:
```js
const { SECURITY_KNOWLEDGE, CVES, seedKnowledge } = require('./scripts/seed-cves');
// SECURITY_KNOWLEDGE — 40-entry array (no DB needed)
// CVES             — CVE-only subset
// seedKnowledge()  — async fn that writes to DB via lazy getDb()
```

---

### 9.7 File Deletion Context Cleanup

When a user deletes a file from a project, the system performs a **three-layer purge** to ensure stale context never reaches the LLM:

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant UI as agent.html
    participant API as DELETE /api/project/:id/files
    participant DB as project_embeddings
    participant Sandbox as E2B microVM (PROJECT_SANDBOXES)

    User->>UI: Click delete button on file
    UI->>API: DELETE /api/project/:id/files {paths: [path]}
    API->>DB: DELETE FROM project_embeddings WHERE project_id=? AND file_path=?
    DB-->>API: Rows deleted
    API->>Sandbox: sandbox.filesystem.remove(path) [if warm sandbox exists]
    Sandbox-->>API: File removed from VM disk
    API-->>UI: {deleted: [path]}
    UI->>UI: state.selected.delete(path)
    UI->>UI: delete state.diffs[path]
    UI->>UI: delete state.pending[path]
    UI->>UI: refreshProjectCounts()
```

| Layer | What is purged | Why |
| :--- | :--- | :--- |
| **PostgreSQL `project_embeddings`** | All vector rows for the deleted file path | Prevents the file's chunks from appearing in future `getRelevantContext()` calls |
| **E2B microVM disk** | File removed from warm sandbox filesystem | Prevents stale reads if the sandbox is reused |
| **Frontend state** | `state.selected`, `state.diffs`, `state.pending` | Removes file from context selector, diff view, and download queue |

---

## 10. Admin Model Management Flow

How a model goes from an Admin Dashboard form submission to being live in every user's model dropdown — without any server restart.

### 10.1 Add Model Lifecycle

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Admin Browser
    participant UI as Admin Dashboard
    participant API as Express /admin/api/models
    participant DB as PostgreSQL platform_models
    participant Catalog as lib/catalog.js
    participant LLM as Target Provider

    Admin->>UI: Fill form: name, slug, provider, upstream_model, base_url, pricing
    Admin->>UI: Click "Test Connection" button

    UI->>API: POST /admin/api/models/test
    API->>LLM: openaiCompatFor(provider, base_url) chat("Say OK") 5s timeout
    LLM-->>API: Response or timeout/error
    API-->>UI: ok true latency_ms or ok false error
    UI-->>Admin: Connected pill or Error pill

    Admin->>UI: Click "Add Model" submit
    UI->>API: POST /admin/api/models with all fields
    API->>API: Validate slug uniqueness, provider format, pricing
    API->>DB: INSERT INTO platform_models including base_url
    DB-->>API: Inserted row

    API->>Catalog: refreshModelCatalog() called immediately
    Catalog->>DB: SELECT * FROM platform_models WHERE enabled = true
    DB-->>Catalog: All rows including new model
    Catalog-->>API: Updated in-memory catalog

    API-->>UI: ok true with model object
    UI-->>Admin: New row appears in models table instantly
```

### 10.2 Test Existing Model Flow

```mermaid
flowchart LR
    Admin["Admin clicks Test button on row"] --> Req["POST /admin/api/models/:slug/test"]
    Req --> Lookup["Look up catalogModel by slug in-memory"]
    Lookup --> Client["openaiCompatFor(provider, base_url)"]
    Client --> Call["chat.completions.create\nmodel: upstream_model\nmessages: Say OK\nmax_tokens: 5\ntimeout: 5000ms"]
    Call --> Timer{Response within 5s?}
    Timer -- Yes --> OK["ok: true, latency_ms, firstWord"]
    Timer -- No --> Fail["ok: false, error: timeout"]
    Call -- Provider error --> Fail2["ok: false, error: message"]
    OK --> UI["Connected pill shown on row"]
    Fail --> UI2["Error pill with detail"]
    Fail2 --> UI2
```

### 10.3 Delete Model Flow

```mermaid
flowchart TD
    Admin["Admin clicks Delete"] --> Confirm["Browser confirm dialog:\nDelete model-slug? This cannot be undone."]
    Confirm -- Cancel --> Nothing["No action"]
    Confirm -- OK --> Req["DELETE /admin/api/models/:slug"]
    Req --> DB["DELETE FROM platform_models WHERE slug = $1"]
    DB --> Refresh["refreshModelCatalog()"]
    Refresh --> Response["deleted: model-slug"]
    Response --> UI["Row removed from table instantly"]
```

> [!CAUTION]
> Deleting a model does not terminate in-progress streams that are already using it. Active SSE connections hold a reference to the provider client and continue until the stream naturally ends. Only future requests for the deleted slug receive a `400 Model not found` error.

### 10.4 Provider Key Lookup Order

```
1. env var (process.env.KEY_ENV_VAR)  ← highest priority
2. provider_keys table (AES-256-GCM encrypted at rest)  ← fallback
3. No key found → provider disabled; model test returns error
```

---

## 11. Speech-to-Text Pipeline

Voice inputs in Playground Chat pass through a dedicated real-time transcription pipeline.

### 11.1 Recording → Transcript Flow

```mermaid
sequenceDiagram
    autonumber
    actor User as User Browser Microphone
    participant WS as WebSocket /api/speech/stream
    participant ASM as AssemblyAI WebSocket
    participant DB as PostgreSQL
    participant Chat as /api/chat SSE

    User->>WS: Connect WebSocket + Auth token
    WS->>ASM: Open AssemblyAI real-time session\nencoding: pcm_s16le, sample_rate: 16000
    ASM-->>WS: Session opened with session_id

    loop Live Audio Streaming
        User->>WS: Binary PCM frames 16kHz mono
        WS->>ASM: Forward raw PCM chunks
        ASM-->>WS: PartialTranscript message with text
        WS-->>User: type: partial, text
    end

    User->>WS: Stop recording signal
    ASM-->>WS: FinalTranscript with text and audio_duration
    WS->>DB: INSERT speech_audio with user_id, transcript, duration_s, audio_id
    WS-->>User: type: final, text, audio_id

    User->>Chat: POST /api/chat with speechAudioId
    Chat->>DB: UPDATE speech_audio SET message_id = savedMessage.id
```

### 11.2 Audio File Recording & Conversion

When a user records audio for a saved attachment:

| Step | Action | Tool |
| :--- | :--- | :--- |
| 1. Capture | `MediaRecorder` in browser → WAV Blob | Web API |
| 2. Upload | `POST /api/speech/upload` → temp buffer | multer |
| 3. Convert | `ffmpeg -i input.wav -c:a aac output.mp4` | ffmpeg child process |
| 4. Store | Insert into `speech_audio` table | PostgreSQL |
| 5. Debit | `inrFor(speechModel, audioDuration)` billed separately | Wallet engine |
| 6. Link | On chat save, `audio_id` linked to `message_id` | DB UPDATE |

### 11.3 Cost Model for Speech

$$\text{speech\_cost\_inr} = \frac{\text{audio\_duration\_seconds}}{60} \times \text{price\_per\_minute\_usd} \times 96 \times 1.30$$

> [!NOTE]
> Audio debit happens at the end of the WebSocket session (when final transcript is confirmed), not during streaming. Partial recordings cancelled by the user are not charged.

---

## 12. End-to-End Request Lifecycle Summary

A single chat message takes this exact path from keystroke to streamed response:

```mermaid
flowchart TD
    K["User types message and presses Send"]
    K --> IP["IP blocklist check\nRedis O(1) lookup"]
    IP --> Auth["Session / API key authentication\nPostgreSQL users table"]
    Auth --> Rate["Rate limit sliding window\nRedis token bucket"]
    Rate --> Sec["checkAttack(): SIEM scan\nregex, severity classification"]
    Sec --> San["sanitizeInput()\nzero-width, null-byte, whitespace"]
    San --> Cat["Catalog resolve: slug to upstream_model\nin-memory catalog from platform_models"]
    Cat --> Ctx["Context policy: count tokens\nrough 4-chars per token estimate"]
    Ctx --> Sum{Exceeds 65% of context window?}
    Sum -- Yes --> AutoSum["Auto-summarize older messages\nfast utility model, async"]
    Sum -- No --> RAG["Parallel RAG retrieval\nuser_memories + project_chunks"]
    AutoSum --> RAG
    RAG --> Wallet["Atomic wallet reserve\ninrFor formula, SQL CAS"]
    Wallet --> SSE["HTTP 200 + SSE headers\ntext/event-stream"]
    SSE --> Stream["Token streaming loop\nmodel chunks to client deltas"]
    Stream --> Done["Stream complete + usage tokens"]
    Done --> Settle["Wallet settle: refund unspent reserve"]
    Settle --> Save["Async: encrypt and store messages, extract memories"]
    Save --> Log["Async: INSERT logs with tokens, cost_inr, TTFT"]
```

> [!IMPORTANT]
> Steps 1–9 (IP check through wallet reserve) all complete **before** the HTTP 200 response is sent. The SSE stream only opens after all pre-flight guards pass. This means any rejected request never enters the streaming phase and never incurs LLM costs.

---

*Document version: 2.1 — covers all active routes, financial engine, security architecture, RAG pipelines (token guards, reasoning capture, global knowledge base, file deletion cleanup), admin model management, speech pipeline, and complete request lifecycle. Last updated: November 2026.*
