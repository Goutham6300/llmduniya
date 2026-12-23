# Database Monitoring Agent

## Files
- `setup.sql`    safe views, read-only role, proposal table (adapted to this app's real schema)
- `tools.js`     tool definitions and handlers (read-only queries + propose_action)
- `agent.js`     the agent loop (DeepSeek) with step, token and time limits and repeat detection
- `approvals.js` Express routes where a human approves or rejects proposed actions
- `package.json` `"type": "module"` so the ESM files run standalone

## Install
    npm install openai pg express        # openai SDK points at api.deepseek.com
Use `"type": "module"` in package.json (already set in `agents/package.json`).
## Environment variables
    DEEPSEEK_API_KEY=...            # or DEEPSEEK_KEY_1 (the app's variable)
    AGENT_RO_URL=postgres://...     # optional — read-only role (falls back to DATABASE_URL)
    AGENT_PROPOSER_URL=postgres://...  # optional — insert-only role (falls back to DATABASE_URL)
    ADMIN_DB_URL=...                # only used by approvals.js, never by the agent
    AGENT_MODEL=deepseek-chat       # optional, defaults to deepseek-chat

For local/dev you only need `DATABASE_URL` (the app's) + `DEEPSEEK_KEY_1`; both pools
fall back to `DATABASE_URL`. In production, provision `agent_readonly` / `agent_proposer`
via `setup.sql` and point the two URLs at them.

## Run
    node agent.js

Run it on a schedule with a Render cron job (for example every 30 minutes), or call
`runMonitor("Investigate failed logins in the last 6 hours")` from an admin route.

## Mount the approvals routes
    import { approvals } from "./approvals.js";
    app.use("/admin", approvals);   // after your auth middleware sets req.user

## Design rules to keep
- The agent role is read-only, sees views (not raw tables), and has short timeouts.
- The model never writes SQL. Every query is fixed and parameterized.
- Changes are only proposals. Humans approve; fixed code executes.
- Event/message text is untrusted: masked, truncated, and labeled as data.
- Keep the admin URL and service keys out of the agent process.

