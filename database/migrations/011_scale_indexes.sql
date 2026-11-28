-- Increment 8C: Scale Architecture Indexes & Storage Guardrail Telemetry
-- Safe & idempotent for Supabase PostgreSQL 15+ (25,000 - 40,000+ products within Free Tier 500 MB)

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Products lookup, category/brand scoping, sitemap deterministic ordering, and trigram name search
CREATE INDEX IF NOT EXISTS idx_products_brand_category
  ON products (brand_id, category_id);

CREATE INDEX IF NOT EXISTS idx_products_category_active
  ON products (category_id, is_active);

CREATE INDEX IF NOT EXISTS idx_products_active_updated
  ON products (is_active, updated_at DESC, id);

CREATE INDEX IF NOT EXISTS idx_products_norm_name_trgm
  ON products USING gin (normalized_name gin_trgm_ops);

-- 2. Variants and exact identifier lookups
CREATE INDEX IF NOT EXISTS idx_variants_product_active
  ON product_variants (product_id, is_active);

CREATE INDEX IF NOT EXISTS idx_store_identifiers_store_val_type
  ON store_product_identifiers (store_id, identifier_value, identifier_type);

-- 3. Prices fast O(1) URL lookup, store/variant scoping, and CI refresh ordering
CREATE INDEX IF NOT EXISTS idx_prices_store_variant
  ON prices (store_id, variant_id);

CREATE INDEX IF NOT EXISTS idx_prices_store_url
  ON prices (store_id, product_url);

CREATE INDEX IF NOT EXISTS idx_prices_stock_scraped
  ON prices (in_stock, last_scraped_at);

-- 4. Price history change-only latest entry lookup
CREATE INDEX IF NOT EXISTS idx_price_history_variant_store_scraped
  ON price_history (variant_id, store_id, scraped_at DESC);

-- 5. Exact Postgres DB size & top 5 table breakdown RPC for automated storage guardrails
CREATE OR REPLACE FUNCTION get_db_storage_stats()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  db_bytes bigint;
  top_tables jsonb;
BEGIN
  db_bytes := pg_database_size(current_database());

  SELECT coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO top_tables
  FROM (
    SELECT
      relname AS table_name,
      n_live_tup AS estimated_rows,
      pg_total_relation_size(relid) AS total_bytes,
      round(pg_total_relation_size(relid) / (1024.0 * 1024.0), 2) AS total_mb
    FROM pg_stat_user_tables
    WHERE schemaname = 'public'
    ORDER BY pg_total_relation_size(relid) DESC
    LIMIT 5
  ) t;

  RETURN jsonb_build_object(
    'database_bytes', db_bytes,
    'database_mb', round(db_bytes / (1024.0 * 1024.0), 2),
    'top_tables', top_tables
  );
END;
$$;
