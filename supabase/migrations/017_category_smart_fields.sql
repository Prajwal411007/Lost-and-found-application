-- ==============================================================================
-- Migration 017: Category-Specific Smart Fields (JSONB) & GIN Index
-- Privacy & Security:
--   - Adds public `smart_fields` JSONB column on public.items for non-sensitive
--     category attributes (brand, color, model, size, keychain type, key count,
--     species, breed, collar, case description, etc.)
--   - Private identifiers (serial numbers, IMEI, lock-screen secrets, bag contents,
--     microchip IDs) must be stored in RLS-restricted `item_private_details`.
-- ==============================================================================

ALTER TABLE public.items
    ADD COLUMN IF NOT EXISTS smart_fields JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_items_smart_fields
    ON public.items USING gin (smart_fields);
