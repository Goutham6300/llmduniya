# LLMDuniya process maps

Two flows as they work in the current code (`server.js`, `public/dashboard.html`, `public/agent.html`).

---

## 1. Playground prompt → reply

Typed text, an image, or a finished speech transcript all end in the same chat path. Speech adds extra steps before `POST /api/chat`.

```mermaid
sequenceDiagram
    actor User
    participant UI as Playground (dashboard.html)
    participant AAI as AssemblyAI (speech only)
    participant API as Express /api/chat
    participant DB as PostgreSQL
    participant LLM as OpenAI / Anthropic / DeepSeek

    User->>UI: Type prompt or finish speech
    opt Speech
        UI->>API: POST /api/speech/token (session cookie + CSRF header)
        API->>DB: Debit speech fee
        API-->>UI: Short-lived streaming token
        UI->>AAI: WebSocket PCM
        AAI-->>UI: Live transcript
        UI->>API: POST /api/speech/audio (WAV)
        API->>API: ffmpeg WAV → AAC MP4
        API->>DB: Insert speech_audio
        API-->>UI: speechAudioId
    end
    UI->>UI: Ensure chat exists, paint user bubble, loading state
    UI->>API: POST /api/chat SSE (messages, model, chatId, speech flags)
    API->>API: Session or API-key auth, CSRF, rate limit, model catalog
    API->>API: checkAttack + sanitizeInput on last user text
    API->>DB: Own the chat row; insert encrypted user message
    opt Speech audio id
        API->>DB: Link speech_audio.message_id
    end
    API->>DB: Preferences, balance column, memory snippets
    API->>DB: Load last 40 messages, decrypt, trim context
    API->>DB: Reserve estimated INR on wallet/credits
    API->>LLM: Stream completion (system prompt + history)
    LLM-->>API: Token deltas
    API-->>UI: SSE data: { chunk }
    API->>DB: Settle reserve to real cost (inrFor)
    API-->>UI: SSE data: { done, remainingCredits, tokenData }
    API->>DB: Insert encrypted AI message + usage log (after response ends)
    UI->>UI: Markdown + DOMPurify, cost line, copy/rewrite
```

### Step by step

1. **Input**
   - Send / Enter on `#chatInput` calls `sendMessage()`.
   - Speech: mic → `POST /api/speech/token` → AssemblyAI WS → transcript → optional WAV upload → `sendMessage(note, speechAudioId)`.
2. **Client prep** (`sendMessage` / `callChatAPI`)
   - Refuse images on DeepSeek.
   - Create a chat with `POST /api/chats` if none is open.
   - Push the user turn into local `chat.messages`.
   - `POST /api/chat` with cookie, `X-Requested-With: XMLHttpRequest`, JSON `{ messages, model, chatId, speech, speechAudioId }`.
3. **Server gate** (`server.js`)
   - `authenticateApiKey`: session user, or `Bearer` API key hashed with SHA-256.
   - Chat rate limiter (20 / minute).
   - Model must be an enabled catalog row.
   - Last message must be role `user`.
   - Image must match PNG/JPEG/WEBP/GIF data-URL size rules.
   - `checkAttack(userText)` may 403 and record SIEM / IP block.
   - `sanitizeInput` strips nulls, zero-width chars, and some wrapper tokens.
4. **Persist the user turn**
   - Verify `chats.id` belongs to this user, or insert a new chat.
   - Insert `messages` with `encryptSecret(userText)`, `via_speech`, optional image.
   - If speech, attach `speech_audio` only when `user_id` matches and `message_id IS NULL`.
5. **Build model context**
   - Preferences become the system prompt (`reasoning_mode`, `output_format`, `response_style`).
   - Optional RAG memories.
   - Last 40 messages, decrypted; images only on recent user turns (not DeepSeek).
   - Rough token estimate; Haiku hard-capped at 100k; long threads may be summarized.
6. **Money**
   - Reserve `inrFor(model, estIn, outReserve)` on `wallet_balance` or `credits`.
   - Formula stays split input/output USD × 96 × 1.30.
   - After the stream, real tokens settle the reserve; leftover is refunded.
7. **Stream back**
   - Headers: `text/event-stream`.
   - Each delta: `data: {"chunk":"..."}`.
   - Finish: `data: {"done":true,"chatId","remainingCredits","tokenData":{input,output,costInr}}`.
   - Browser paints markdown through `DOMPurify.sanitize(marked.parse(...))`, then cost and actions.
8. **After the browser is done**
   - Encrypted assistant row + `logs` insert run in the background.
   - Optional memory extraction from the user text.

Empty restored chats still only show the greeting. Returning from Settings uses `llmduniya-resume-chat` in `sessionStorage`, not a fresh greeting.

---

## 2. Agent workspace

The live workspace is `/agent` (`public/agent.html`). It does not edit the LLMDuniya repo on disk. Files live in Postgres (`user_projects` / `user_files`), scoped by `user_id`.

```mermaid
sequenceDiagram
    actor User
    participant WS as Agent workspace
    participant API as Express /api/agent/code
    participant DB as PostgreSQL
    participant LLM as Selected model
    participant SBX as E2B sandbox

    User->>WS: Upload files or a folder, pick coding / security / OSINT, Run
    WS->>API: POST { projectId, prompt, filesToEdit, model, securityMode, osintMode }
    API->>DB: Load the project only if user_id matches
    API->>API: Pack up to 20,000 chars (none in OSINT). One knowledge query in security or OSINT.
    API->>DB: Reserve wallet for 8 steps
    API->>SBX: mkdir once, write selected files
    loop Up to 8 steps
        API->>LLM: System prompt already contains packed files
        LLM-->>API: JSON edits, writes, commands
        alt Read of a file still packed
            API->>API: One-line note. Body not sent again.
        else Other command or edit
            API->>SBX: Apply it. Drop an edited path from the packed set.
        end
    end
    API-->>WS: SSE done with diffs
    User->>API: POST /api/agent/approve to store an accepted file
```

### Step by step

1. **Workspace**
   - Create a project (`POST /api/project/create`).
   - Single files use `POST /api/project/:id/upload`. A folder is split into ~24,000-character chunks on `POST /api/project/:id/upload-part` so one large file is not a single 12mb JSON body.
   - Download builds a zip in the browser from stored files plus unsaved diffs.
   - Git push (`POST /api/project/:id/git-push`) sends an HTTPS remote and a token used once. The token is not stored.
2. **Ownership**
   - `getOwnedProject` returns 404 for another user's project.
   - Paths go through `sanitizeFilePath` / `normalizeAgentPath`.
3. **Context**
   - Coding and security inline up to 20,000 characters (`FILE_PACK_CHARS`).
   - If every selected file fit, semantic search is skipped.
   - If some files were left out, up to 3 existing chunks are added. The turn does not reindex.
   - Security: Bandit for Python, `npm audit` only with `package-lock.json`, pip-audit for `requirements.txt`, then 4 knowledge rows.
   - OSINT: no file bodies in the prompt, 3 knowledge rows from the first 800 characters of the task.
4. **Loop**
   - At most 8 model calls (`AGENT_MAX_ITERATIONS`).
   - A plain read of a file still in the pack is not executed and its text is not added to the next message.
   - Other command output kept for the model is 600 characters per command and 900 characters for the step.
   - History drops the oldest pair once `messages.length > 8`.
   - The run stops above 160,000 characters of messages.
5. **Save**
   - The SSE `done` event carries `diffs`. Postgres updates on Accept (`POST /api/agent/approve`).
6. **Wallet**
   - Same `inrFor` formula as chat. The first reserve is output reserve × 8. `ensureBudget` tops up if a later step needs more. Unspent reserve is refunded.

### Legacy disk agent (`POST /api/agent/execute`)

Disabled (`410`). Use `POST /api/agent/code` with a project the user owns.
