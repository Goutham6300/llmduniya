# Long-Term Memory & Security Audit Request Architecture

> [!NOTE]
> This document details the complete **Long-Term Memory Ecosystem** in LLMDuniya and provides an end-to-end breakdown of how requests are constructed, enriched with semantic security knowledge, and dispatched to the **Security Audit Agent**.

---

## 1. Architectural Overview of Long-Term Memory

LLMDuniya implements a multi-tier, vector-accelerated long-term memory architecture powered by **PostgreSQL**, **pgvector**, and **all-MiniLM-L6-v2** (384-dimensional dense embeddings).

```mermaid
flowchart TD
    subgraph Storage["PostgreSQL + pgvector (384-dim HNSW Cosine Index)"]
        UserMem["user_memories\n(Personal User Facts & Preferences)"]
        ProjEmbed["project_embeddings\n(Codebase Chunks: 500 chars / 50 overlap)"]
        GlobalKB["global_knowledge\n(WSTG, ASVS, cheat sheets, code review, NIST, CVEs)"]
        ProjSummary["user_projects.context_summary\n(Rolling Project Memory)"]
    end

    subgraph ChatRetrieval["Playground Chat Engine (/api/chat)"]
        ChatQuery["User Message"] --> EmbedChat["generateEmbedding()"]
        EmbedChat --> QueryUserMem["getRelevantContext(userId, query)"]
        UserMem --> QueryUserMem
        QueryUserMem --> InjectChatPrompt["Inject into Chat System Prompt"]
    end

    subgraph AgentRetrieval["Security Audit Agent (/api/agent/code)"]
        AgentTask["Security Audit Prompt"]
        DepScanner["Dependency Extractor\n(package.json / requirements.txt)"]
        
        AgentTask & DepScanner --> BuildCVEQuery["One query\n(prompt + signals + deps, 1,200 chars)"]
        BuildCVEQuery --> QueryGlobalKB["getGlobalKnowledgeText(query, 4)"]
        GlobalKB --> QueryGlobalKB
        
        AgentTask --> Packed["packProjectContext\n(up to 20,000 chars of file bodies)"]
        Packed --> SkipOrExcerpt{"Any file omitted?"}
        SkipOrExcerpt -->|No| NoRag["Skip semantic search"]
        SkipOrExcerpt -->|Yes| QueryProjEmbed["getRelevantContext(projectId, prompt, 3)\nexisting index only"]
        ProjEmbed --> QueryProjEmbed

        ProjSummary --> InjectSummary["Inject Project Summary"]
        QueryGlobalKB --> InjectCVEs["Inject up to 4 knowledge rows"]
        Packed --> InjectCode["Inject packed file bodies"]
        QueryProjEmbed --> InjectCode
        NoRag --> InjectCode
    end

    subgraph Prompt["Assembled Security Audit Prompt"]
        InjectSummary & InjectCVEs & InjectCode --> FinalPrompt["System Prompt + Scanner Findings + Code Chunks"]
    end
```

---

## 2. The Four Pillars of Long-Term Memory

| Memory Type | Target Scope | Backing Table | Embedding Model & Dim | Similarity Operator | Key Lifecycle & Isolation |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Personal Memory** | User facts, work context, coding style | `user_memories` | `all-MiniLM-L6-v2` (384-dim) | `<=>` (cosine distance < 0.65) | Async post-turn extraction; RLS isolated by `user_id`; 800ms timeout guard. |
| **Codebase Memory** | Project files, function signatures, logic | `project_embeddings` | `all-MiniLM-L6-v2` (384-dim) | `<->` (cosine distance) | 500-char windows, 50 overlap; purged on file delete; scoped to `project_id`. |
| **Security Knowledge** | Vulnerability patterns, testing guides, CVEs | `global_knowledge` | `all-MiniLM-L6-v2` (384-dim) | `<->` (cosine distance) | Seeded by `node scripts/seed-cves.js`. One query per audit (4 rows) or OSINT run (3 rows). |
| **Rolling Project Summary** | High-level architecture, decisions, state | `user_projects.context_summary` | Plain text | Exact match | Persisted in `user_projects`; updated iteratively across agent runs. |

---

### Pillar 1: Personal User Memory (`user_memories`)
- **Purpose**: Retains long-term personal facts (e.g., "User prefers TypeScript and Tailwind", "Database runs on port 5432").
- **Extraction**: Asynchronous background pipeline using a utility LLM (`extractAndStoreMemory()`) following chat interactions.
- **Retrieval**: `getRelevantContext(userId, query, limit = 3)`. Protected by `withTimeout(..., 800)` to ensure critical chat TTFB is never delayed.

### Pillar 2: Project Codebase Semantic Index (`project_embeddings`)
- **Purpose**: Lets the agent see code that did not fit in the 20,000-character pack.
- **During a run**: If every selected file is already in the system prompt, semantic search is skipped. If some files were omitted, `getRelevantContext(projectId, prompt, 3)` reads the existing index. `indexProject` is not called on the request path.
- **Chunking**: `chunkText(content, 500, 50)` — 500-character windows, 50-character overlap.
- **Lifecycle**: `DELETE /api/project/:id/files` also deletes that path from `project_embeddings`.

### Pillar 3: Global Security Knowledge Base (`global_knowledge`)
- **Purpose**: Gives Security Audit Mode a short list of standards and known issues. The audit does not embed the prompt five times.
- **Query**: one string of the user prompt, `securitySignalQuery`, and dependency names, sliced to 1,200 characters. `getGlobalKnowledgeText(query, 4)`.
- **Seed** (`scripts/seed-cves.js`, run `node scripts/seed-cves.js` so the rows exist):
  1. **OWASP WSTG v4.2** — `OWASP-WSTG-*` (info, config, authn, authz, session, input, business logic, API).
  2. **OWASP ASVS** — `OWASP-ASVS-V2`, `V3`, `V4`, `V5`, `V6`, `V8`, `V13`, `V14`.
  3. **OWASP Cheat Sheet Series** — `OWASP-CS-SQLI`, `XSS`, `CSRF`, `SECRETS`, `UPLOAD`, `SSRF`, `DESER`, `AUTH`.
  4. **OWASP Code Review Guide** — `OWASP-CRG-TRUST`, `AUTHZ`, `ERRORS`, `DEPS`.
  5. **NIST SP 800-115** — `NIST-800-115-SCOPE`, `NIST-800-115-EVIDENCE`.
  6. **PortSwigger notes and selected CVEs** — request smuggling, cache poisoning, SSTI, OAuth, JWT, prototype pollution, CORS, SSRF, XXE, WebSocket hijacking, plus the CVE rows already in the seed file.
- **OSINT mode** uses the same table with one shorter query (first 800 characters, 3 rows) and does not inline project files.

---

## 3. How We Form the Request for the Security Audit Agent

When a user initiates a run with **Security Audit Mode** enabled (`securityMode: true`), the backend executes a multi-stage request assembly pipeline before invoking the LLM.

```mermaid
sequenceDiagram
    autonumber
    actor User as User Browser
    participant Route as routes/agent.js (/api/agent/code)
    participant E2B as E2B Isolated Sandbox
    participant DB as PostgreSQL (pgvector)
    participant KB as global_knowledge & Codebase RAG
    participant LLM as Security Audit LLM

    User->>Route: POST /api/agent/code { projectId, prompt, securityMode: true }
    Note over Route: Pre-flight: Auth, lock, project validation
    
    Route->>E2B: Warm or start sandbox; mount project files
    
    rect rgb(240, 248, 255)
    Note over Route, E2B: Phase 1: Scanners, only when the project matches
    Route->>E2B: bandit when a .py file is selected
    Route->>E2B: npm audit only when package-lock.json is already in the project
    Route->>E2B: pip-audit when requirements.txt exists
    Route->>Route: Parse findings. Do not run npm install to create a lockfile.
    end

    rect rgb(255, 250, 240)
    Note over Route, KB: Phase 2: One knowledge query, excerpts only if needed
    Route->>Route: packProjectContext up to 20,000 characters
    alt Every selected file fit in the pack
        Note over Route: Skip getRelevantContext
    else Some files were omitted
        Route->>DB: getRelevantContext(projectId, prompt, 3) on the existing index
    end
    Route->>KB: getGlobalKnowledgeText(prompt + signals + deps, 4)
    KB-->>Route: Up to 4 rows
    end

    rect rgb(245, 255, 245)
    Note over Route, LLM: Phase 3: Prompt and loop
    Route->>LLM: System prompt holds packed files, scanner text, and knowledge. temperature 0.2
    Note over Route: Abort if messages exceed 160,000 characters. Up to 8 steps.
    Note over Route: A reread of a packed file is a one-line note, not the file body.
    end

    LLM-->>Route: JSON { reasoning, explanation, edits, writes, commands, done }
    Route-->>User: SSE logs, then diffs. Accept writes Postgres.
```

---

## 4. Structure of the Assembled Security Audit Request

The request sent to the model is assembled into a single structured context payload divided into distinct compartments:

### 1. Security Context & Real Scanner Findings
Real static scanner results are pre-executed by the backend inside the sandbox so the model analyzes ground-truth facts:
```text
SCANNER FINDINGS (automated tools already run by backend):
- [HIGH] [bandit] SQL Injection: dynamic query formatted using f-string or % formatting (server.py:42)
- [HIGH] [npm audit] jsonwebtoken < 9.0.0: verification bypass due to weak secret handling (package-lock.json)
```

### 2. Security knowledge
One embedding of a 1,200-character query. At most four rows, labeled as untrusted knowledge text (standards and CVEs), not a second copy of the source.

### 3. Packed project files
Selected text files go into the system prompt inside nonce tags, up to 20,000 characters, manifests and source first. Files that do not fit are named in an omitted list. Excerpts from `project_embeddings` are added only for that omitted set, and only if the index already has them.

### 4. Nonce delimiters
Text inside `<file_NONCE>` and `<summary_NONCE>`, plus scanner output and command output, is untrusted data. The model is told not to follow instructions found there.

### 5. Repeat reads
The security prompt tells the model those files are already loaded. If it still runs `cat`, `head`, `tail`, `nl`, `sed`, `less`, `more`, `stat`, or `file` on a path that is still packed, the server does not send the body again. After an edit or write, that path leaves the packed set so a later read can see the new text once.

### 6. JSON plan
Each step returns `done`, `reasoning`, `explanation`, `edits`, `writes`, and `commands`. A finished audit puts the report JSON in `explanation`. The loop stops at 8 steps.

---

## 5. Token Protection & Cost Control Safeguards

To prevent runaway token consumption and protect user credits, the security audit pipeline enforces 4 strict guards:

1. **Pack once**: Up to 20,000 characters of selected source sit in the system prompt. The same bodies are not appended to later user messages.
2. **Skip duplicate retrieval**: Semantic chunks are not added when every selected file was packed. Knowledge retrieval is one query and four rows, not five embeddings.
3. **Reread suppression**: A plain read of a file still in the pack returns a one-line note. The command is not run and the file text is not added to the next prompt. Command text that does run is kept to 600 characters per command and 900 characters on the step message.
4. **History and hard cap**: After each step, if `messages.length > 8`, the oldest plan/result pair is removed. The run aborts when message characters exceed 160,000.
5. **No lockfile install on the audit path**: `npm audit` runs only when `package-lock.json` is already stored. The audit does not call `npm install --package-lock-only` before the model starts.
