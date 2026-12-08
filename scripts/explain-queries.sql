-- ==============================================================================
-- Query Plan Verification (EXPLAIN ANALYZE) for Migration 014 Indexes
-- Run these statements in Supabase Dashboard -> SQL Editor (preferably with
-- benchmark or production rows present) to verify Index Scan / Bitmap Index Scan.
-- ==============================================================================

-- 1. Candidate pre-filtering query (composite match index + geo bounding box + 30-day window)
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, user_id, title, category_id, date_occurred, latitude, longitude, normalized_tokens, color, brand
FROM public.items
WHERE status = 'open'
  AND is_hidden = false
  AND type = 'found'
  AND date_occurred BETWEEN (CURRENT_DATE - INTERVAL '30 days')::date AND (CURRENT_DATE + INTERVAL '30 days')::date
  AND latitude BETWEEN 12.60 AND 13.34
  AND longitude BETWEEN 77.22 AND 77.96
ORDER BY
  (category_id IS NOT NULL) DESC,
  date_occurred DESC
LIMIT 50;

-- 2. Paginated Browse recent query (uses idx_items_browse_recent)
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, type, title, status, category_id, location_city, date_occurred, latitude, longitude, created_at
FROM public.items
WHERE status IN ('open', 'pending_claim', 'returned')
  AND is_hidden = false
  AND type = 'lost'
ORDER BY created_at DESC
LIMIT 12 OFFSET 0;

-- 3. Map viewport bounding-box marker query (uses idx_items_geo_bbox)
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, type, status, title, category_id, latitude, longitude, date_occurred
FROM public.items
WHERE status IN ('open', 'pending_claim')
  AND is_hidden = false
  AND latitude BETWEEN 12.85 AND 13.10
  AND longitude BETWEEN 77.45 AND 77.75
ORDER BY created_at DESC
LIMIT 200;

-- 4. Full-text search via precomputed TSVECTOR + GIN index (uses idx_items_search_vector)
EXPLAIN (ANALYZE, BUFFERS)
SELECT id, title, location_city, ts_rank(search_vector, plainto_tsquery('english', 'black leather wallet')) AS rank
FROM public.items
WHERE is_hidden = false
  AND status = 'open'
  AND search_vector @@ plainto_tsquery('english', 'black leather wallet')
ORDER BY rank DESC
LIMIT 25;

-- 5. Confirm all Migration 014 indexes exist on public.items and public.match_jobs
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('items', 'match_jobs')
  AND (
    indexname LIKE 'idx_items_%'
    OR indexname LIKE 'idx_match_jobs_%'
  )
ORDER BY tablename, indexname;
