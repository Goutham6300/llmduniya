# LLMDuniya — Database Schema & Data Workflows

> Reference for the PostgreSQL + `pgvector` persistence layer.
> Derived from the live schema (`information_schema`) and the application code in
> `server.js`, `routes/*.js`, `database.js`, and `services/*`.
>
> _Last verified against the running database schema and RLS policies._

---

## 1. Overview

| Property | Value |
|---|---|
| Engine | PostgreSQL (Supabase-hosted or PostgreSQL 14+) |
| Vector extension | `vector` (pgvector), embeddings are `vector(384)` |
| Embedding model | `Xenova/all-MiniLM-L6-v2` (384-dim) — `services/embedder.js` |
| Primary schema | **`public`** — all application tables live here |
| Sessions | `connect-pg-simple` → `public.session` (or Redis when configured) |
| Row Level Security | **Enabled** across all 21 public application tables |
| Notes | Supabase also ships `auth.users` (Supabase Auth). **The app does NOT use it** — all users live in `public.users`. |

> ⚠️ **`public.users` vs `auth.users`**: This app runs its own OAuth and stores users in `public.users`
> (`id text`). `auth.users` (`id uuid`, Supabase-managed) is empty and unused. Always query `public.users`.

---

## 2. Entity-Relationship Map

```
                         ┌──────────────┐
                         │    users     │  (id text, email UNIQUE)
                         └──────┬───────┘
        ┌───────────┬───────────┼───────────┬────────────┬─────────────┬──────────────┐
        │           │           │           │            │             │              │
   user_pref   user_projects  api_keys     chats       logs        payments     user_memories
   (1:1)           │  (1:N)    (1:N)        │ (1:N)     (1:N)         (1:N)          (1:N)
                   │                       │
              user_files              messages (1:N)
              (1:N)                       │
                   │                 speech_audio (1:1 per message)
          project_embeddings
              (1:N)

  Standalone / system:
    global_knowledge   — CVE/OWASP embeddings (security audit knowledge base)
    platform_models    — model catalog (slug PK)
    provider_keys      — encrypted provider API keys (admin)
    admin_audit        — admin action trail
    security_events    — SIEM events
    blocked_ips        — IP blocklist
    agent_actions      — proposed monitoring agent actions for human review
    migrations         — applied migration ledger
    session            — connect-pg-simple session store

  Views:
    real_users                 — excludes e2e-* test users from analytics
    agent_security_events_v    — anonymised SIEM feed for DB agent (no PII)
    agent_usage_logs_v         — request and token volume activity for DB agent
    agent_users_v              — balances and account types without emails
    agent_messages_v           — message counts and lengths without message bodies
    agent_blocked_ips_v        — aggregate security IP blocklist
```

**Core spine:** `users` is the root. Everything user-facing chains off it:
`users → chats → messages → speech_audio`, and `users → user_projects → user_files / project_embeddings`.

---

## 3. Table Reference

### 3.1 Identity & Account

#### `users` — application user accounts
| Column | Type | Constraints |
|---|---|---|
| `id` | `text` | **PK** (Google OAuth `sub`, or `e2e-<uuid>`) |
| `email` | `text` | NOT NULL, **UNIQUE** |
| `name` | `text` | User display name |
| `picture` | `text` | Avatar URL |
| `plan` | `text` | default `'Free'` |
| `account_type` | `text` | `'individual'` \| `'institutional'` (default `'individual'`) |
| `wallet_balance` | `numeric(10,4)` | default `10.00` — prepaid wallet in ₹ (individual users only) |
| `credits` | `numeric(10,4)` | default `10.00` — free/sponsored credits in ₹ (institutional users only) |
| `created_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

> **Balance Segregation:**
> - `individual` accounts spend exclusively from `wallet_balance` (funded with real money via Razorpay).
> - `institutional` accounts (e.g. `.edu` / `.ac.in` domains) spend exclusively from `credits` (granted by admin).
> - The two balances are never co-mingled or double-credited (`server.js` `creditPayment` and `balanceCol()`).

#### `user_preferences` — 1:1 with `users`
| Column | Type | Notes |
|---|---|---|
| `user_id` | `text` | **PK**, FK → `users.id` (ON DELETE CASCADE) |
| `reasoning_mode` | `text` | default `'default'` |
| `output_format` | `text` | default `'markdown'` |
| `response_style` | `text` | default `'balanced'` |
| `memory_enabled` | `boolean` | default `true` — gates long-term memory |

#### `api_keys` — programmatic access keys
| Column | Type | Notes |
|---|---|---|
| `id` | `serial` | **PK** |
| `user_id` | `text` | FK → `users.id` (ON DELETE CASCADE) |
| `key_name` | `text` | default `'Default Key'` |
| `key_hash` | `text` | **UNIQUE** — SHA-256 of the raw `llm_…` key |
| `key_prefix` | `text` | first 8 chars (UI display) |
| `expires_at` | `timestamp` | validity window |
| `last_used_at` | `timestamp` | updated on each authenticated call |

**Auth:** `Authorization: Bearer llm_…` → SHA-256 → lookup `key_hash`. See `authenticateApiKey` in `server.js`.

---

### 3.2 Playground (Chat)

#### `chats` — one conversation
| Column | Type | Notes |
|---|---|---|
| `id` | `text` | **PK**, default `gen_random_uuid()` |
| `user_id` | `text` | FK → `users.id` (ON DELETE CASCADE) |
| `title` | `text` | default `'New Chat'` |
| `created_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

#### `messages` — turns within a chat
| Column | Type | Notes |
|---|---|---|
| `id` | `serial` | **PK** |
| `chat_id` | `text` | FK → `chats.id` (ON DELETE CASCADE) |
| `role` | `text` | `user` \| `assistant` (`ai`) \| `system` |
| `content` | `text` | message body |
| `model` | `text` | model slug used |
| `input_tokens` / `output_tokens` | `integer` | default `0` |
| `cost_inr` | `numeric(10,6)` | default `0.000000` |
| `image_data` | `text` | optional inline base64 image |
| `via_speech` | `boolean` | default `false` |
| `created_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

#### `speech_audio` — TTS audio attached to a message
| Column | Type | Notes |
|---|---|---|
| `id` | `serial` | **PK** |
| `user_id` | `text` | FK → `users.id` (ON DELETE CASCADE) |
| `chat_id` | `text` | FK → `chats.id` (ON DELETE SET NULL) |
| `message_id` | `integer` | FK → `messages.id` (ON DELETE CASCADE), **UNIQUE** (1:1) |
| `mime_type` | `text` | default `'audio/wav'` |
| `audio` | `bytea` | raw audio bytes |
| `duration_ms` | `integer` | recording duration |
| `created_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

---

### 3.3 Autonomous Coding Agent

#### `user_projects` — a coding workspace
| Column | Type | Notes |
|---|---|---|
| `id` | `text` | **PK** (project UUID or slug) |
| `user_id` | `text` | FK → `users.id` (ON DELETE CASCADE) |
| `project_name` | `text` | NOT NULL |
| `context_summary` | `text` | default `''` — rolling project memory |
| `updated_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

#### `user_files` — files in a project
| Column | Type | Notes |
|---|---|---|
| `id` | `serial` | **PK** |
| `project_id` | `text` | FK → `user_projects.id` (ON DELETE CASCADE), **UNIQUE (project_id, file_path)** |
| `file_path` | `text` | relative path within project |
| `content` | `text` | file content stored in Postgres permanently |
| `updated_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

#### `project_embeddings` — semantic index of project code
| Column | Type | Notes |
|---|---|---|
| `id` | `serial` | **PK** |
| `project_id` | `text` | FK → `user_projects.id` (ON DELETE CASCADE) |
| `file_path` | `text` | source file path |
| `chunk_text` | `text` | ~500-char chunk with 50-char overlap |
| `embedding` | `vector(384)` | NOT NULL, HNSW cosine index (`IDX_project_embeddings_embedding`) |
| `created_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

> Built by `services/semanticIndex.js` (`indexProject`). Queried with `<->` (cosine distance), nearest first.

---

### 3.4 Usage, Billing & Observability

#### `logs` — per-request usage ledger (billing source of truth)
| Column | Type | Notes |
|---|---|---|
| `id` | `serial` | **PK** |
| `user_id` | `text` | FK → `users.id` (ON DELETE CASCADE) |
| `model` | `text` | FK → `platform_models.slug` (enforced via FK constraint) |
| `prompt_tokens` / `completion_tokens` | `integer` | tokens used |
| `cost_inr` | `numeric(10,6)` | default `0` — settled cost in ₹ |
| `created_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

> Powers `/usage` and `/api/user/usage`. Formula: `model USD × 96 × 1.30` (see `lib/catalog.js` + `model-prices.md`).
> Non-usage rows are pruned; `cost_inr = 0` unambiguously signifies a legitimately free call (e.g. `local-qwen`).

#### `payments` — wallet top-ups
| Column | Type | Notes |
|---|---|---|
| `id` | `serial` | **PK** |
| `payment_id` | `text` | **UNIQUE** (Razorpay payment id) |
| `order_id` | `text` | Razorpay order id |
| `user_id` | `text` | FK → `users.id` (ON DELETE SET NULL) |
| `amount` | `numeric(12,2)` | NOT NULL, top-up amount in ₹ |
| `created_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

#### `user_memories` — long-term semantic memory (pgvector)
| Column | Type | Notes |
|---|---|---|
| `id` | `serial` | **PK** |
| `user_id` | `text` | FK → `users.id` (ON DELETE CASCADE) |
| `content` | `text` | memory text snippet |
| `embedding` | `vector(384)` | HNSW cosine index (`IDX_user_memories_embedding`) |
| `created_at` | `timestamp` | default `CURRENT_TIMESTAMP` |

---

### 3.5 Security Audit Knowledge Base

#### `global_knowledge` — known CVEs / OWASP rules
| Column | Type | Notes |
|---|---|---|
| `id` | `serial` | **PK** |
| `cve_id` | `text` | **UNIQUE** (e.g. `CVE-2021-44228`) |
| `description` | `text` | NOT NULL |
| `severity` | `text` | `High` / `Medium` / `Low` |
| `embedding` | `vector(384)` | NOT NULL, HNSW cosine index (`IDX_global_knowledge_embedding`) |

> Seeded by `scripts/seed-cves.js` (upsert on `cve_id`). Queried by
> `semanticIndex.getGlobalKnowledgeText(query, 4)` in Security Audit Mode, and the same function with limit 3 in OSINT mode. Rows are standards and CVEs from the seed, not a second copy of the project files.

---

### 3.6 Platform & Admin

| Table | Purpose | Key columns |
|---|---|---|
| `platform_models` | Enabled model catalog | `slug` **PK**, `provider`, `upstream_model`, `input_usd`, `output_usd`, `context_limit`, `enabled`, `base_url` |
| `provider_keys` | Encrypted upstream API keys | `id` PK, `provider`, `key_ciphertext` (AES via `lib/secrets.js`), `key_hint`, `enabled`, `base_url` |
| `admin_audit` | Admin action trail | `id` PK, `admin_email`, `action`, `target`, `ip`, `created_at` |
| `security_events` | SIEM event stream | `id` PK, `user_id`, `ip`, `event_type`, `severity`, `path`, `detail`, `user_agent`, `created_at` (TIMESTAMPTZ) |
| `blocked_ips` | IP blocklist | `ip` **PK**, `reason`, `event_type`, `severity`, `hit_count`, `blocked_by`, `blocked_until` (TIMESTAMPTZ) |
| `migrations` | Applied-migration ledger | `id` **PK**, `name` **UNIQUE**, `hash`, `executed_at` |
| `session` | connect-pg-simple store | `sid` **PK**, `sess` json, `expire` (timestamp(6)) |

---

### 3.7 DB Monitoring Agent & Human Approvals

#### `agent_actions` — proposed actions from the DB agent
| Column | Type | Constraints / Notes |
|---|---|---|
| `id` | `uuid` | **PK**, default `gen_random_uuid()` |
| `run_id` | `text` | Correlation id for the agent turn |
| `action` | `text` | Proposed action name (e.g. `flag_user`, `kill_query`) |
| `params` | `jsonb` | Action payload (e.g. `{"user_id": "..."}`) |
| `reason` | `text` | Agent's rationale and evidence |
| `status` | `text` | default `'pending'` (`pending` \| `approved` \| `rejected` \| `done` \| `failed`) |
| `created_at` | `timestamptz` | default `now()` |
| `decided_by` | `text` | Admin email who reviewed the proposal |
| `decided_at` | `timestamptz` | When review decision was made |

#### Anonymised Monitoring Views (Zero PII)
- `agent_security_events_v` — Maps `security_events` to error/warn/info levels and truncates details (no raw secrets).
- `agent_usage_logs_v` — Request frequency, token totals, and INR cost without prompt text.
- `agent_users_v` — User balances and account types without names or email addresses.
- `agent_messages_v` — Message counts, roles, and character length without message contents.
- `agent_blocked_ips_v` — Active IP blocks and attack categories.
- `real_users` — Reporting view that filters out `e2e-*` test users so metrics stay pure.

---

## 4. Constraints Summary

### Primary keys
`users.id` · `chats.id` · `user_projects.id` · `platform_models.slug` · `blocked_ips.ip` · `session.sid` · `agent_actions.id`
· (serial) `messages`, `logs`, `user_files`, `project_embeddings`, `global_knowledge`, `api_keys`, `payments`,
`user_memories`, `speech_audio`, `security_events`, `admin_audit`, `provider_keys`, `migrations`

### Unique
`users.email` · `api_keys.key_hash` · `global_knowledge.cve_id` · `payments.payment_id`
· `user_files (project_id, file_path)` · `speech_audio.message_id` · `migrations.name` · `user_preferences.user_id` (PK)

### Foreign keys
| Child | Column | → Parent | On Delete |
|---|---|---|---|
| `user_preferences` | `user_id` | `users.id` | CASCADE |
| `user_projects` | `user_id` | `users.id` | CASCADE |
| `api_keys` | `user_id` | `users.id` | CASCADE |
| `chats` | `user_id` | `users.id` | CASCADE |
| `logs` | `user_id` | `users.id` | CASCADE |
| `logs` | `model` | `platform_models.slug` | RESTRICT |
| `payments` | `user_id` | `users.id` | SET NULL |
| `user_memories` | `user_id` | `users.id` | CASCADE |
| `speech_audio` | `user_id` | `users.id` | CASCADE |
| `speech_audio` | `chat_id` | `chats.id` | SET NULL |
| `speech_audio` | `message_id` | `messages.id` | CASCADE |
| `user_files` | `project_id` | `user_projects.id` | CASCADE |
| `project_embeddings` | `project_id` | `user_projects.id` | CASCADE |
| `messages` | `chat_id` | `chats.id` | CASCADE |

---

## 5. Indexes of Note

| Index | Table | Purpose |
|---|---|---|
| `IDX_project_embeddings_embedding` | `project_embeddings` | HNSW cosine ANN search |
| `IDX_project_embeddings_project` | `project_embeddings` | Project scoping |
| `IDX_project_embeddings_project_file` | `project_embeddings` | Project + file lookups |
| `IDX_global_knowledge_embedding` | `global_knowledge` | HNSW cosine ANN search |
| `IDX_user_memories_embedding` | `user_memories` | HNSW cosine ANN search |
| `IDX_logs_model` | `logs` | Per-model usage rollups |
| `IDX_logs_model_created` | `logs` | Per-model usage over time |
| `IDX_security_events_type` | `security_events` | Security event category filtering |
| `IDX_security_events_created_at` | `security_events` | Chronological SIEM ordering |
| `IDX_blocked_ips_until` | `blocked_ips` | Block expiry lookups |
| `IDX_provider_keys_provider` | `provider_keys` | Key pool lookup by provider |
| `IDX_messages_via_speech` | `messages` | Audio turn filtering |
| `IDX_users_id_e2e` | `users` | Segregation index for E2E tests |

---

## 6. Row Level Security (RLS) & DB Agent Access

Row Level Security is enabled on **all 21 application tables** in the `public` schema.

### 6.1 Policy Rules

1. **Table Owner / Superuser (`postgres`):**
   - Tables are configured with `NO FORCE ROW LEVEL SECURITY`.
   - In PostgreSQL, superusers and table owners automatically bypass RLS.
   - In addition, an explicit permissive policy `postgres_full_access` (`FOR ALL TO postgres USING (true) WITH CHECK (true)`) is installed on every table.

2. **Active Backend Connection (`CURRENT_USER` & `service_role`):**
   - Every table carries `service_owner_full_access` (`FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)`).
   - In Supabase, the backend `service_role` has `service_role_full_access`.
   - Result: All Express endpoints, chat streams, background workers, session stores, and migrations run with **zero service interruption**.

3. **External PostgREST / Public Access Hardening (`anon`):**
   - Sensitive tables (`provider_keys`, `"session"`, `admin_audit`, `security_events`, `blocked_ips`, `api_keys`, `payments`, `users`, `agent_actions`) have **no anon policies** (default deny-all).
   - Public catalogs (`platform_models`, `global_knowledge`) permit `SELECT` queries for active records (`enabled = true`).

4. **Authenticated Users (`authenticated`):**
   - Scoped strictly to the owning user (`auth.uid() = user_id`).

---

### 6.2 DB Agent Access Verification Under RLS

The system uses two AI agent architectures. Both operate with full functionality under RLS:

#### A. Autonomous Coding Agent (`routes/agent.js`)
- Runs in Node.js on the backend server.
- Interacts with PostgreSQL exclusively through `db` (`database.js`).
- Because `database.js` connects via `DATABASE_URL` (which uses the `postgres` database user), it matches both `CURRENT_USER` and `postgres`.
- **Status:** **Full read/write access retained with zero interruption.**

#### B. Database Monitoring Agent (`agents/agent.js`, `agents/tools.js`, `agentWorker.js`)
The monitoring agent operates in two supported connection modes:

1. **Default Mode (using `DATABASE_URL`):**
   - `agentWorker.js` defaults `AGENT_RO_URL = process.env.DATABASE_URL`.
   - Queries execute as the database user (`postgres`), bypassing RLS restrictions.
   - **Status:** **Full inspection access retained.**

2. **Dedicated Low-Privilege Roles Mode (`agent_readonly` & `agent_proposer`):**
   - When configured via `agents/setup.sql`:
     - **Views:** The agent queries `agent_security_events_v`, `agent_usage_logs_v`, `agent_users_v`, `agent_messages_v`, and `agent_blocked_ips_v`. In PostgreSQL, views execute with the privileges of the **view owner (`postgres`)**, bypassing RLS on underlying tables.
     - **Base Table Queries (`query_table`):** Covered by our RLS policy `agent_readonly_select` (`FOR SELECT TO agent_readonly USING (true)`), which is applied to all tables when the role exists.
     - **Action Proposals (`propose_action`):** Covered by the policy `agent_proposer_insert` (`FOR INSERT TO agent_proposer WITH CHECK (status = 'pending')`) on `agent_actions`.
   - **Status:** **Fully functional and securely bounded.**

---

## 7. Schema Management

- **Boot-time DDL:** `database.js` creates tables idempotently (`CREATE TABLE IF NOT EXISTS`) on startup and automatically invokes `services/rlsSecurity.js` to ensure RLS is enabled and policies are active.
- **Migrations Ledger (`public.migrations`):**
  - `004_project_embeddings.sql` — project code semantic index
  - `005_global_knowledge.sql` — CVE/OWASP knowledge base
  - `006_billing_security_hygiene.sql` — billing ledger reconciliation and constraints
  - `007_enable_rls.sql` — Row Level Security (RLS) enforcement across all tables and agent policies
- **Seeders:** `scripts/seed-cves.js` populates `global_knowledge`.
