'use strict';
// Row Level Security (RLS) enforcement service.
//
// Ensures all application tables have RLS enabled (protecting Supabase public
// schema from unauthorized PostgREST access), while guaranteeing uninterrupted
// access for our backend connection (CURRENT_USER, postgres, service_role)
// and the DB monitoring agent (agent_readonly, agent_proposer).

const TABLES_TO_SECURE = [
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

async function enableRowLevelSecurity(db) {
  try {
    await db.query(`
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

        FOREACH target_table IN ARRAY tables_to_secure LOOP
          IF EXISTS (
            SELECT 1 FROM information_schema.tables 
            WHERE table_schema = 'public' AND table_name = target_table
          ) THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', target_table);
            EXECUTE format('ALTER TABLE public.%I NO FORCE ROW LEVEL SECURITY;', target_table);

            EXECUTE format('DROP POLICY IF EXISTS "service_owner_full_access" ON public.%I;', target_table);
            EXECUTE format('DROP POLICY IF EXISTS "postgres_full_access" ON public.%I;', target_table);
            EXECUTE format('DROP POLICY IF EXISTS "service_role_full_access" ON public.%I;', target_table);

            EXECUTE format('CREATE POLICY "service_owner_full_access" ON public.%I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);', target_table);

            IF has_postgres_role THEN
              EXECUTE format('CREATE POLICY "postgres_full_access" ON public.%I FOR ALL TO postgres USING (true) WITH CHECK (true);', target_table);
            END IF;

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

        -- DB Monitoring Agent: grant proposal insert if agent_proposer role exists
        IF has_agent_proposer_role THEN
          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'agent_actions') THEN
            EXECUTE format('DROP POLICY IF EXISTS "agent_proposer_insert" ON public.agent_actions;');
            EXECUTE format('CREATE POLICY "agent_proposer_insert" ON public.agent_actions FOR INSERT TO agent_proposer WITH CHECK (status = ''pending'');');
          END IF;
        END IF;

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

        IF has_auth_role AND has_auth_uid THEN
          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'users') THEN
            DROP POLICY IF EXISTS "auth_users_self" ON public.users;
            CREATE POLICY "auth_users_self" ON public.users FOR ALL TO authenticated USING (auth.uid()::text = id) WITH CHECK (auth.uid()::text = id);
          END IF;

          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'chats') THEN
            DROP POLICY IF EXISTS "auth_chats_user" ON public.chats;
            CREATE POLICY "auth_chats_user" ON public.chats FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
          END IF;

          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'messages') THEN
            DROP POLICY IF EXISTS "auth_messages_user" ON public.messages;
            CREATE POLICY "auth_messages_user" ON public.messages FOR ALL TO authenticated 
              USING (EXISTS (SELECT 1 FROM public.chats c WHERE c.id = messages.chat_id AND c.user_id = auth.uid()::text))
              WITH CHECK (EXISTS (SELECT 1 FROM public.chats c WHERE c.id = messages.chat_id AND c.user_id = auth.uid()::text));
          END IF;

          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_projects') THEN
            DROP POLICY IF EXISTS "auth_projects_user" ON public.user_projects;
            CREATE POLICY "auth_projects_user" ON public.user_projects FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
          END IF;

          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_files') THEN
            DROP POLICY IF EXISTS "auth_files_user" ON public.user_files;
            CREATE POLICY "auth_files_user" ON public.user_files FOR ALL TO authenticated 
              USING (EXISTS (SELECT 1 FROM public.user_projects p WHERE p.id = user_files.project_id AND p.user_id = auth.uid()::text))
              WITH CHECK (EXISTS (SELECT 1 FROM public.user_projects p WHERE p.id = user_files.project_id AND p.user_id = auth.uid()::text));
          END IF;

          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_preferences') THEN
            DROP POLICY IF EXISTS "auth_prefs_user" ON public.user_preferences;
            CREATE POLICY "auth_prefs_user" ON public.user_preferences FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
          END IF;

          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'user_memories') THEN
            DROP POLICY IF EXISTS "auth_memories_user" ON public.user_memories;
            CREATE POLICY "auth_memories_user" ON public.user_memories FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
          END IF;

          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'api_keys') THEN
            DROP POLICY IF EXISTS "auth_apikeys_user" ON public.api_keys;
            CREATE POLICY "auth_apikeys_user" ON public.api_keys FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
          END IF;

          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'payments') THEN
            DROP POLICY IF EXISTS "auth_payments_user" ON public.payments;
            CREATE POLICY "auth_payments_user" ON public.payments FOR SELECT TO authenticated USING (auth.uid()::text = user_id);
          END IF;

          IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'speech_audio') THEN
            DROP POLICY IF EXISTS "auth_speech_user" ON public.speech_audio;
            CREATE POLICY "auth_speech_user" ON public.speech_audio FOR ALL TO authenticated USING (auth.uid()::text = user_id) WITH CHECK (auth.uid()::text = user_id);
          END IF;
        END IF;
      END $$;
    `);
    console.log('🔒 Row Level Security (RLS) enabled on all tables with zero service interruption.');
  } catch (err) {
    console.warn('⚠️ Could not configure Row Level Security (non-fatal):', err.message);
  }
}

module.exports = {
  enableRowLevelSecurity,
  TABLES_TO_SECURE
};
