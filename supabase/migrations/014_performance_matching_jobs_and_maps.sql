-- ==============================================================================
-- Migration 014: Matching Performance Indexes, Precomputed Columns, Match Jobs &
--                Claim/Handover Reminder Tracking
--
-- Preserves all existing migrations, tables, and RLS security policies.
-- Run this file in the Supabase Dashboard -> SQL Editor.
-- ==============================================================================

-- 1. Ensure required extensions (pg_trgm already enabled in 001; PostGIS optional)
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

DO $$ BEGIN
    CREATE EXTENSION IF NOT EXISTS postgis;
EXCEPTION
    WHEN OTHERS THEN
        RAISE NOTICE 'PostGIS extension not available or requires elevated permissions; continuing with B-tree geo bounding-box indexes.';
END $$;

-- 2. Add precomputed matching & visibility columns to public.items
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS normalized_tokens TEXT[] DEFAULT '{}'::text[];
ALTER TABLE public.items ADD COLUMN IF NOT EXISTS search_vector TSVECTOR;

-- 3. Add claim/handover reminder tracking columns to public.claims (Part B2)
ALTER TABLE public.claims ADD COLUMN IF NOT EXISTS reminder_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE public.claims ADD COLUMN IF NOT EXISTS last_reminder_at TIMESTAMPTZ;

-- 4. Maintain search_vector automatically on INSERT / UPDATE
CREATE OR REPLACE FUNCTION public.items_update_search_vector()
RETURNS TRIGGER AS $$
BEGIN
    NEW.search_vector :=
        setweight(to_tsvector('english', COALESCE(NEW.title, '')), 'A') ||
        setweight(to_tsvector('english', COALESCE(NEW.description, '')), 'B') ||
        setweight(to_tsvector('english', COALESCE(NEW.location_city, '') || ' ' || COALESCE(NEW.location_landmark, '')), 'C');
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_items_search_vector ON public.items;
CREATE TRIGGER trg_items_search_vector
    BEFORE INSERT OR UPDATE OF title, description, location_city, location_landmark
    ON public.items
    FOR EACH ROW
    EXECUTE FUNCTION public.items_update_search_vector();

-- Backfill search_vector for existing rows where NULL
UPDATE public.items
SET search_vector =
    setweight(to_tsvector('english', COALESCE(title, '')), 'A') ||
    setweight(to_tsvector('english', COALESCE(description, '')), 'B') ||
    setweight(to_tsvector('english', COALESCE(location_city, '') || ' ' || COALESCE(location_landmark, '')), 'C')
WHERE search_vector IS NULL;

-- 5. Performance Indexes on public.items
-- Composite pre-filtering index: (type, status, category_id, date_occurred DESC)
CREATE INDEX IF NOT EXISTS idx_items_match_prefilter
    ON public.items (type, status, category_id, date_occurred DESC)
    WHERE is_hidden = false;

-- Geo bounding-box index for matching & map viewport queries
CREATE INDEX IF NOT EXISTS idx_items_geo_bbox
    ON public.items (status, latitude, longitude)
    WHERE latitude IS NOT NULL AND longitude IS NOT NULL AND is_hidden = false;

-- Fast Browse recent & filtered listing index
CREATE INDEX IF NOT EXISTS idx_items_browse_recent
    ON public.items (status, type, created_at DESC)
    WHERE is_hidden = false;

-- Full-text search GIN index & precomputed tokens GIN index
CREATE INDEX IF NOT EXISTS idx_items_search_vector
    ON public.items USING gin (search_vector);

CREATE INDEX IF NOT EXISTS idx_items_normalized_tokens
    ON public.items USING gin (normalized_tokens);

-- City lower index for fast city fallback filters
CREATE INDEX IF NOT EXISTS idx_items_city_lower
    ON public.items (lower(location_city))
    WHERE location_city IS NOT NULL AND is_hidden = false;

-- 6. Postgres-backed Idempotent Match Job Queue Table (Part A3)
CREATE TABLE IF NOT EXISTS public.match_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    item_id UUID NOT NULL REFERENCES public.items(id) ON DELETE CASCADE,
    reason TEXT NOT NULL DEFAULT 'item_created',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 4,
    run_after TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Prevent duplicate active jobs for the same item
CREATE UNIQUE INDEX IF NOT EXISTS idx_match_jobs_active_item
    ON public.match_jobs (item_id)
    WHERE status IN ('pending', 'processing');

CREATE INDEX IF NOT EXISTS idx_match_jobs_poll
    ON public.match_jobs (status, run_after)
    WHERE status = 'pending';

-- Strictly lock match_jobs to backend service_role only (RLS enabled)
ALTER TABLE public.match_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.match_jobs FROM anon, authenticated, PUBLIC;
GRANT ALL ON TABLE public.match_jobs TO service_role;

DROP TRIGGER IF EXISTS set_match_jobs_updated_at ON public.match_jobs;
CREATE TRIGGER set_match_jobs_updated_at
    BEFORE UPDATE ON public.match_jobs
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- Auto-enqueue match job ONLY when relevant matching fields change (incremental matching)
CREATE OR REPLACE FUNCTION public.enqueue_match_job_on_item_change()
RETURNS TRIGGER AS $$
DECLARE
    v_reason TEXT;
BEGIN
    IF NEW.status <> 'open' OR NEW.is_hidden = true THEN
        RETURN NEW;
    END IF;

    IF TG_OP = 'INSERT' THEN
        v_reason := 'item_created';
    ELSE
        -- Only re-run matching when relevant fields actually changed
        IF NEW.title IS NOT DISTINCT FROM OLD.title
           AND NEW.description IS NOT DISTINCT FROM OLD.description
           AND NEW.category_id IS NOT DISTINCT FROM OLD.category_id
           AND NEW.latitude IS NOT DISTINCT FROM OLD.latitude
           AND NEW.longitude IS NOT DISTINCT FROM OLD.longitude
           AND NEW.date_occurred IS NOT DISTINCT FROM OLD.date_occurred
           AND NEW.primary_image_url IS NOT DISTINCT FROM OLD.primary_image_url
           AND NEW.status IS NOT DISTINCT FROM OLD.status THEN
            RETURN NEW;
        END IF;
        v_reason := 'item_updated';
    END IF;

    INSERT INTO public.match_jobs (item_id, reason, status, run_after)
    VALUES (NEW.id, v_reason, 'pending', now())
    ON CONFLICT (item_id) WHERE status IN ('pending', 'processing')
    DO UPDATE SET
        reason = EXCLUDED.reason,
        run_after = now(),
        updated_at = now();

    RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

DROP TRIGGER IF EXISTS trg_items_enqueue_match_job ON public.items;
CREATE TRIGGER trg_items_enqueue_match_job
    AFTER INSERT OR UPDATE OF title, description, category_id, latitude, longitude, date_occurred, primary_image_url, status, is_hidden
    ON public.items
    FOR EACH ROW
    EXECUTE FUNCTION public.enqueue_match_job_on_item_change();

-- 7. Indexed SQL Candidate Pre-Filter RPC (Part A1)
-- Selects opposite type, open, not hidden, within bounding box + date window,
-- ranked by cheap SQL pre-score, capped at p_limit (default 50).
CREATE OR REPLACE FUNCTION public.find_match_candidates(
    p_item_id UUID,
    p_radius_km DOUBLE PRECISION DEFAULT 50,
    p_days_window INTEGER DEFAULT 30,
    p_limit INTEGER DEFAULT 50
)
RETURNS TABLE (
    id UUID,
    user_id UUID,
    type item_type,
    title TEXT,
    description TEXT,
    category_id UUID,
    status item_status,
    location_country TEXT,
    location_state TEXT,
    location_city TEXT,
    location_landmark TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    date_occurred DATE,
    primary_image_url TEXT,
    attributes JSONB,
    image_phash TEXT,
    normalized_tokens TEXT[],
    created_at TIMESTAMPTZ,
    pre_score DOUBLE PRECISION
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
AS $$
DECLARE
    v_target RECORD;
    v_opposite item_type;
    v_lat_delta DOUBLE PRECISION;
    v_lng_delta DOUBLE PRECISION;
    v_min_date DATE;
    v_max_date DATE;
BEGIN
    SELECT * INTO v_target FROM public.items WHERE public.items.id = p_item_id;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    v_opposite := CASE WHEN v_target.type = 'lost' THEN 'found'::item_type ELSE 'lost'::item_type END;
    v_min_date := COALESCE(v_target.date_occurred, CURRENT_DATE) - make_interval(days => p_days_window);
    v_max_date := CURRENT_DATE + 1;

    IF v_target.latitude IS NOT NULL AND v_target.longitude IS NOT NULL THEN
        v_lat_delta := p_radius_km / 111.0;
        v_lng_delta := p_radius_km / GREATEST(10.0, 111.0 * COS(RADIANS(v_target.latitude)));
    END IF;

    RETURN QUERY
    SELECT
        c.id,
        c.user_id,
        c.type,
        c.title,
        c.description,
        c.category_id,
        c.status,
        c.location_country,
        c.location_state,
        c.location_city,
        c.location_landmark,
        c.latitude,
        c.longitude,
        c.date_occurred,
        c.primary_image_url,
        c.attributes,
        c.image_phash,
        c.normalized_tokens,
        c.created_at,
        (
            CASE WHEN c.category_id = v_target.category_id THEN 35.0 ELSE 0.0 END
            + CASE
                WHEN v_target.latitude IS NOT NULL AND c.latitude IS NOT NULL THEN
                    GREATEST(0.0, 25.0 - (ABS(c.latitude - v_target.latitude) + ABS(c.longitude - v_target.longitude)) * 40.0)
                WHEN v_target.location_city IS NOT NULL AND lower(c.location_city) = lower(v_target.location_city) THEN 15.0
                ELSE 0.0
              END
            + CASE
                WHEN v_target.date_occurred IS NOT NULL AND c.date_occurred IS NOT NULL THEN
                    GREATEST(0.0, 15.0 - ABS(c.date_occurred - v_target.date_occurred) * 0.5)
                ELSE 0.0
              END
            + CASE
                WHEN v_target.search_vector IS NOT NULL AND c.search_vector IS NOT NULL THEN
                    LEAST(25.0, ts_rank_cd(c.search_vector, plainto_tsquery('english', v_target.title)) * 50.0)
                ELSE 0.0
              END
        )::DOUBLE PRECISION AS pre_score
    FROM public.items c
    WHERE c.type = v_opposite
      AND c.status = 'open'
      AND c.is_hidden = false
      AND c.user_id <> v_target.user_id
      AND c.date_occurred >= v_min_date
      AND c.date_occurred <= v_max_date
      AND (
          v_target.latitude IS NULL
          OR (
              c.latitude BETWEEN (v_target.latitude - v_lat_delta) AND (v_target.latitude + v_lat_delta)
              AND c.longitude BETWEEN (v_target.longitude - v_lng_delta) AND (v_target.longitude + v_lng_delta)
          )
          OR (v_target.location_city IS NOT NULL AND lower(c.location_city) = lower(v_target.location_city))
      )
    ORDER BY
        (c.category_id = v_target.category_id) DESC,
        pre_score DESC,
        c.date_occurred DESC
    LIMIT LEAST(GREATEST(p_limit, 1), 100);
END;
$$;

REVOKE ALL ON FUNCTION public.find_match_candidates(UUID, DOUBLE PRECISION, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.find_match_candidates(UUID, DOUBLE PRECISION, INTEGER, INTEGER) TO service_role;
