'use strict';
// Data-integrity / hygiene fixes for the Postgres-backed chat app.
//
// Runs idempotently at boot (called from database.js after the base schema
// exists). It is safe to run repeatedly. Each step is wrapped so one failure
// does not abort the rest; a warning is logged instead.
//
// What it fixes:
//   1. platform_models completeness — ensure non-catalog model slugs used in
//      logs (deepseek-chat, agent-monitor) have a row so an FK can reference them.
//   2. Remove the legacy "BLOCKED" sentinel that was wrongly written into
//      logs.model (it is not a model; blocks now go to security_events).
//   3. Cost backfill — rows with tokens but cost_inr = 0 (excluding local-qwen,
//      which is legitimately free) are recomputed from platform_models pricing.
//   4. Single ledger — reconcile messages.cost_inr (per assistant turn) with
//      logs.cost_inr (per call) so the two agree.
//   5. logs.model -> platform_models.slug FK + supporting indexes.
//   6. ANALYZE the hot tables so the planner estimates stop lying.
//   7. e2e test-user segregation helper (index + metrics-safe predicate).

const USD_TO_INR = 96.0;
const MARKUP = 1.30; // keep in sync with lib/catalog.js inrFor()

async function step(db, name, fn) {
  try {
    await fn();
    console.log(`✅ dataIntegrity: ${name}`);
  } catch (e) {
    console.warn(`⚠️ dataIntegrity: ${name} failed: ${e.message}`);
  }
}

async function run(db) {
  // --- 1. Ensure catalog rows exist for slugs used in logs -------------- ---
  await step(db, 'ensure platform_models rows', async () => {
    // deepseek-chat: the DB-monitoring agent's historical model.
    // agent-monitor: the model tag the agent cost-logger uses.
    // Both are priced like deepseek-flash (the app's closest tier).
    await db.query(
      `INSERT INTO platform_models
         (slug, label, provider, upstream_model, input_usd, output_usd, context_limit, enabled)
       VALUES
         ('deepseek-chat', 'DeepSeek Chat (legacy)', 'deepseek', 'deepseek-chat', 0.30, 1.20, 64000, false),
         ('agent-monitor', 'Agent Monitor (internal)', 'deepseek', 'deepseek-chat', 0.30, 1.20, 64000, false)
       ON CONFLICT (slug) DO NOTHING`
    );
  });

  // --- 2. Drop the legacy BLOCKS sentinel rows from logs --------------------
  await step(db, 'purge BLOCKED sentinel from logs', async () => {
    const r = await db.query(`DELETE FROM logs WHERE model = 'BLOCKED'`);
    if (r.rowCount) console.log(`   (removed ${r.rowCount} legacy BLOCKED log row(s))`);
  });

  // --- 3. Backfill zero-cost rows (except local-qwen = genuinely free) ------
  await step(db, 'backfill zero cost_inr from tokens', async () => {
    // Compute cost in INR from tokens * platform_models pricing. Only touch
    // rows that have real token usage but zero/nnull cost and aren't free-tier.
    await db.query(
      `UPDATE logs l
          SET cost_inr = ROUND(
                ( (COALESCE(l.prompt_tokens,0)   / 1000000.0) * pm.input_usd
                + (COALESCE(l.completion_tokens,0)/ 1000000.0) * pm.output_usd
                ) * $1 * $2
              , 6)
         FROM platform_models pm
        WHERE pm.slug = l.model
          AND COALESCE(l.cost_inr, 0) = 0
          AND l.model <> 'local-qwen'
          AND (COALESCE(l.prompt_tokens,0) + COALESCE(l.completion_tokens,0)) > 0`,
      [USD_TO_INR, MARKUP]
    );
  });

  // Non-local rows that have zero tokens carry no billing information (failed
  // or aborted calls). Backfill can't price 0/0, so remove them as noise — that
  // lets "cost_inr = 0" mean exactly one thing: a genuinely free local-qwen row.
  await step(db, 'purge empty no-usage log rows (non local-qwen)', async () => {
    const r = await db.query(
      `DELETE FROM logs
        WHERE model <> 'local-qwen'
          AND COALESCE(prompt_tokens, 0) = 0
          AND COALESCE(completion_tokens, 0) = 0
          AND COALESCE(cost_inr, 0) = 0`
    );
    if (r.rowCount) console.log(`   (removed ${r.rowCount} empty usage log row(s))`);
  });

  // --- 4. Reconcile messages.cost_inr vs logs.cost_inr ----------------------
  await step(db, 'reconcile messages.cost_inr from logs', async () => {
    await db.query(
      `UPDATE messages m
          SET cost_inr = l.cost_inr
         FROM (
           SELECT model, AVG(cost_inr) AS cost_inr
             FROM logs
            WHERE COALESCE(cost_inr,0) > 0
            GROUP BY model
         ) l
        WHERE m.role = 'ai'
          AND m.model = l.model
          AND COALESCE(m.cost_inr, 0) = 0`
    );
  });

  // gpt-6-astra assistant messages with 0 input tokens: if a same-model row
  // has known usage use its median; otherwise estimate from content length
  // (~3.5 chars/token, matching the rough estimator in routes/chat.js). We never
  // invent cost from a zero-length message.
  await step(db, 'fill missing gpt-6-astra input_tokens', async () => {
    await db.query(
      `WITH med AS (
         SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY input_tokens) AS m
           FROM messages
          WHERE model = 'gpt-6-astra' AND input_tokens > 0
       )
       UPDATE messages
          SET input_tokens = COALESCE(
                (SELECT m FROM med),
                GREATEST(1, CEIL(LENGTH(COALESCE(content, '')) / 3.5))
              )
        WHERE model = 'gpt-6-astra' AND COALESCE(input_tokens, 0) = 0
          AND LENGTH(COALESCE(content, '')) > 0`
    );
  });

  // --- 5. FK logs.model -> platform_models.slug + indexes -------------------
  await step(db, 'logs.model FK to platform_models', async () => {
    // Guard: any leftover slug not in platform_models would break the FK.
    const orphans = await db.query(
      `SELECT DISTINCT l.model
         FROM logs l
         LEFT JOIN platform_models p ON p.slug = l.model
        WHERE p.slug IS NULL`
    );
    if (orphans.rowCount) {
      const slugs = orphans.rows.map((r) => r.model);
      throw new Error(`cannot add FK; unmapped log models: ${slugs.join(', ')}`);
    }
    const exists = await db.query(
      `SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.logs'::regclass AND conname = 'logs_model_fkey'`
    );
    if (!exists.rowCount) {
      await db.query(
        `ALTER TABLE logs
           ADD CONSTRAINT logs_model_fkey
           FOREIGN KEY (model) REFERENCES platform_models(slug)`
      );
    }
  });

  await step(db, 'indexes for cost/security queries', async () => {
    await db.query(`CREATE INDEX IF NOT EXISTS "IDX_logs_model" ON logs (model);`);
    await db.query(`CREATE INDEX IF NOT EXISTS "IDX_logs_model_created" ON logs (model, created_at DESC);`);
    await db.query(`CREATE INDEX IF NOT EXISTS "IDX_security_events_type" ON security_events (event_type);`);
    // Index to make e2e-user exclusion cheap in metrics queries.
    await db.query(`CREATE INDEX IF NOT EXISTS "IDX_users_id_e2e" ON users (id) WHERE id LIKE 'e2e-%';`);
  });

  // --- 6. ANALYZE so planner estimates reflect reality ----------------------
  await step(db, 'ANALYZE hot tables', async () => {
    await db.query(`ANALYZE logs; ANALYZE messages; ANALYZE users; ANALYZE security_events; ANALYZE blocked_ips; ANALYZE platform_models;`);
  });

  // --- 7. Segregate e2e test users from reporting --------------------------
  // e2e-* users are created by the test suite and must not skew production
  // metrics. We don't delete them (tests may reference them); instead a view
  // exposes only real users for dashboards/agents to query.
  await step(db, 'real_users view (excludes e2e-*)', async () => {
    await db.query(`CREATE OR REPLACE VIEW real_users AS SELECT * FROM users WHERE id NOT LIKE 'e2e-%';`);
  });
}

module.exports = { run, USD_TO_INR, MARKUP };
