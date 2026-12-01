-- =============================================================
-- PakPrice: Migration 013 — Fix MatView Refresh Statement Timeout
-- Ensures refresh_product_search_summary() runs cleanly via PostgREST RPC
-- at 70,000+ products without hitting role statement_timeout limits.
-- Safe & idempotent for Supabase PostgreSQL 15+.
-- =============================================================

CREATE OR REPLACE FUNCTION refresh_product_search_summary()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
SET statement_timeout = '300s'
AS $$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY product_search_summary;
END;
$$;

REVOKE ALL ON FUNCTION refresh_product_search_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION refresh_product_search_summary() TO service_role;

-- One-time non-concurrent bulk rebuild for the expanded 8D catalog (~73k active products)
SET statement_timeout = '300s';
REFRESH MATERIALIZED VIEW product_search_summary;
RESET statement_timeout;
