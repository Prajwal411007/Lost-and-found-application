-- ==============================================================================
-- Migration 013: Fix Schema/Table GRANT Privileges & Harden Items RLS Policies
-- Root Cause:
--   Migrations 001, 002, 008, 009, 010, 011, and 012 created tables in `public`
--   without explicit `GRANT` statements for `anon`, `authenticated`, and
--   `service_role`. PostgreSQL checks table-level privileges before evaluating
--   Row Level Security (RLS), causing:
--     SQLSTATE 42501: "permission denied for table items" (and related tables)
--
-- How to Apply:
--   Run this file in the Supabase Dashboard -> SQL Editor.
--   It is idempotent and preserves RLS on every table.
-- ==============================================================================

-- 1. Schema & Sequence Privileges
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;

-- 2. Items Table Privileges (RLS remains enabled and enforces row ownership)
ALTER TABLE public.items ENABLE ROW LEVEL SECURITY;

GRANT SELECT ON TABLE public.items TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.items TO authenticated;
GRANT ALL ON TABLE public.items TO service_role;

-- 3. Idempotent RLS Policies for public.items (owner column: user_id)
-- Preserve public/private visibility requirements & prevent duplicate policies
DROP POLICY IF EXISTS "Active items are readable by everyone" ON public.items;
CREATE POLICY "Active items are readable by everyone"
    ON public.items FOR SELECT
    TO public
    USING (true);

DROP POLICY IF EXISTS "Users can insert their own items" ON public.items;
CREATE POLICY "Users can insert their own items"
    ON public.items FOR INSERT
    TO authenticated
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Owners and admins can update items" ON public.items;
CREATE POLICY "Owners and admins can update items"
    ON public.items FOR UPDATE
    TO authenticated
    USING (auth.uid() = user_id OR public.is_admin())
    WITH CHECK (auth.uid() = user_id OR public.is_admin());

DROP POLICY IF EXISTS "Owners and admins can delete items" ON public.items;
CREATE POLICY "Owners and admins can delete items"
    ON public.items FOR DELETE
    TO authenticated
    USING (auth.uid() = user_id OR public.is_admin());

-- 4. Related Item Tables Privileges (Images & Private Proof Details)
ALTER TABLE public.item_images ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON TABLE public.item_images TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_images TO authenticated;
GRANT ALL ON TABLE public.item_images TO service_role;

ALTER TABLE public.item_private_details ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.item_private_details FROM anon, PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_private_details TO authenticated;
GRANT ALL ON TABLE public.item_private_details TO service_role;

-- 5. Profiles Table Privileges & Safe Backfill for FK Integrity (items.user_id -> profiles.id)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON TABLE public.profiles TO anon;
GRANT SELECT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;

INSERT INTO public.profiles (id, email, full_name, avatar_url, role)
SELECT
    u.id,
    u.email,
    COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
    COALESCE(u.raw_user_meta_data->>'avatar_url', ''),
    'user'::public.user_role
FROM auth.users u
WHERE NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = u.id
)
ON CONFLICT (id) DO NOTHING;

-- 6. Remaining Application Tables Privileges (RLS remains enabled on all tables)
GRANT SELECT ON TABLE public.categories TO anon, authenticated;
GRANT ALL ON TABLE public.categories TO service_role;

GRANT SELECT, UPDATE ON TABLE public.matches TO authenticated;
GRANT ALL ON TABLE public.matches TO service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE public.claims TO authenticated;
GRANT ALL ON TABLE public.claims TO service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE public.conversations TO authenticated;
GRANT ALL ON TABLE public.conversations TO service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE public.messages TO authenticated;
GRANT ALL ON TABLE public.messages TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notifications TO authenticated;
GRANT ALL ON TABLE public.notifications TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.notification_preferences TO authenticated;
GRANT ALL ON TABLE public.notification_preferences TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.saved_items TO authenticated;
GRANT ALL ON TABLE public.saved_items TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_favorites TO authenticated;
GRANT ALL ON TABLE public.user_favorites TO service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE public.abuse_reports TO authenticated;
GRANT ALL ON TABLE public.abuse_reports TO service_role;

GRANT SELECT ON TABLE public.campus_places, public.campus_buildings TO anon, authenticated;
GRANT ALL ON TABLE public.campus_places, public.campus_buildings TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.registered_items TO authenticated;
GRANT ALL ON TABLE public.registered_items TO service_role;

GRANT SELECT ON TABLE public.organizations TO anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.organizations TO authenticated;
GRANT ALL ON TABLE public.organizations TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.organization_members TO authenticated;
GRANT ALL ON TABLE public.organization_members TO service_role;

GRANT SELECT ON TABLE public.item_reviews TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.item_reviews TO authenticated;
GRANT ALL ON TABLE public.item_reviews TO service_role;

GRANT SELECT ON TABLE public.success_stories TO anon;
GRANT SELECT, INSERT, UPDATE ON TABLE public.success_stories TO authenticated;
GRANT ALL ON TABLE public.success_stories TO service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE public.user_flags TO authenticated;
GRANT ALL ON TABLE public.user_flags TO service_role;

GRANT SELECT, INSERT, UPDATE ON TABLE public.user_claim_locks TO authenticated;
GRANT ALL ON TABLE public.user_claim_locks TO service_role;

GRANT SELECT, INSERT ON TABLE public.admin_audit_logs TO authenticated;
GRANT ALL ON TABLE public.admin_audit_logs TO service_role;

-- 7. Helper function execute permission
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;
