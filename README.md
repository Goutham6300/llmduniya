# LLMDuniya

LLMDuniya is a multi-model AI playground built for users in India. You sign in with Google, top up a wallet in rupees with Razorpay (UPI or card), and chat with models from OpenAI, Anthropic, DeepSeek, xAI (Grok) and Gemini. It also has a coding agent that works on project files inside an E2B sandbox.

Live demo: https://llmduniya.onrender.com

## Features

- **Playground chat.** Streaming replies over SSE, chat history, image input, voice input through AssemblyAI, and per-chat preferences for reasoning, format and style.
- **Usage based billing.** Each request reserves an amount from the wallet first and settles the real token cost afterwards (provider USD price x 96 x 1.30). `.edu` / `.ac.in` accounts use credits instead of the wallet.
- **Payments.** Razorpay checkout and webhook verification credit the wallet after a successful payment.
- **Coding agent.** Projects and files are stored in Postgres. The agent can code, run a security audit, or do OSINT work in an E2B sandbox, and shows diffs that you accept or reject. It supports folder upload, download and git push.
- **Long-term memory and search.** `all-MiniLM-L6-v2` embeddings (run in a worker thread) stored in PostgreSQL with pgvector, used for user memory, project code search and a security knowledge base.
- **API keys.** Users can create Bearer keys to call `/api/chat` from scripts.
- **Provider key pools.** Several keys per provider (`OPENAI_KEY_1`, `OPENAI_KEY_2`, ...) with automatic rotation when a key fails or hits a rate limit.
- **Security.** Prompt-injection and attack pattern detection, IP blocking, rate limits, CSRF checks, Helmet/CSP, encrypted chat text and stored provider keys (AES-256-GCM), and RLS migrations.
- **Admin console.** Served on a configurable `ADMIN_PATH`: users, provider keys, model catalog, SIEM view, metrics and a read-only database monitoring agent.

## Tech stack

- Node.js 20, Express 5
- PostgreSQL with pgvector, Redis for sessions and rate limits (optional)
- Google Identity for sign-in, Razorpay for payments
- OpenAI and Anthropic SDKs, Hugging Face Transformers (ONNX), E2B code interpreter
- Plain HTML, CSS and JavaScript on the frontend

## Project layout

```
server.js            Express app: sessions, auth, payments, speech, mounts routes
database.js          Postgres pool, schema and startup migrations
routes/              chat.js, agent.js, admin.js
lib/                 model catalog, key pools, encryption, preferences
services/            memory, embeddings, semantic index, IP blocklist, RLS checks
agents/              read-only database monitoring agent
migrations/          SQL migrations
public/              frontend pages, CSS and JS
scripts/             seed script for the security knowledge base
```

## Running locally

You need Node.js 20+, a PostgreSQL database with the `vector` extension, and Redis if you want shared sessions.

```bash
git clone https://github.com/Goutham6300/llmduniya.git
cd llmduniya
npm install
cp .env.example .env
# edit .env and fill in your values
npm start
```

The app listens on http://localhost:3000 by default. The schema is created on startup by `database.js`.

For the agent sandbox, build the E2B template once if you want the extra tools:

```bash
e2b template create dev-env -d e2b.Dockerfile
```

## Environment variables

All settings come from environment variables. `.env.example` lists every one with placeholder values.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string (required) |
| `REDIS_URL` | Redis for sessions and rate limiting (required in production) |
| `SESSION_SECRET` | Session signing secret, at least 32 characters (required) |
| `ENCRYPTION_KEY` | Key for encrypting chat text and stored provider keys. Falls back to `SESSION_SECRET` |
| `GOOGLE_CLIENT_ID` | Google OAuth client ID for sign-in (required) |
| `ALLOWED_LOGIN_EMAILS` | Optional comma-separated allowlist of accounts that can sign in |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Razorpay payments |
| `OPENAI_KEY_1`, `ANTHROPIC_KEY_1`, `DEEPSEEK_KEY_1`, `GROK_KEY_1`, `GEMINI_KEY_1`, `OPENROUTER_KEY_1` | Provider keys. Add `_KEY_2`, `_KEY_3` for more |
| `ASSEMBLYAI_API_KEY` | Speech to text |
| `E2B_API_KEY` | E2B sandbox for the agent |
| `ADMIN_EMAILS`, `ADMIN_PATH`, `ADMIN_IP_ALLOWLIST` | Admin console access |

## Deployment

The live version runs on Render with `node server.js` as the start command and `/health` as the health check. Keep secrets in the Render dashboard, not in the repo.

## Docs

- `DATABASE.md`: schema and data flows
- `process_architecture.md`, `process-maps.md`: request flows
- `SECURITY_AUDIT_MEMORY_ARCHITECTURE.md`: memory and security audit design
- `DATABASE_AGENT_AND_WORKERS.md`: monitoring agent and worker threads
- `model-prices.md`: model pricing reference
