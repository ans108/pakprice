-- =============================================================
-- PakPrice: Migration 012 — Pre-Aggregated Product Search Summary
-- Fast SQL-first filtering, sorting & pagination (< 150ms for 25k-50k+ products)
-- Safe & idempotent for Supabase PostgreSQL 15+
-- =============================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Materialized View: one pre-aggregated row per active product with active store offers
CREATE MATERIALIZED VIEW IF NOT EXISTS product_search_summary AS
WITH base_agg AS (
  SELECT
    p.id AS product_id,
    p.slug,
    p.name,
    p.normalized_name,
    p.image_url,
    p.brand_id,
    b.name AS brand_name,
    b.slug AS brand_slug,
    p.category_id,
    c.name AS category_name,
    c.slug AS category_slug,
    ARRAY_REMOVE(ARRAY[c.slug, pc.slug], NULL) AS category_slugs,
    COALESCE(MIN(pr.price) FILTER (WHERE pr.in_stock), MIN(pr.price))::numeric(12,2) AS min_price,
    MAX(pr.price)::numeric(12,2) AS max_price,
    COUNT(pr.id)::integer AS offer_count,
    COUNT(DISTINCT pr.store_id)::integer AS store_count,
    BOOL_OR(pr.in_stock) AS in_stock,
    ARRAY_AGG(DISTINCT s.slug ORDER BY s.slug) AS store_slugs,
    COALESCE(
      ARRAY_AGG(DISTINCT s.slug ORDER BY s.slug) FILTER (WHERE pr.in_stock),
      ARRAY[]::text[]
    ) AS in_stock_store_slugs,
    LOWER(
      p.name || ' ' ||
      COALESCE(p.normalized_name, '') || ' ' ||
      COALESCE(b.name, '') || ' ' ||
      COALESCE(
        STRING_AGG(
          DISTINCT TRIM(
            COALESCE(v.name, '') || ' ' ||
            COALESCE(v.ram_gb::text || 'gb', '') || ' ' ||
            COALESCE(v.storage_gb::text || 'gb', '') || ' ' ||
            COALESCE(v.color, '') || ' ' ||
            COALESCE(v.model_number, '')
          ),
          ' '
        ),
        ''
      )
    ) AS search_text,
    p.updated_at
  FROM products p
  JOIN product_variants v ON v.product_id = p.id AND v.is_active = TRUE
  JOIN prices pr ON pr.variant_id = v.id AND pr.price > 0
  JOIN stores s ON s.id = pr.store_id AND s.is_active = TRUE
  LEFT JOIN brands b ON b.id = p.brand_id
  LEFT JOIN categories c ON c.id = p.category_id
  LEFT JOIN categories pc ON pc.id = c.parent_id
  WHERE p.is_active = TRUE
  GROUP BY
    p.id, p.slug, p.name, p.normalized_name, p.image_url,
    p.brand_id, b.name, b.slug,
    p.category_id, c.name, c.slug, pc.slug,
    p.updated_at
),
store_price_map AS (
  SELECT
    per_store.product_id,
    jsonb_object_agg(per_store.store_slug, per_store.store_min_price) AS store_prices
  FROM (
    SELECT
      v.product_id,
      s.slug AS store_slug,
      COALESCE(MIN(pr.price) FILTER (WHERE pr.in_stock), MIN(pr.price))::numeric(12,2) AS store_min_price
    FROM product_variants v
    JOIN prices pr ON pr.variant_id = v.id AND pr.price > 0
    JOIN stores s ON s.id = pr.store_id AND s.is_active = TRUE
    WHERE v.is_active = TRUE
    GROUP BY v.product_id, s.slug
  ) per_store
  GROUP BY per_store.product_id
)
SELECT
  ba.product_id,
  ba.slug,
  ba.name,
  ba.normalized_name,
  ba.image_url,
  ba.brand_id,
  ba.brand_name,
  ba.brand_slug,
  ba.category_id,
  ba.category_name,
  ba.category_slug,
  ba.category_slugs,
  ba.min_price,
  ba.max_price,
  ba.offer_count,
  ba.store_count,
  ba.in_stock,
  ba.store_slugs,
  ba.in_stock_store_slugs,
  COALESCE(spm.store_prices, '{}'::jsonb) AS store_prices,
  ba.search_text,
  ba.updated_at
FROM base_agg ba
LEFT JOIN store_price_map spm ON spm.product_id = ba.product_id;

-- 2. Required unique index for zero-downtime concurrent refresh + query indexes
CREATE UNIQUE INDEX IF NOT EXISTS idx_pss_product_id
  ON product_search_summary (product_id);

CREATE INDEX IF NOT EXISTS idx_pss_store_slugs
  ON product_search_summary USING gin (store_slugs);

CREATE INDEX IF NOT EXISTS idx_pss_in_stock_store_slugs
  ON product_search_summary USING gin (in_stock_store_slugs);

CREATE INDEX IF NOT EXISTS idx_pss_category_slugs
  ON product_search_summary USING gin (category_slugs);

CREATE INDEX IF NOT EXISTS idx_pss_norm_name_trgm
  ON product_search_summary USING gin (normalized_name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_pss_name_trgm
  ON product_search_summary USING gin (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_pss_search_text_trgm
  ON product_search_summary USING gin (search_text gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_pss_min_price
  ON product_search_summary (min_price);

CREATE INDEX IF NOT EXISTS idx_pss_store_count
  ON product_search_summary (store_count DESC, min_price ASC);

CREATE INDEX IF NOT EXISTS idx_pss_category_id
  ON product_search_summary (category_id);

CREATE INDEX IF NOT EXISTS idx_pss_brand_id
  ON product_search_summary (brand_id);

CREATE INDEX IF NOT EXISTS idx_pss_updated_at
  ON product_search_summary (updated_at DESC, product_id DESC);

-- 3. Single-round-trip SQL search, filter, sort & pagination RPC
CREATE OR REPLACE FUNCTION search_products_fast(
  p_query text DEFAULT NULL,
  p_store_slug text DEFAULT NULL,
  p_category_slug text DEFAULT NULL,
  p_brand_slug text DEFAULT NULL,
  p_min_price numeric DEFAULT NULL,
  p_max_price numeric DEFAULT NULL,
  p_in_stock_only boolean DEFAULT NULL,
  p_min_stores integer DEFAULT NULL,
  p_sort text DEFAULT 'relevance',
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  product_id uuid,
  total_count bigint,
  relevance_rank double precision,
  effective_price numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_store text := CASE
    WHEN lower(trim(COALESCE(p_store_slug, ''))) = 'megapk' THEN 'mega-pk'
    ELSE NULLIF(lower(trim(COALESCE(p_store_slug, ''))), '')
  END;
  v_category text := NULLIF(lower(trim(COALESCE(p_category_slug, ''))), '');
  v_brand text := NULLIF(lower(trim(COALESCE(p_brand_slug, ''))), '');
  v_sort text := COALESCE(NULLIF(lower(trim(p_sort)), ''), 'relevance');
  v_clean_q text := NULLIF(
    trim(regexp_replace(lower(COALESCE(p_query, '')), '[^a-z0-9\s]+', ' ', 'g')),
    ''
  );
  v_tokens text[];
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
BEGIN
  IF v_clean_q IS NOT NULL THEN
    v_tokens := regexp_split_to_array(regexp_replace(v_clean_q, '\s+', ' ', 'g'), ' ');
  END IF;

  RETURN QUERY
  WITH matched AS (
    SELECT
      pss.product_id,
      CASE
        WHEN v_store IS NOT NULL THEN COALESCE((pss.store_prices ->> v_store)::numeric, pss.min_price)
        ELSE pss.min_price
      END AS eff_price,
      pss.store_count,
      pss.name,
      pss.updated_at,
      (
        CASE
          WHEN v_clean_q IS NULL THEN 0::double precision
          WHEN LOWER(COALESCE(pss.normalized_name, pss.name)) = v_clean_q THEN 1000::double precision
          WHEN LOWER(COALESCE(pss.normalized_name, pss.name)) LIKE v_clean_q || '%' THEN 800::double precision
          ELSE (
            650::double precision
            + (similarity(COALESCE(pss.normalized_name, LOWER(pss.name)), v_clean_q)::double precision * 150.0)
          )
        END
        + (LEAST(pss.store_count, 5) * 10)::double precision
        + (CASE WHEN pss.in_stock THEN 20 ELSE 0 END)::double precision
        - (CASE
            WHEN v_clean_q IS NULL THEN 0
            ELSE LEAST(GREATEST(length(COALESCE(pss.normalized_name, pss.name)) - length(v_clean_q), 0), 30)
          END)::double precision
      ) AS rel_score
    FROM product_search_summary pss
    WHERE
      (v_store IS NULL OR pss.store_slugs @> ARRAY[v_store])
      AND (v_category IS NULL OR pss.category_slugs @> ARRAY[v_category])
      AND (v_brand IS NULL OR pss.brand_slug = v_brand)
      AND (p_min_stores IS NULL OR pss.store_count >= p_min_stores)
      AND (
        p_in_stock_only IS NULL
        OR (p_in_stock_only = TRUE AND (
          (v_store IS NOT NULL AND pss.in_stock_store_slugs @> ARRAY[v_store])
          OR (v_store IS NULL AND pss.in_stock = TRUE)
        ))
        OR (p_in_stock_only = FALSE AND (
          (v_store IS NOT NULL AND NOT (pss.in_stock_store_slugs @> ARRAY[v_store]))
          OR (v_store IS NULL AND pss.in_stock = FALSE)
        ))
      )
      AND (
        p_min_price IS NULL
        OR (
          CASE
            WHEN v_store IS NOT NULL THEN COALESCE((pss.store_prices ->> v_store)::numeric, pss.min_price)
            ELSE pss.min_price
          END
        ) >= p_min_price
      )
      AND (
        p_max_price IS NULL
        OR (
          CASE
            WHEN v_store IS NOT NULL THEN COALESCE((pss.store_prices ->> v_store)::numeric, pss.min_price)
            ELSE pss.min_price
          END
        ) <= p_max_price
      )
      AND (
        v_tokens IS NULL
        OR (
          (v_tokens[1] IS NULL OR pss.search_text LIKE '%' || replace(replace(v_tokens[1], '%', '\%'), '_', '\_') || '%' ESCAPE '\')
          AND (v_tokens[2] IS NULL OR pss.search_text LIKE '%' || replace(replace(v_tokens[2], '%', '\%'), '_', '\_') || '%' ESCAPE '\')
          AND (v_tokens[3] IS NULL OR pss.search_text LIKE '%' || replace(replace(v_tokens[3], '%', '\%'), '_', '\_') || '%' ESCAPE '\')
          AND (v_tokens[4] IS NULL OR pss.search_text LIKE '%' || replace(replace(v_tokens[4], '%', '\%'), '_', '\_') || '%' ESCAPE '\')
          AND (
            coalesce(array_length(v_tokens, 1), 0) <= 4
            OR NOT EXISTS (
              SELECT 1
              FROM unnest(v_tokens[5:]) AS tok
              WHERE length(tok) >= 1
                AND pss.search_text NOT LIKE '%' || replace(replace(tok, '%', '\%'), '_', '\_') || '%' ESCAPE '\'
            )
          )
        )
      )
  )
  SELECT
    m.product_id,
    COUNT(*) OVER() AS total_count,
    m.rel_score AS relevance_rank,
    m.eff_price AS effective_price
  FROM matched m
  ORDER BY
    CASE WHEN v_sort = 'price_asc' THEN m.eff_price END ASC NULLS LAST,
    CASE WHEN v_sort = 'store_count_desc' THEN m.store_count END DESC,
    CASE WHEN v_sort = 'store_count_desc' THEN m.eff_price END ASC NULLS LAST,
    CASE WHEN v_sort = 'name_asc' THEN m.name END ASC,
    CASE WHEN v_sort = 'name_desc' THEN m.name END DESC,
    CASE WHEN v_sort = 'newest' THEN m.updated_at END DESC,
    CASE WHEN v_sort = 'relevance' AND v_clean_q IS NOT NULL THEN m.rel_score END DESC,
    CASE WHEN v_sort = 'relevance' AND v_clean_q IS NULL THEN m.updated_at END DESC,
    m.store_count DESC,
    m.product_id DESC
  LIMIT v_limit
  OFFSET v_offset;
END;
$$;

-- 4. Zero-downtime concurrent materialized view refresh RPC
CREATE OR REPLACE FUNCTION refresh_product_search_summary()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  REFRESH MATERIALIZED VIEW CONCURRENTLY product_search_summary;
END;
$$;

GRANT SELECT ON product_search_summary TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION search_products_fast(text, text, text, text, numeric, numeric, boolean, integer, text, integer, integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION refresh_product_search_summary() TO service_role;
