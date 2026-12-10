-- ==============================================================================
-- Migration 016: Private "I May Have Seen This" Sighting Tips for Lost Reports
-- Privacy & Security:
--   - RLS enabled on item_sighting_tips
--   - Tips go privately to the report owner (readable by report owner, sender's own
--     receipt, and admins; NEVER publicly readable by other users or anon)
--   - Only report owner (or admin) can update tip status (helpful/dismissed/reported)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.item_sighting_tips (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
    reporter_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    message TEXT NOT NULL,
    approximate_place TEXT NOT NULL,
    photo_url TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'helpful', 'dismissed', 'reported')),
    is_reported BOOLEAN NOT NULL DEFAULT false,
    report_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sighting_tips_item_created
    ON public.item_sighting_tips (item_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sighting_tips_reporter_created
    ON public.item_sighting_tips (reporter_id, created_at DESC);

DROP TRIGGER IF EXISTS set_sighting_tips_updated_at ON public.item_sighting_tips;
CREATE TRIGGER set_sighting_tips_updated_at
    BEFORE UPDATE ON public.item_sighting_tips
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.item_sighting_tips ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.item_sighting_tips FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE public.item_sighting_tips TO authenticated;
GRANT ALL ON TABLE public.item_sighting_tips TO service_role;

DROP POLICY IF EXISTS "Tips visible to lost report owner, sender, and admins" ON public.item_sighting_tips;
CREATE POLICY "Tips visible to lost report owner, sender, and admins"
    ON public.item_sighting_tips FOR SELECT
    TO authenticated
    USING (
        auth.uid() = reporter_id
        OR EXISTS (
            SELECT 1 FROM public.items
            WHERE items.id = item_sighting_tips.item_id
              AND items.user_id = auth.uid()
        )
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "Authenticated users can submit private tip on other users lost report" ON public.item_sighting_tips;
CREATE POLICY "Authenticated users can submit private tip on other users lost report"
    ON public.item_sighting_tips FOR INSERT
    TO authenticated
    WITH CHECK (
        auth.uid() = reporter_id
        AND EXISTS (
            SELECT 1 FROM public.items
            WHERE items.id = item_sighting_tips.item_id
              AND items.type = 'lost'
              AND items.user_id <> auth.uid()
        )
    );

DROP POLICY IF EXISTS "Lost report owner and admins can update tip status" ON public.item_sighting_tips;
CREATE POLICY "Lost report owner and admins can update tip status"
    ON public.item_sighting_tips FOR UPDATE
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.items
            WHERE items.id = item_sighting_tips.item_id
              AND items.user_id = auth.uid()
        )
        OR public.is_admin()
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.items
            WHERE items.id = item_sighting_tips.item_id
              AND items.user_id = auth.uid()
        )
        OR public.is_admin()
    );
