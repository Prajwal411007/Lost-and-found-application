-- ==============================================================================
-- Migration 015: "What to do next" Category-Specific Lost Report Checklist
-- Privacy & Security:
--   - RLS enabled on item_checklist_progress
--   - Readable and writable ONLY by the lost report owner (or platform admins)
--   - Anonymous access strictly revoked
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.item_checklist_progress (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    category_group TEXT NOT NULL DEFAULT 'default',
    checked_steps TEXT[] NOT NULL DEFAULT '{}'::text[],
    official_links JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (item_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_item_checklist_item_user
    ON public.item_checklist_progress (item_id, user_id);

DROP TRIGGER IF EXISTS set_item_checklist_updated_at ON public.item_checklist_progress;
CREATE TRIGGER set_item_checklist_updated_at
    BEFORE UPDATE ON public.item_checklist_progress
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

ALTER TABLE public.item_checklist_progress ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.item_checklist_progress FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_checklist_progress TO authenticated;
GRANT ALL ON TABLE public.item_checklist_progress TO service_role;

DROP POLICY IF EXISTS "Owners and admins can view own lost checklists" ON public.item_checklist_progress;
CREATE POLICY "Owners and admins can view own lost checklists"
    ON public.item_checklist_progress FOR SELECT
    TO authenticated
    USING (
        (
            auth.uid() = user_id
            AND EXISTS (
                SELECT 1 FROM public.items
                WHERE items.id = item_checklist_progress.item_id
                  AND items.user_id = auth.uid()
            )
        )
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "Owners can insert own lost checklists" ON public.item_checklist_progress;
CREATE POLICY "Owners can insert own lost checklists"
    ON public.item_checklist_progress FOR INSERT
    TO authenticated
    WITH CHECK (
        auth.uid() = user_id
        AND EXISTS (
            SELECT 1 FROM public.items
            WHERE items.id = item_checklist_progress.item_id
              AND items.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Owners can update own lost checklists" ON public.item_checklist_progress;
CREATE POLICY "Owners can update own lost checklists"
    ON public.item_checklist_progress FOR UPDATE
    TO authenticated
    USING (
        auth.uid() = user_id
        AND EXISTS (
            SELECT 1 FROM public.items
            WHERE items.id = item_checklist_progress.item_id
              AND items.user_id = auth.uid()
        )
    )
    WITH CHECK (
        auth.uid() = user_id
        AND EXISTS (
            SELECT 1 FROM public.items
            WHERE items.id = item_checklist_progress.item_id
              AND items.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Owners and admins can delete own lost checklists" ON public.item_checklist_progress;
CREATE POLICY "Owners and admins can delete own lost checklists"
    ON public.item_checklist_progress FOR DELETE
    TO authenticated
    USING (
        (auth.uid() = user_id)
        OR public.is_admin()
    );
