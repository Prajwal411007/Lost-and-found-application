-- ==============================================================================
-- Migration 018: Authenticated Server-Side Report Draft Autosave & 30-Day Retention
-- Privacy & Security:
--   - Drafts stored strictly in user's own database rows (never localStorage)
--   - RLS enabled: ONLY auth.uid() = user_id can read, insert, update, delete
--   - Scheduled cleanup removes drafts untouched for more than 30 days
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.report_drafts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    report_type item_type NOT NULL DEFAULT 'lost',
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, report_type)
);

CREATE INDEX IF NOT EXISTS idx_report_drafts_user_updated
    ON public.report_drafts (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_report_drafts_updated_at
    ON public.report_drafts (updated_at);

DROP TRIGGER IF EXISTS set_report_drafts_updated_at ON public.report_drafts;
CREATE TRIGGER set_report_drafts_updated_at
    BEFORE UPDATE ON public.report_drafts
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.report_drafts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.report_drafts FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.report_drafts TO authenticated;
GRANT ALL ON TABLE public.report_drafts TO service_role;

DROP POLICY IF EXISTS "Users can view their own report drafts" ON public.report_drafts;
CREATE POLICY "Users can view their own report drafts"
    ON public.report_drafts FOR SELECT
    TO authenticated
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their own report drafts" ON public.report_drafts;
CREATE POLICY "Users can insert their own report drafts"
    ON public.report_drafts FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update their own report drafts" ON public.report_drafts;
CREATE POLICY "Users can update their own report drafts"
    ON public.report_drafts FOR UPDATE
    TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete their own report drafts" ON public.report_drafts;
CREATE POLICY "Users can delete their own report drafts"
    ON public.report_drafts FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id);

-- Retention job: delete drafts older than 30 days
CREATE OR REPLACE FUNCTION public.cleanup_expired_report_drafts()
RETURNS INTEGER AS $$
DECLARE
    deleted_count INTEGER;
BEGIN
    DELETE FROM public.report_drafts
    WHERE updated_at < (now() - INTERVAL '30 days');
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Schedule daily cleanup when pg_cron is enabled in Supabase
DO $$ BEGIN
    PERFORM cron.schedule(
        'cleanup-report-drafts-30d',
        '0 3 * * *',
        'SELECT public.cleanup_expired_report_drafts();'
    );
EXCEPTION WHEN OTHERS THEN
    RAISE NOTICE 'pg_cron not enabled; invoke public.cleanup_expired_report_drafts() or rely on API retention sweep.';
END $$;
