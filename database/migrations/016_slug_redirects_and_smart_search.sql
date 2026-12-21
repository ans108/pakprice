-- =============================================================
-- PakPrice: Migration 016 — Canonical Slug Redirects &
-- PriceRunner-Grade Weighted SQL Search Engine (Increment 11B)
--
-- Note: Named 016 because 015_honest_same_variant_summary.sql already exists.
-- Safe, lean, and idempotent for Supabase PostgreSQL 15+ (500 MB Free Tier).
-- =============================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Lean canonical slug redirect table (301/permanentRedirect for merged duplicates)
CREATE TABLE IF NOT EXISTS public.product_slug_redirects (
  old_slug TEXT PRIMARY KEY,
  canonical_slug TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_product_slug_redirects_canonical
  ON public.product_slug_redirects (canonical_slug);

ALTER TABLE public.product_slug_redirects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public read product_slug_redirects" ON public.product_slug_redirects;
CREATE POLICY "Public read product_slug_redirects"
  ON public.product_slug_redirects FOR SELECT
  TO anon, authenticated, service_role
  USING (true);

-- 2. Schema-qualify helper from migration 015 so Postgres 17 search_path/inlining
--    never throws 42P01 ("relation product_variants does not exist").
CREATE OR REPLACE FUNCTION public.get_same_variant_max_in_stock(p_product_id uuid)
RETURNS numeric(12,2)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH per_var AS (
    SELECT
      MIN(pr.price)::numeric(12,2) AS v_min,
      MAX(pr.price)::numeric(12,2) AS v_max,
      COUNT(DISTINCT pr.store_id)::integer AS v_stores
    FROM public.product_variants v
    JOIN public.prices pr ON pr.variant_id = v.id AND pr.in_stock = TRUE AND pr.price > 0
    JOIN public.stores s ON s.id = pr.store_id AND s.is_active = TRUE
    WHERE v.product_id = p_product_id AND v.is_active = TRUE
    GROUP BY v.id
  )
  SELECT COALESCE(
    (SELECT MAX(v_max) FROM per_var WHERE v_stores >= 2),
    (SELECT MIN(v_min) FROM per_var)
  );
$$;

-- 3. Rebuild public.product_search_summary with variant_count, in_stock_count,
--    lowest_price_in_stock, max_discount_percent, ram_tokens & storage_tokens.
--    Uses a direct CTE/LEFT JOIN instead of per-row function calls for faster
--    refreshes and zero Postgres 17 materialized-view inlining issues.
DROP MATERIALIZED VIEW IF EXISTS public.product_search_summary;

CREATE MATERIALIZED VIEW public.product_search_summary AS
WITH per_variant_in_stock AS (
  SELECT
    v.product_id,
    v.id AS variant_id,
    MIN(pr.price)::numeric(12,2) AS v_min,
    MAX(pr.price)::numeric(12,2) AS v_max,
    COUNT(DISTINCT pr.store_id)::integer AS v_stores
  FROM public.product_variants v
  JOIN public.prices pr ON pr.variant_id = v.id AND pr.in_stock = TRUE AND pr.price > 0
  JOIN public.stores s ON s.id = pr.store_id AND s.is_active = TRUE
  WHERE v.is_active = TRUE
  GROUP BY v.product_id, v.id
),
same_variant_max AS (
  SELECT
    pvi.product_id,
    COALESCE(
      MAX(pvi.v_max) FILTER (WHERE pvi.v_stores >= 2),
      MIN(pvi.v_min)
    )::numeric(12,2) AS same_variant_max_price
  FROM per_variant_in_stock pvi
  GROUP BY pvi.product_id
),
base_agg AS (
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
    MIN(pr.price) FILTER (WHERE pr.in_stock)::numeric(12,2) AS lowest_price_in_stock,
    MAX(pr.price)::numeric(12,2) AS raw_max_price,
    COUNT(pr.id)::integer AS offer_count,
    COUNT(DISTINCT pr.store_id)::integer AS store_count,
    COUNT(DISTINCT v.id)::integer AS variant_count,
    COUNT(pr.id) FILTER (WHERE pr.in_stock)::integer AS in_stock_count,
    COALESCE(MAX(pr.discount_percent) FILTER (WHERE pr.in_stock), 0)::integer AS max_discount_percent,
    BOOL_OR(pr.in_stock) AS in_stock,
    ARRAY_AGG(DISTINCT s.slug ORDER BY s.slug) AS store_slugs,
    COALESCE(
      ARRAY_AGG(DISTINCT s.slug ORDER BY s.slug) FILTER (WHERE pr.in_stock),
      ARRAY[]::text[]
    ) AS in_stock_store_slugs,
    COALESCE(
      ARRAY_AGG(DISTINCT (v.ram_gb::text || 'gb')) FILTER (WHERE v.ram_gb IS NOT NULL),
      ARRAY[]::text[]
    ) AS ram_tokens,
    COALESCE(
      ARRAY_AGG(DISTINCT (
        CASE
          WHEN v.storage_gb >= 1024 AND (v.storage_gb % 1024) = 0 THEN (v.storage_gb / 1024)::text || 'tb'
          ELSE v.storage_gb::text || 'gb'
        END
      )) FILTER (WHERE v.storage_gb IS NOT NULL),
      ARRAY[]::text[]
    ) AS storage_tokens,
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
  FROM public.products p
  JOIN public.product_variants v ON v.product_id = p.id AND v.is_active = TRUE
  JOIN public.prices pr ON pr.variant_id = v.id AND pr.price > 0
  JOIN public.stores s ON s.id = pr.store_id AND s.is_active = TRUE
  LEFT JOIN public.brands b ON b.id = p.brand_id
  LEFT JOIN public.categories c ON c.id = p.category_id
  LEFT JOIN public.categories pc ON pc.id = c.parent_id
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
    FROM public.product_variants v
    JOIN public.prices pr ON pr.variant_id = v.id AND pr.price > 0
    JOIN public.stores s ON s.id = pr.store_id AND s.is_active = TRUE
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
  ba.lowest_price_in_stock,
  COALESCE(svm.same_variant_max_price, ba.raw_max_price)::numeric(12,2) AS max_price,
  ba.offer_count,
  ba.store_count,
  ba.variant_count,
  ba.in_stock_count,
  ba.max_discount_percent,
  ba.in_stock,
  ba.store_slugs,
  ba.in_stock_store_slugs,
  ba.ram_tokens,
  ba.storage_tokens,
  COALESCE(spm.store_prices, '{}'::jsonb) AS store_prices,
  ba.search_text,
  ba.updated_at
FROM base_agg ba
LEFT JOIN same_variant_max svm ON svm.product_id = ba.product_id
LEFT JOIN store_price_map spm ON spm.product_id = ba.product_id;

-- Lean indexes required for concurrent refresh and fast filtering/trigram search
CREATE UNIQUE INDEX idx_pss_product_id ON public.product_search_summary (product_id);
CREATE INDEX idx_pss_store_slugs ON public.product_search_summary USING gin (store_slugs);
CREATE INDEX idx_pss_in_stock_store_slugs ON public.product_search_summary USING gin (in_stock_store_slugs);
CREATE INDEX idx_pss_category_slugs ON public.product_search_summary USING gin (category_slugs);
CREATE INDEX idx_pss_norm_name_trgm ON public.product_search_summary USING gin (normalized_name gin_trgm_ops);
CREATE INDEX idx_pss_search_text_trgm ON public.product_search_summary USING gin (search_text gin_trgm_ops);
CREATE INDEX idx_pss_min_price ON public.product_search_summary (min_price);
CREATE INDEX idx_pss_store_count ON public.product_search_summary (store_count DESC, min_price ASC);
CREATE INDEX idx_pss_brand_slug ON public.product_search_summary (brand_slug);
CREATE INDEX idx_pss_updated_at ON public.product_search_summary (updated_at DESC, product_id DESC);

-- 4. Weighted PriceRunner-grade search RPC (supports synonyms, model-codes,
--    typo tolerance via pg_trgm, accessory demotion, comma-separated brands,
--    RAM/storage filters, multi-store toggle, and discount/stores sorting)
DROP FUNCTION IF EXISTS public.search_products_fast(text, text, text, text, numeric, numeric, boolean, integer, text, integer, integer);

CREATE OR REPLACE FUNCTION public.search_products_fast(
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
  p_offset integer DEFAULT 0,
  p_ram text DEFAULT NULL,
  p_storage text DEFAULT NULL,
  p_multi_store_only boolean DEFAULT NULL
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
SET statement_timeout = '30s'
AS $$
DECLARE
  v_store text := CASE
    WHEN lower(COALESCE(NULLIF(btrim(p_store_slug), ''), '')) = 'megapk' THEN 'mega-pk'
    ELSE NULLIF(lower(btrim(p_store_slug)), '')
  END;
  v_cat text := NULLIF(lower(btrim(p_category_slug)), '');
  v_brands text[] := NULL;
  v_ram text := NULLIF(lower(regexp_replace(COALESCE(p_ram, ''), '\s+', '', 'g')), '');
  v_storage text := NULLIF(lower(regexp_replace(COALESCE(p_storage, ''), '\s+', '', 'g')), '');
  v_min_stores integer := CASE
    WHEN p_multi_store_only = TRUE THEN GREATEST(COALESCE(p_min_stores, 2), 2)
    ELSE p_min_stores
  END;
  v_raw_q text := NULLIF(btrim(p_query), '');
  v_norm_q text := NULL;
  v_compact_q text := NULL;
  v_tokens text[] := ARRAY[]::text[];
  v_has_acc_intent boolean := FALSE;
  v_sort text := lower(COALESCE(NULLIF(btrim(p_sort), ''), 'relevance'));
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_model_tok text := NULL;
  v_tok text;
  v_anchor text;
  v_token_predicates text[] := ARRAY[]::text[];
  v_where text := 'WHERE 1 = 1';
  v_score_expr text := '0.0::double precision';
  v_order_expr text;
  v_eff_price_expr text;
  v_sql text;
  i integer;
  v_raw_tokens text[];
BEGIN
  IF NULLIF(btrim(COALESCE(p_brand_slug, '')), '') IS NOT NULL THEN
    v_brands := ARRAY(
      SELECT DISTINCT lower(btrim(x))
      FROM unnest(string_to_array(p_brand_slug, ',')) AS x
      WHERE btrim(x) <> ''
    );
    IF array_length(v_brands, 1) IS NULL THEN
      v_brands := NULL;
    END IF;
  END IF;

  IF v_store IS NOT NULL THEN
    v_eff_price_expr := 'COALESCE((pss.store_prices ->> $2)::numeric, pss.min_price)';
    v_where := v_where || ' AND pss.store_slugs @> ARRAY[$2]::text[]';
  ELSE
    v_eff_price_expr := 'COALESCE(pss.lowest_price_in_stock, pss.min_price)';
  END IF;

  IF v_cat IS NOT NULL THEN
    v_where := v_where || ' AND (pss.category_slug = $3 OR pss.category_slugs @> ARRAY[$3]::text[])';
  END IF;

  IF v_brands IS NOT NULL THEN
    v_where := v_where || ' AND pss.brand_slug = ANY($4::text[])';
  END IF;

  IF v_min_stores IS NOT NULL THEN
    v_where := v_where || format(' AND pss.store_count >= %s', v_min_stores);
  END IF;

  IF p_in_stock_only IS NOT NULL THEN
    IF v_store IS NOT NULL THEN
      IF p_in_stock_only THEN
        v_where := v_where || ' AND pss.in_stock_store_slugs @> ARRAY[$2]::text[]';
      ELSE
        v_where := v_where || ' AND NOT (pss.in_stock_store_slugs @> ARRAY[$2]::text[])';
      END IF;
    ELSE
      IF p_in_stock_only THEN
        v_where := v_where || ' AND pss.in_stock = TRUE';
      ELSE
        v_where := v_where || ' AND pss.in_stock = FALSE';
      END IF;
    END IF;
  END IF;

  IF p_min_price IS NOT NULL THEN
    v_where := v_where || format(' AND %s >= $5', v_eff_price_expr);
  END IF;

  IF p_max_price IS NOT NULL THEN
    v_where := v_where || format(' AND %s <= $6', v_eff_price_expr);
  END IF;

  IF v_ram IS NOT NULL THEN
    v_where := v_where || format(' AND pss.ram_tokens @> ARRAY[%L]::text[]', v_ram);
  END IF;

  IF v_storage IS NOT NULL THEN
    v_where := v_where || format(' AND pss.storage_tokens @> ARRAY[%L]::text[]', v_storage);
  END IF;

  IF v_raw_q IS NOT NULL THEN
    v_norm_q := lower(v_raw_q);
    -- Pakistani shorthand normalization in SQL
    v_norm_q := regexp_replace(v_norm_q, '\m(\d{1,2})\s*/\s*(\d{2,4})\M', '\1gb \2gb', 'g');
    v_norm_q := regexp_replace(v_norm_q, '\m(\d(?:\.\d)?)\s*t\M', '\1 ton', 'g');
    v_norm_q := regexp_replace(v_norm_q, '\m(hrf|hsu|hwm|hpu|tac)\s*(\d{2,4})\M', '\1-\2', 'g');
    v_norm_q := regexp_replace(v_norm_q, '\mcubic\s*feet\M|\mcu\.?\s*ft\.?\M', 'cft', 'g');
    v_norm_q := regexp_replace(v_norm_q, '\mfridge\M', 'refrigerator', 'g');
    v_norm_q := regexp_replace(v_norm_q, '\mairbuds?\M|\mairpods?\M|\mearphones?\M', 'earbuds', 'g');
    v_norm_q := regexp_replace(v_norm_q, '\mac\M', 'air conditioner', 'g');

    v_has_acc_intent := v_norm_q ~ '\m(cases?|covers?|protectors?|tempered\s+glass|pouch|pouches|cables?|adapters?|chargers?|skins?|straps?|bands?|stands?|holders?|remotes?|stabilizers?)\M';

    v_norm_q := NULLIF(btrim(regexp_replace(regexp_replace(v_norm_q, '[^a-z0-9\s]+', ' ', 'g'), '\s+', ' ', 'g')), '');
    v_compact_q := NULLIF(regexp_replace(COALESCE(v_norm_q, ''), '[^a-z0-9]+', '', 'g'), '');

    IF v_norm_q IS NOT NULL THEN
      v_raw_tokens := regexp_split_to_array(v_norm_q, '\s+');
      FOR i IN 1 .. COALESCE(array_length(v_raw_tokens, 1), 0) LOOP
        v_tok := v_raw_tokens[i];
        IF length(v_tok) >= 2 THEN
          v_tokens := array_append(v_tokens, v_tok);
          IF array_length(v_tokens, 1) >= 6 THEN EXIT; END IF;
        END IF;
      END LOOP;

      IF COALESCE(array_length(v_tokens, 1), 0) = 0 THEN
        v_tokens := v_raw_tokens[1:LEAST(COALESCE(array_length(v_raw_tokens, 1), 0), 4)];
      END IF;

      FOR i IN 1 .. COALESCE(array_length(v_tokens, 1), 0) LOOP
        v_tok := v_tokens[i];
        v_anchor := NULL;
        IF length(v_tok) >= 3 AND v_tok ~ '^[a-z0-9]+$' AND v_tok ~ '[a-z]' AND v_tok ~ '[0-9]' THEN
          IF v_model_tok IS NULL OR length(v_tok) > length(v_model_tok) THEN
            v_model_tok := v_tok;
          END IF;
        END IF;
        IF length(v_tok) >= 4 AND v_tok ~ '^[a-z0-9]+$' AND v_tok ~ '[a-z]' AND v_tok ~ '[0-9]' THEN
          v_anchor := (SELECT m[1] FROM regexp_matches(v_tok, '([a-z]{3,}|[0-9]{3,})', 'g') AS m ORDER BY length(m[1]) DESC LIMIT 1);
          IF v_anchor IS NOT NULL AND (length(v_anchor) < 3 OR v_anchor = v_tok) THEN
            v_anchor := NULL;
          END IF;
        END IF;

        IF v_anchor IS NOT NULL THEN
          v_token_predicates := array_append(
            v_token_predicates,
            format(
              '(pss.search_text LIKE %L OR (pss.search_text LIKE %L AND regexp_replace(pss.search_text, ''[-_/ ]+'', '''', ''g'') LIKE %L))',
              '%' || v_tok || '%',
              '%' || v_anchor || '%',
              '%' || v_tok || '%'
            )
          );
        ELSE
          v_token_predicates := array_append(
            v_token_predicates,
            format('pss.search_text LIKE %L', '%' || v_tok || '%')
          );
        END IF;
      END LOOP;

      -- Allow exact token matches OR pg_trgm typo tolerance (>= 0.28)
      v_where := v_where || format(
        ' AND ((%s) OR (length(%L) >= 4 AND similarity(COALESCE(pss.normalized_name, lower(pss.name)), %L) >= 0.28))',
        array_to_string(v_token_predicates, ' AND '),
        v_norm_q,
        v_norm_q
      );

      -- Weighted PriceRunner-grade relevance formula
      v_score_expr := format(
        '(' ||
        '  (CASE WHEN lower(COALESCE(pss.normalized_name, pss.name)) = %L THEN 100.0 ELSE 0.0 END)' ||
        '  + (CASE WHEN lower(COALESCE(pss.normalized_name, pss.name)) LIKE %L THEN 75.0 ELSE 0.0 END)' ||
        '  + (CASE WHEN (%s) THEN 50.0 ELSE 0.0 END)' ||
        '  + (CASE WHEN pss.in_stock THEN 30.0 ELSE 0.0 END)' ||
        '  + (LEAST(GREATEST(pss.store_count - 1, 0), 4) * 15.0)' ||
        '  + (LEAST(GREATEST(similarity(COALESCE(pss.normalized_name, lower(pss.name)), %L), 0.0), 1.0) * 25.0)' ||
        '  - (0.15 * length(pss.name))',
        v_norm_q,
        v_norm_q || '%',
        array_to_string(
          ARRAY(
            SELECT format('pss.search_text ~ %L', '\m' || t || '\M')
            FROM unnest(v_tokens) AS t
          ),
          ' AND '
        ),
        v_norm_q
      );

      IF v_model_tok IS NOT NULL THEN
        v_score_expr := v_score_expr || format(
          '  + (CASE WHEN pss.search_text ~ %L THEN 120.0 WHEN regexp_replace(pss.search_text, ''[-_/ ]+'', '''', ''g'') LIKE %L THEN 95.0 ELSE 0.0 END)',
          '\m' || v_model_tok || '\M',
          '%' || COALESCE(v_compact_q, v_model_tok) || '%'
        );
      END IF;

      -- Accessory demotion (-40) when query has no accessory intent
      IF NOT v_has_acc_intent THEN
        v_score_expr := v_score_expr ||
          '  + (CASE WHEN lower(pss.name) ~ ''\m(cases?|covers?|protectors?|tempered\s+glass|pouch|pouches|cables?|adapters?|chargers?|skins?|straps?|bands?|stands?|holders?|remotes?|stabilizers?)\M''' ||
          '           OR COALESCE(pss.category_slug, '''') IN (''computer-accessories'', ''gaming-accessories'', ''fashion-accessories'')' ||
          '         THEN -40.0 ELSE 0.0 END)';
      END IF;

      v_score_expr := v_score_expr || ')::double precision';
    END IF;
  END IF;

  IF v_sort = 'price_asc' THEN
    v_order_expr := 'effective_price ASC NULLS LAST, pss_in_stock DESC, pss_store_count DESC, product_id ASC';
  ELSIF v_sort = 'price_desc' THEN
    v_order_expr := 'effective_price DESC NULLS LAST, pss_in_stock DESC, pss_store_count DESC, product_id ASC';
  ELSIF v_sort IN ('store_count_desc', 'stores_desc') THEN
    v_order_expr := 'pss_store_count DESC, pss_in_stock DESC, effective_price ASC NULLS LAST, product_id ASC';
  ELSIF v_sort = 'discount_desc' THEN
    v_order_expr := 'pss_max_discount DESC, pss_in_stock DESC, pss_store_count DESC, effective_price ASC NULLS LAST, product_id ASC';
  ELSIF v_sort = 'name_asc' THEN
    v_order_expr := 'pss_name ASC, product_id ASC';
  ELSIF v_sort = 'name_desc' THEN
    v_order_expr := 'pss_name DESC, product_id DESC';
  ELSIF v_sort IN ('updated_desc', 'newest') THEN
    v_order_expr := 'pss_updated_at DESC, product_id DESC';
  ELSIF v_raw_q IS NOT NULL THEN
    v_order_expr := 'relevance_rank DESC, pss_in_stock DESC, pss_store_count DESC, effective_price ASC NULLS LAST, product_id ASC';
  ELSE
    v_order_expr := 'pss_in_stock DESC, pss_store_count DESC, pss_updated_at DESC, product_id DESC';
  END IF;

  v_sql := format(
    $q$
    WITH filtered AS (
      SELECT
        pss.product_id,
        (%s) AS relevance_rank,
        (%s) AS effective_price,
        pss.store_count AS pss_store_count,
        pss.in_stock AS pss_in_stock,
        pss.max_discount_percent AS pss_max_discount,
        pss.updated_at AS pss_updated_at,
        pss.name AS pss_name
      FROM public.product_search_summary pss
      %s
    ),
    counted AS (
      SELECT
        f.*,
        COUNT(*) OVER()::bigint AS total_count
      FROM filtered f
    )
    SELECT
      c.product_id,
      c.total_count,
      c.relevance_rank,
      c.effective_price
    FROM counted c
    ORDER BY %s
    LIMIT $10 OFFSET $11
    $q$,
    v_score_expr,
    v_eff_price_expr,
    v_where,
    v_order_expr
  );

  RETURN QUERY EXECUTE v_sql
    USING p_query, v_store, v_cat, v_brands,
          p_min_price, p_max_price, p_in_stock_only, v_min_stores,
          p_sort, v_limit, v_offset;
END;
$$;

-- 5. Zero-results typo correction RPC (pg_trgm similarity >= 0.25)
CREATE OR REPLACE FUNCTION public.suggest_search_correction(
  p_query text,
  p_limit integer DEFAULT 3
)
RETURNS TABLE (
  suggestion text,
  score double precision
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    pss.name AS suggestion,
    similarity(COALESCE(pss.normalized_name, lower(pss.name)), lower(btrim(p_query)))::double precision AS score
  FROM public.product_search_summary pss
  WHERE btrim(COALESCE(p_query, '')) <> ''
    AND similarity(COALESCE(pss.normalized_name, lower(pss.name)), lower(btrim(p_query))) >= 0.25
  ORDER BY
    similarity(COALESCE(pss.normalized_name, lower(pss.name)), lower(btrim(p_query))) DESC,
    pss.in_stock DESC,
    pss.store_count DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 3), 1), 10);
$$;

-- 6. Grants
GRANT SELECT ON public.product_slug_redirects TO anon, authenticated, service_role;
GRANT ALL ON public.product_slug_redirects TO service_role;
GRANT SELECT ON public.product_search_summary TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_same_variant_max_in_stock(uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.search_products_fast(text, text, text, text, numeric, numeric, boolean, integer, text, integer, integer, text, text, boolean) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.suggest_search_correction(text, integer) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.refresh_product_search_summary() TO service_role;
