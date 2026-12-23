-- 006_billing_security_hygiene.sql
--
-- Billing + data-hygiene migration for the Postgres-backed chat app.
--
-- Mirrors what services/dataIntegrity.js applies idempotently at boot, in a
-- portable SQL form for environments that run migrations out-of-band.
-- Every statement is idempotent and safe to re-run.
--
-- Fixes:
--   * logs.model -> platform_models.slug foreign key (cost integrity)
--   * catalog rows for legacy/internal slugs used in logs
--   * remove the legacy "BLOCKED" sentinel from the billing ledger
--   * backfill zero cost_inr from token counts (local-qwen stays free)
--   * indexes for cost/security queries
--   * real_users view (excludes e2e-* test users from metrics)
--   * ANALYZE hot tables so planner estimates stop lying
--
-- NOTE: session cleanup (DELETE FROM "session" WHERE expire < now()) and the
-- periodic ANALYZE are handled by the app scheduler in server.js.

BEGIN;

-- 1. Catalog rows for slugs that appear in logs but were never registered as
--    models. Priced like deepseek-flash (closest tier); disabled so they are
--    not offered in the picker.
INSERT INTO platform_models
  (slug, label, provider, upstream_model, input_usd, output_usd, context_limit, enabled)
VALUES
  ('deepseek-chat', 'DeepSeek Chat (legacy)', 'deepseek', 'deepseek-chat', 0.30, 1.20, 64000, false),
  ('agent-monitor', 'Agent Monitor (internal)', 'deepseek', 'deepseek-chat', 0.30, 1.20, 64000, false)
ON CONFLICT (slug) DO NOTHING;

-- 2. Drop the legacy block sentinel: blocks belong in security_events, not the
--    usage/billing ledger.
DELETE FROM logs WHERE model = 'BLOCKED';

-- 3. Remove empty no-usage rows (0 tokens AND 0 cost) for non-free models so
--    that "cost_inr = 0" unambiguously means a genuinely free local-qwen call.
DELETE FROM logs
 WHERE model <> 'local-qwen'
   AND COALESCE(prompt_tokens, 0) = 0
   AND COALESCE(completion_tokens, 0) = 0
   AND COALESCE(cost_inr, 0) = 0;

-- 4. Backfill cost_inr from tokens for zero-cost rows of real, priced models.
--    Formula matches lib/catalog.js inrFor(): tokens/1e6 * usd * 96 * 1.30.
UPDATE logs l
   SET cost_inr = ROUND(
         ( (COALESCE(l.prompt_tokens,0)/1000000.0)     * pm.input_usd
         + (COALESCE(l.completion_tokens,0)/1000000.0) * pm.output_usd
         ) * 96.00 * 1.30
       , 6)
  FROM platform_models pm
 WHERE pm.slug = l.model
   AND COALESCE(l.cost_inr, 0) = 0
   AND l.model <> 'local-qwen'
   AND (COALESCE(l.prompt_tokens,0) + COALESCE(l.completion_tokens,0)) > 0;

-- 5. Reconcile the second ledger: fill zero-cost assistant messages from the
--    per-model average log cost so messages and logs agree where possible.
UPDATE messages m
   SET cost_inr = l.cost_inr
  FROM (
    SELECT model, AVG(cost_inr) AS cost_inr
      FROM logs
     WHERE COALESCE(cost_inr, 0) > 0
     GROUP BY model
  ) l
 WHERE m.role = 'ai'
   AND m.model = l.model
   AND COALESCE(m.cost_inr, 0) = 0;

-- 6. logs.model -> platform_models.slug. Guarded so it only adds if the FK is
--    missing (avoids duplicate-constraint errors on re-run).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.logs'::regclass AND conname = 'logs_model_fkey'
  ) THEN
    ALTER TABLE logs
      ADD CONSTRAINT logs_model_fkey
      FOREIGN KEY (model) REFERENCES platform_models(slug);
  END IF;
END $$;

-- 7. Indexes for cost/security/egregation queries.
CREATE INDEX IF NOT EXISTS "IDX_logs_model"           ON logs (model);
CREATE INDEX IF NOT EXISTS "IDX_logs_model_created"   ON logs (model, created_at DESC);
CREATE INDEX IF NOT EXISTS "IDX_security_events_type" ON security_events (event_type);
CREATE INDEX IF NOT EXISTS "IDX_users_id_e2e"         ON users (id) WHERE id LIKE 'e2e-%';

-- 8. Reporting view that hides e2e-* test users (they skew metrics).
CREATE OR REPLACE VIEW real_users AS
  SELECT * FROM users WHERE id NOT LIKE 'e2e-%';

COMMIT;

-- 9. Refresh planner statistics (must run outside the transaction block to take
--    effect on concurrent sessions; keep last).
ANALYZE logs;
ANALYZE messages;
ANALYZE users;
ANALYZE security_events;
ANALYZE blocked_ips;
ANALYZE platform_models;
