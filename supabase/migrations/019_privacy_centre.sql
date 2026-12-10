-- ==============================================================================
-- Migration 019: Privacy Centre (Sessions, Visibility, Safe Account Deletion)
-- Privacy & Security:
--   - Adds user_sessions table with strict owner-only RLS
--   - Adds profile_visibility on public.profiles
--   - Relaxes restrictive moderation foreign keys with ON DELETE SET NULL so
--     account deletion cascades personal records while safely anonymising records
--     needed for platform safety/moderation.
-- ==============================================================================

-- 1. Visibility preference column on profiles
ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS profile_visibility TEXT NOT NULL DEFAULT 'community'
    CHECK (profile_visibility IN ('community', 'private'));

-- 2. Track active user sessions for multi-device review & revocation
CREATE TABLE IF NOT EXISTS public.user_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    session_key TEXT NOT NULL,
    device_label TEXT NOT NULL DEFAULT 'Web Browser',
    user_agent TEXT,
    last_active_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, session_key)
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user_active
    ON public.user_sessions (user_id, last_active_at DESC)
    WHERE revoked_at IS NULL;

ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.user_sessions FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_sessions TO authenticated;
GRANT ALL ON TABLE public.user_sessions TO service_role;

DROP POLICY IF EXISTS "Users can view their own sessions" ON public.user_sessions;
CREATE POLICY "Users can view their own sessions"
    ON public.user_sessions FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can manage their own sessions" ON public.user_sessions;
CREATE POLICY "Users can manage their own sessions"
    ON public.user_sessions FOR UPDATE
    TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete their own sessions" ON public.user_sessions;
CREATE POLICY "Users can delete their own sessions"
    ON public.user_sessions FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id);

-- 3. Safe Anonymisation Foreign Key Adjustments (preserving moderation history without PII)
DO $$ BEGIN
    ALTER TABLE public.messages ALTER COLUMN sender_id DROP NOT NULL;
    ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_sender_id_fkey;
    ALTER TABLE public.messages ADD CONSTRAINT messages_sender_id_fkey
        FOREIGN KEY (sender_id) REFERENCES public.profiles(id) ON DELETE SET NULL;
EXCEPTION WHEN OTHERS THEN null;
END $$;

DO $$ BEGIN
    ALTER TABLE public.claims ALTER COLUMN claimant_id DROP NOT NULL;
    ALTER TABLE public.claims DROP CONSTRAINT IF EXISTS claims_claimant_id_fkey;
    ALTER TABLE public.claims ADD CONSTRAINT claims_claimant_id_fkey
        FOREIGN KEY (claimant_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

    ALTER TABLE public.claims DROP CONSTRAINT IF EXISTS claims_disputed_by_fkey;
    ALTER TABLE public.claims ADD CONSTRAINT claims_disputed_by_fkey
        FOREIGN KEY (disputed_by) REFERENCES public.profiles(id) ON DELETE SET NULL;

    ALTER TABLE public.claims DROP CONSTRAINT IF EXISTS claims_suspicious_reported_by_fkey;
    ALTER TABLE public.claims ADD CONSTRAINT claims_suspicious_reported_by_fkey
        FOREIGN KEY (suspicious_reported_by) REFERENCES public.profiles(id) ON DELETE SET NULL;
EXCEPTION WHEN OTHERS THEN null;
END $$;

DO $$ BEGIN
    ALTER TABLE public.admin_audit_logs DROP CONSTRAINT IF EXISTS admin_audit_logs_target_user_id_fkey;
    ALTER TABLE public.admin_audit_logs ADD CONSTRAINT admin_audit_logs_target_user_id_fkey
        FOREIGN KEY (target_user_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

    ALTER TABLE public.admin_audit_logs DROP CONSTRAINT IF EXISTS admin_audit_logs_target_item_id_fkey;
    ALTER TABLE public.admin_audit_logs ADD CONSTRAINT admin_audit_logs_target_item_id_fkey
        FOREIGN KEY (target_item_id) REFERENCES public.items(id) ON DELETE SET NULL;

    ALTER TABLE public.admin_audit_logs DROP CONSTRAINT IF EXISTS admin_audit_logs_target_claim_id_fkey;
    ALTER TABLE public.admin_audit_logs ADD CONSTRAINT admin_audit_logs_target_claim_id_fkey
        FOREIGN KEY (target_claim_id) REFERENCES public.claims(id) ON DELETE SET NULL;
EXCEPTION WHEN OTHERS THEN null;
END $$;

DO $$ BEGIN
    ALTER TABLE public.user_claim_locks DROP CONSTRAINT IF EXISTS user_claim_locks_locked_by_fkey;
    ALTER TABLE public.user_claim_locks ADD CONSTRAINT user_claim_locks_locked_by_fkey
        FOREIGN KEY (locked_by) REFERENCES public.profiles(id) ON DELETE SET NULL;
EXCEPTION WHEN OTHERS THEN null;
END $$;
