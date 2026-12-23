-- 007_enable_rls.sql
-- Enables Row Level Security (RLS) across all application tables to satisfy Supabase
-- security recommendations while guaranteeing zero interruption to backend services
-- and database agents (monitoring agent & autonomous coding agent).
--
-- Features:
--   * Enables RLS on all 21 public application tables (including agent_actions).
--   * Ensures NO FORCE ROW LEVEL SECURITY so table owners and superusers maintain normal operation.
--   * Grants full access policies to CURRENT_USER, postgres, and service_role.
--   * Grants read-only inspection access to agent_readonly role if provisioned.
--   * Grants insert policy on agent_actions for agent_proposer role if provisioned.
--   * Restricts anonymous/public PostgREST access so sensitive tables cannot leak.
--   * Allows public read on catalog tables (platform_models, global_knowledge).
--   * Configures user-scoped policies for authenticated users if Supabase Auth is present.
--   * Completely idempotent and safe to re-run.

DO $$
DECLARE
  target_table TEXT;
  tables_to_secure TEXT[] := ARRAY[
    'users',
    'session',
    'chats',
    'messages',
    'user_memories',
    'user_preferences',
    'logs',
    'api_keys',
    'speech_audio',
    'platform_models',
    'provider_keys',
    'admin_audit',
    'security_events',
    'blocked_ips',
    'payments',
    'user_projects',
    'user_files',
    'project_embeddings',
    'global_knowledge',
    'migrations',
    'agent_actions'
  ];
  has_service_role BOOLEAN;
  has_postgres_role BOOLEAN;
  has_anon_role BOOLEAN;
  has_auth_role BOOLEAN;
  has_auth_uid BOOLEAN;
  has_agent_ro_role BOOLEAN;
  has_agent_proposer_role BOOLEAN;
BEGIN
  -- Dynamically detect roles so the script is portable across Supabase, RDS, local Postgres, etc.
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') INTO has_service_role;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') INTO has_postgres_role;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') INTO has_anon_role;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') INTO has_auth_role;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agent_readonly') INTO has_agent_ro_role;
  SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'agent_proposer') INTO has_agent_proposer_role;
  SELECT EXISTS (
    SELECT 1 FROM pg_proc
    WHERE proname = 'uid' AND pronamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'auth')
  ) INTO has_auth_uid;

  -- 1. Secure each application table
  FOREACH target_table IN ARRAY tables_to_secure LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.tables 
      WHERE table_schema = 'public' AND table_name = target_table
    ) THEN
      -- Enable RLS
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', target_table);
      -- Ensure table owner / bypass roles bypass RLS normally
      EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY;', target_table);

      -- Drop and recreate service policies idempotently
      EXECUTE format('DROP POLICY IF EXISTS "service_owner_full_access" ON public.%I;', target_table);
      EXECUTE format('DROP POLICY IF EXISTS "postgres_full_access" ON public.%I;', target_table);
      EXECUTE format('DROP POLICY IF EXISTS "service_role_full_access" ON public.%I;', target_table);

      -- Uninterrupted full access for the active connected backend database user
      EXECUTE format('CREATE POLICY "service_owner_full_access" ON public.%I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);', target_table);

      -- Full access for postgres role if present
      IF has_postgres_role THEN
        EXECUTE format('CREATE POLICY "postgres_full_access" ON public.%I FOR ALL TO postgres USING (true) WITH CHECK (true);', target_table);
      END IF;

      -- Full access for Supabase service_role if present
      IF has_service_role THEN
        EXECUTE format('CREATE POLICY "service_role_full_access" ON public.%I FOR ALL TO service_role USING (true) WITH CHECK (true);', target_table);
      END IF;

      -- DB Monitoring Agent: grant read-only inspection access if agent_readonly role exists
      IF has_agent_ro_role THEN
        EXECUTE format('DROP POLICY IF EXISTS "agent_readonly_select" ON public.%I;', target_table);
        EXECUTE format('CREATE POLICY "agent_readonly_select" ON public.%I FOR SELECT TO agent_readonly USING (true);', target_table);
      END IF;
    END IF;
  END LOOP;

  -- 2. DB Monitoring Agent: grant proposal insert if agent_proposer role exists
  IF has_agent_proposer_role THEN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'agent_actions') THEN
      EXECUTE format('DROP POLICY IF EXISTS "agent_proposer_insert" ON public.agent_actions;');
      EXECUTE format('CREATE POLICY "agent_proposer_insert" ON public.agent_actions FOR INSERT TO agent_proposer WITH CHECK (status = ''pending'');');
    END IF;
  END IF;

  -- 3. Public read-only policies for anonymous / public access
  IF has_anon_role THEN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'platform_models') THEN
      DROP POLICY IF EXISTS "anon_read_platform_models" ON public.platform_models;
      CREATE POLICY "anon_read_platform_models" ON public.platform_models FOR SELECT TO anon USING (enabled = true);
    END IF;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'global_knowledge') THEN
      DROP POLICY IF EXISTS "anon_read_global_knowledge" ON public.global_knowledge;
      CREATE POLICY "anon_read_global_knowledge" ON public.global_knowledge FOR SELECT TO anon USING (true);
    END IF;
  END IF;

  -- 4. Scoped policies for authenticated users (defense-in-depth if Supabase Auth is used)
  IF has_auth_role AND has_auth_uid THEN
    -- Users table
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users') THEN
      DROP POLICY IF EXISTS "auth_users_self" ON public.users;
      CREATE POLICY "auth_users_self" ON public.users FOR ALL TO authenticated USING (auth.uid()::text = id) WITH CHECK (auth.uid()::text = id);
    END IF;

    -- Chats table
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'chats') THEN
      DROP POLICY IF EXISTS "auth_chats_user" ON public.chats;
      CREATE POLICY "auth_chats_user" ON public.chats FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
    END IF;

    -- Messages table
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'messages') THEN
      DROP POLICY IF EXISTS "auth_messages_user" ON public.messages;
      CREATE POLICY "auth_messages_user" ON public.messages FOR ALL TO authenticated 
        USING (EXISTS (SELECT 1 FROM public.chats c WHERE c.id = messages.chat_id AND c.user_id = auth.uid()::text))
        WITH CHECK (EXISTS (SELECT 1 FROM public.chats c WHERE c.id = messages.chat_id AND c.user_id = auth.uid()::text));
    END IF;

    -- User projects table
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_projects') THEN
      DROP POLICY IF EXISTS "auth_projects_user" ON public.user_projects;
      CREATE POLICY "auth_projects_user" ON public.user_projects FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
    END IF;

    -- User files table
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_files') THEN
      DROP POLICY IF EXISTS "auth_files_user" ON public.user_files;
      CREATE POLICY "auth_files_user" ON public.user_files FOR ALL TO authenticated 
        USING (EXISTS (SELECT 1 FROM public.user_projects p WHERE p.id = user_files.project_id AND p.user_id = auth.uid()::text))
        WITH CHECK (EXISTS (SELECT 1 FROM public.user_projects p WHERE p.id = user_files.project_id AND p.user_id = auth.uid()::text));
    END IF;

    -- User preferences
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_preferences') THEN
      DROP POLICY IF EXISTS "auth_prefs_user" ON public.user_preferences;
      CREATE POLICY "auth_prefs_user" ON public.user_preferences FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
    END IF;

    -- User memories
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_memories') THEN
      DROP POLICY IF EXISTS "auth_memories_user" ON public.user_memories;
      CREATE POLICY "auth_memories_user" ON public.user_memories FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
    END IF;

    -- API Keys
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'api_keys') THEN
      DROP POLICY IF EXISTS "auth_apikeys_user" ON public.api_keys;
      CREATE POLICY "auth_apikeys_user" ON public.api_keys FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
    END IF;

    -- Payments
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'payments') THEN
      DROP POLICY IF EXISTS "auth_payments_user" ON public.payments;
      CREATE POLICY "auth_payments_user" ON public.payments FOR SELECT TO authenticated USING (auth.uid()::text = user_id);
    END IF;

    -- Speech audio
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'speech_audio') THEN
      DROP POLICY IF EXISTS "auth_speech_user" ON public.speech_audio;
      CREATE POLICY "auth_speech_user" ON public.speech_audio FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
    END IF;
  END IF;

  RAISE NOTICE 'Row Level Security successfully configured for all tables with zero service interruption.';
END $$;
