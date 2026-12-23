require('dotenv').config({ override: true });
const { Pool } = require('pg');
const metrics = require('./metrics');
let enableRowLevelSecurity;
try {
  ({ enableRowLevelSecurity } = require('./services/rlsSecurity'));
} catch (e) {
  enableRowLevelSecurity = async () => {};
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('❌ FATAL: DATABASE_URL is missing.');
  process.exit(1);
}

let dbUrl;
try { dbUrl = new URL(connectionString); } catch (e) {
  console.error('❌ FATAL: DATABASE_URL is not a valid URL.');
  process.exit(1);
}

const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(dbUrl.hostname);
let useSSL = !isLocalHost;
if (process.env.DATABASE_SSL === 'true') useSSL = true;
if (process.env.DATABASE_SSL === 'false') useSSL = false;

const pool = new Pool({
  connectionString,
  ssl: useSSL ? { rejectUnauthorized: false } : false,
  connectionTimeoutMillis: 10000,
  // Keep a few idle connections warm so requests don't pay TLS/handshake
  // costs. Larger max because /api/chat issues several queries per request.
  max: Number(process.env.PG_POOL_MAX) || 20,
  min: Number(process.env.PG_POOL_MIN) || 4,
  idleTimeoutMillis: 30000,
  keepAlive: true,
});

pool.on('error', (err) => console.error('❌ Unexpected pool error:', err));

// ============================================================
// METRICS WRAPPERS
// NOTE: we do NOT monkey-patch pool.query / pool.connect. pg's pool.query()
// internally calls this.connect(callback); overriding connect with an async
// function that ignored the callback made EVERY query hang forever, so
// initDB() never finished and the server never started listening.
// ============================================================
const isSelect = (text) => typeof text === 'string' && /^\s*select/i.test(text);

async function timedQuery(text, params) {
  const start = Date.now();
  try {
    const result = await pool.query(text, params);
    if (isSelect(text)) metrics.record('db_query', Date.now() - start, { rows: result.rowCount });
    return result;
  } catch (error) {
    metrics.record('db_error', Date.now() - start, { error: error.message });
    throw error;
  }
}

async function connect() {
  const client = await pool.connect();
  if (!client.__timed) {
    client.__timed = true;
    const originalClientQuery = client.query.bind(client);
    client.query = async function (text, params) {
      const start = Date.now();
      try {
        const result = await originalClientQuery(text, params);
        if (isSelect(text)) metrics.record('db_query_tx', Date.now() - start, { rows: result.rowCount });
        return result;
      } catch (error) {
        metrics.record('db_error_tx', Date.now() - start, { error: error.message });
        throw error;
      }
    };
  }
  return client;
}

// ============================================================
// DATABASE INITIALIZATION
// ============================================================
// Open a handful of connections up front so the first chat requests don't pay
// connection-establishment latency. Best-effort and non-blocking.
function warmPool(count = 4) {
  for (let i = 0; i < count; i++) {
    pool.connect()
      .then((client) => client.release())
      .catch(() => {});
  }
}

async function waitForConnection(retries = 5, delayMs = 2000) {
  for (let i = 1; i <= retries; i++) {
    try { await pool.query('SELECT 1'); return; } catch (err) {
      if (i === retries) throw err;
      await new Promise(r => setTimeout(r, delayMs));
    }
  }
}

async function initDB() {
  await waitForConnection();
  warmPool();

  let hasVector = true;
  try { await pool.query(`CREATE EXTENSION IF NOT EXISTS vector;`); }
  catch (e) { hasVector = false; console.warn('⚠️ pgvector is not available, long-term memory disabled:', e.message); }
  try { await pool.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto";`); }
  catch (e) { console.warn('⚠️ pgcrypto extension not created:', e.message); }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT,
      picture TEXT,
      plan TEXT DEFAULT 'Free',
      wallet_balance DECIMAL(10,4) DEFAULT 10.00,
      credits DECIMAL(10,4) DEFAULT 10.00,
      account_type TEXT DEFAULT 'individual',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS "session" (
      "sid" varchar NOT NULL PRIMARY KEY,
      "sess" json NOT NULL,
      "expire" timestamp(6) NOT NULL
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_session_expire" ON "session" ("expire");`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY DEFAULT gen_random_uuid()::text,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT DEFAULT 'New Chat',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_chats_user_id" ON chats (user_id);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_chats_created_at" ON chats (created_at DESC);`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      model TEXT,
      input_tokens INTEGER DEFAULT 0,
      output_tokens INTEGER DEFAULT 0,
      cost_inr DECIMAL(10,6) DEFAULT 0.000000,
      image_data TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_messages_chat_id" ON messages (chat_id);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_messages_created_at" ON messages (created_at);`);

  if (hasVector) {
    try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS user_memories (
        id SERIAL PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        content TEXT NOT NULL,
        embedding vector(384) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_user_memories_embedding" ON user_memories USING hnsw (embedding vector_cosine_ops);`);
    await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_user_memories_user_id" ON user_memories (user_id);`);
    } catch (e) { console.warn('⚠️ user_memories setup failed:', e.message); }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      reasoning_mode TEXT DEFAULT 'default',
      output_format TEXT DEFAULT 'markdown',
      response_style TEXT DEFAULT 'balanced',
      memory_enabled BOOLEAN DEFAULT TRUE
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS logs (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      model TEXT NOT NULL,
      prompt_tokens INTEGER,
      completion_tokens INTEGER,
      cost_inr NUMERIC(10,6) DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_logs_user_id" ON logs (user_id);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_logs_created_at" ON logs (created_at);`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key_name TEXT DEFAULT 'Default Key',
      key_hash TEXT NOT NULL UNIQUE,
      key_prefix TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      last_used_at TIMESTAMP,
      expires_at TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_api_keys_user_id" ON api_keys (user_id);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_api_keys_key_hash" ON api_keys (key_hash);`);

  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS account_type TEXT DEFAULT 'individual';`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS credits DECIMAL(10,4) DEFAULT 10.00;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS wallet_balance DECIMAL(10,4) DEFAULT 10.00;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS name TEXT;`);
  await pool.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS picture TEXT;`);

  await pool.query(`ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS memory_enabled BOOLEAN DEFAULT TRUE;`);
  await pool.query(`ALTER TABLE logs ADD COLUMN IF NOT EXISTS cost_inr NUMERIC(10,6) DEFAULT 0;`);

  await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS via_speech BOOLEAN NOT NULL DEFAULT FALSE;`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_messages_via_speech" ON messages (chat_id, created_at DESC) WHERE via_speech = TRUE;`);
  await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS image_data TEXT;`);
  await pool.query(`ALTER TABLE messages ADD COLUMN IF NOT EXISTS cost_inr DECIMAL(10,6) DEFAULT 0.000000;`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS speech_audio (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      chat_id TEXT REFERENCES chats(id) ON DELETE SET NULL,
      message_id INTEGER UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
      mime_type TEXT NOT NULL DEFAULT 'audio/wav',
      audio BYTEA NOT NULL,
      duration_ms INTEGER,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_speech_audio_user" ON speech_audio (user_id, created_at DESC);`);
  await pool.query(`ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS expires_at TIMESTAMP;`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS platform_models (
      slug TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      provider TEXT NOT NULL,
      upstream_model TEXT NOT NULL,
      input_usd NUMERIC(12,4) NOT NULL,
      output_usd NUMERIC(12,4) NOT NULL,
      context_limit INTEGER NOT NULL DEFAULT 128000,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS provider_keys (
      id SERIAL PRIMARY KEY,
      provider TEXT NOT NULL,
      label TEXT NOT NULL,
      key_ciphertext TEXT NOT NULL,
      key_hint TEXT NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_provider_keys_provider" ON provider_keys (provider);`);
  await pool.query(`ALTER TABLE platform_models ADD COLUMN IF NOT EXISTS base_url TEXT;`);
  await pool.query(`ALTER TABLE provider_keys ADD COLUMN IF NOT EXISTS base_url TEXT;`);

  const seedModels = [
    ['gpt-6-astra', 'GPT-6 Astra', 'openai', 'gpt-6-astra', 10, 50, 128000],
    ['gpt-6.1-sol', 'GPT-6.1 Sol', 'openai', 'gpt-6.1-sol', 2, 10, 128000],
    ['gpt-6-luna', 'GPT-6 Luna', 'openai', 'gpt-6-luna', 0.10, 0.50, 128000],
    ['gpt-4o', 'GPT-4o', 'openai', 'gpt-4o', 2.50, 10, 128000],
    ['gpt-4o-mini', 'GPT-4o Mini', 'openai', 'gpt-4o-mini', 0.15, 0.60, 128000],
    ['claude-sonnet-5.5', 'Claude Sonnet 5.5', 'anthropic', 'claude-sonnet-5-5', 2, 10, 200000],
    ['claude-haiku-5.5', 'Claude Haiku 5.5', 'anthropic', 'claude-haiku-5-5', 0.10, 0.50, 100000],
    ['claude-opus-5.5', 'Claude Opus 5.5', 'anthropic', 'claude-opus-5-5', 4, 20, 200000],
    ['deepseek-v4-pro', 'DeepSeek V4 Pro', 'deepseek', 'deepseek-reasoner', 1.32, 3.96, 64000],
    ['deepseek-flash', 'DeepSeek Flash', 'deepseek', 'deepseek-chat', 0.30, 1.20, 64000],
    ['grok-4.7', 'Grok 4.7', 'grok', 'grok-4.7', 2, 6, 200000],
    ['grok-4.3', 'Grok 4.3', 'grok', 'grok-4.3', 1.25, 2.50, 200000],
    ['grok-build', 'Grok Build', 'grok', 'grok-build-0.1', 1, 2, 200000],
    ['gemini-3.8-flash', 'Gemini 3.8 Flash', 'gemini', 'gemini-3.8-flash', 0.75, 3.75, 128000],
    ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite', 'gemini', 'gemini-3.5-flash-lite', 0.30, 2.50, 128000],
    ['gemini-3.1-pro', 'Gemini 3.1 Pro', 'gemini', 'gemini-3.1-pro-preview', 2, 12, 128000],
    ['local-qwen', 'Local Qwen 2.5 (Free)', 'local', 'qwen2.5-coder:7b', 0, 0, 32768]
  ];
  for (const row of seedModels) {
    await pool.query(
      `INSERT INTO platform_models (slug, label, provider, upstream_model, input_usd, output_usd, context_limit)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (slug) DO NOTHING`,
      row
    );
  }

  await pool.query(`UPDATE platform_models SET upstream_model = REPLACE(upstream_model, '5.5', '5-5') WHERE provider = 'anthropic' AND upstream_model LIKE 'claude-%5.5'`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS admin_audit (
      id SERIAL PRIMARY KEY,
      admin_email TEXT NOT NULL,
      action TEXT NOT NULL,
      target TEXT,
      ip TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // --- SECURITY / SIEM ---
  await pool.query(`
    CREATE TABLE IF NOT EXISTS security_events (
      id SERIAL PRIMARY KEY,
      user_id TEXT,
      ip TEXT,
      event_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'low',
      path TEXT,
      detail TEXT,
      user_agent TEXT,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_security_events_created_at" ON security_events (created_at DESC);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_security_events_ip" ON security_events (ip);`);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_security_events_severity" ON security_events (severity);`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS blocked_ips (
      ip TEXT PRIMARY KEY,
      reason TEXT,
      event_type TEXT,
      severity TEXT DEFAULT 'high',
      hit_count INTEGER NOT NULL DEFAULT 1,
      blocked_by TEXT DEFAULT 'auto',
      blocked_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_blocked_ips_until" ON blocked_ips (blocked_until);`);
  // Migrate older naive TIMESTAMP columns to TIMESTAMPTZ so reads are unambiguous.
  await pool.query(`ALTER TABLE blocked_ips ALTER COLUMN blocked_until TYPE TIMESTAMPTZ USING blocked_until AT TIME ZONE 'UTC';`).catch(() => {});
  await pool.query(`ALTER TABLE security_events ALTER COLUMN created_at TYPE TIMESTAMPTZ USING created_at AT TIME ZONE 'UTC';`).catch(() => {});

  await pool.query(`
    CREATE TABLE IF NOT EXISTS payments (
      id SERIAL PRIMARY KEY,
      payment_id TEXT UNIQUE NOT NULL,
      order_id TEXT,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      amount NUMERIC(12,2) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_payments_user_id" ON payments (user_id);`);

  // --- AI AGENT WORKSPACE: persistent, isolated per-user coding projects ---
  // A project belongs to exactly one user; files belong to a project. Every query
  // is scoped by user_id, so one user can never reach another user's data. File
  // contents live in Postgres permanently and are only synced to an E2B sandbox
  // while a task runs.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_projects (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_name TEXT NOT NULL,
      context_summary TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_user_projects_user" ON user_projects (user_id, updated_at DESC);`);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS user_files (
      id SERIAL PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES user_projects(id) ON DELETE CASCADE,
      file_path TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (project_id, file_path)
    );
  `);
  await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_user_files_project" ON user_files (project_id);`);

  // Semantic indexing (Week 4): per-project codebase chunks + embeddings used by
  // the agent's vector search to auto-select relevant files. Embeddings come from
  // services/embedder.js (Xenova/all-MiniLM-L6-v2, 384-dim).
  if (hasVector) {
    try {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS project_embeddings (
          id SERIAL PRIMARY KEY,
          project_id TEXT NOT NULL REFERENCES user_projects(id) ON DELETE CASCADE,
          file_path TEXT NOT NULL,
          chunk_text TEXT NOT NULL,
          embedding vector(384) NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_project_embeddings_embedding" ON project_embeddings USING hnsw (embedding vector_cosine_ops);`);
      await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_project_embeddings_project" ON project_embeddings (project_id);`);
      await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_project_embeddings_project_file" ON project_embeddings (project_id, file_path);`);

      // Global Security Knowledge Base: known CVEs / OWASP rules used by the
      // agent's Security Audit Mode to recognise known vulnerabilities.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS global_knowledge (
          id SERIAL PRIMARY KEY,
          cve_id TEXT UNIQUE,
          description TEXT NOT NULL,
          severity TEXT,
          embedding vector(384) NOT NULL
        );
      `);
      await pool.query(`CREATE INDEX IF NOT EXISTS "IDX_global_knowledge_embedding" ON global_knowledge USING hnsw (embedding vector_cosine_ops);`);
    } catch (e) { console.warn('⚠️ project_embeddings setup failed:', e.message); }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.migrations (
      id integer PRIMARY KEY,
      name varchar(100) UNIQUE NOT NULL,
      hash varchar(40) NOT NULL,
      executed_at timestamp default current_timestamp
    );
  `);

  if (typeof enableRowLevelSecurity === 'function') {
    await enableRowLevelSecurity(pool);
  }

  console.log('✅ Database connected and tables ready.');
}

const ready = initDB().catch((err) => {
  console.error('❌ Database initialization failed:', err);
  process.exit(1);
});

module.exports = {
  query: timedQuery,
  connect,
  close: () => pool.end(),
  pool,
  ready
};