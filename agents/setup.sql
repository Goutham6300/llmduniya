-- Run once in the Supabase SQL editor as an admin.
-- Adapted to LLMDuniya's REAL schema (public.*): security_events, logs, users,
-- messages, blocked_ips. The original generic views (app_logs / users.status /
-- messages.flagged) do not exist here, so we build views over what does.
--
-- The agent sees ONLY anonymised views — no emails, no message bodies, no secrets.

-- 1) Safe views ------------------------------------------------------------
-- Security / SIEM events (the app's real "app logs" for monitoring).
create or replace view agent_security_events_v as
  select id, created_at, coalesce(event_type,'unknown') as source,
         case
           when severity in ('high','critical') then 'error'
           when severity = 'medium'             then 'warn'
           else 'info'
         end as level,
         severity,
         ip,
         user_id,
         path,
         left(coalesce(detail,''), 400) as message
  from security_events;

-- Usage logs as request activity (model call volumes / cost).
create or replace view agent_usage_logs_v as
  select id, created_at, user_id, model,
         coalesce(prompt_tokens,0)     as input_tokens,
         coalesce(completion_tokens,0) as output_tokens,
         coalesce(cost_inr,0)          as cost_inr
  from logs;

-- Users: no status/failed-login columns exist; expose only real columns.
-- No emails or names exposed.
create or replace view agent_users_v as
  select id, created_at, wallet_balance, credits, account_type, plan
  from users;

-- Messages: no `flagged` column; expose length + role only, never content.
create or replace view agent_messages_v as
  select id, chat_id, role, created_at,
         char_length(coalesce(content,'')) as length
  from messages;

-- Blocked IPs (already aggregate/security-oriented).
create or replace view agent_blocked_ips_v as
  select ip, reason, event_type, severity, hit_count, blocked_by,
         blocked_until, created_at
  from blocked_ips;

-- Supabase gotcha: views owned by the admin bypass RLS and are exposed to API
-- roles by default. Lock them down.
revoke all on agent_security_events_v, agent_usage_logs_v, agent_users_v,
              agent_messages_v, agent_blocked_ips_v from anon, authenticated;

-- 2) Read-only role for monitoring -----------------------------------------
-- Change the password; store it in a secret manager (Render env var, etc.).
create role agent_readonly login password 'CHANGE_ME';
alter role agent_readonly set statement_timeout = '5s';
alter role agent_readonly set idle_in_transaction_session_timeout = '10s';
alter role agent_readonly set default_transaction_read_only = on;
alter role agent_readonly connection limit 3;

grant usage on schema public to agent_readonly;
grant select on agent_security_events_v, agent_usage_logs_v, agent_users_v,
                agent_messages_v, agent_blocked_ips_v to agent_readonly;
-- Health views. On Supabase, pg_monitor may need adjusting; grant what you can.
grant pg_monitor to agent_readonly;
-- 3) Proposals: the agent can only INSERT a pending request -----------------
create table if not exists agent_actions (
  id          uuid primary key default gen_random_uuid(),
  run_id      text,
  action      text not null,
  params      jsonb not null,
  reason      text,
  status      text not null default 'pending',  -- pending | approved | rejected | done | failed
  created_at  timestamptz default now(),
  decided_by  text,
  decided_at  timestamptz
);
alter table agent_actions enable row level security;
revoke all on agent_actions from anon, authenticated;

create role agent_proposer login password 'CHANGE_ME_TOO';
alter role agent_proposer set statement_timeout = '5s';
alter role agent_proposer connection limit 1;
grant usage on schema public to agent_proposer;
grant insert on agent_actions to agent_proposer;
create policy proposer_insert on agent_actions
  for insert to agent_proposer with check (status = 'pending');

