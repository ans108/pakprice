-- =============================================================
-- PakPrice: Migration 014 — Model-Code & Multi-Store Search Upgrade
-- Safe & idempotent for Supabase PostgreSQL 15+ (zero view-drop downtime,
-- zero extra index/storage bloat on Free Tier).
-- Upgrades search_products_fast(...) to:
--   1. Match compact/hyphenated model codes (43s80, 43s51k, wf1000xm5, wf-1000xm5, s11 ultra)
--      via existing GIN trigram indexes on product_search_summary.
--   2. Boost exact model-code word-boundary hits, exact phrase matches, and
--      unified multi-store comparison cards in relevance ranking.
--   3. Preserve exact parameter & return signature expected by ProductRepository.
-- =============================================================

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
SET statement_timeout = '30s'
AS $$
DECLARE
  v_store text := CASE
    WHEN lower(COALESCE(NULLIF(btrim(p_store_slug), ''), '')) = 'megapk' THEN 'mega-pk'
    ELSE NULLIF(lower(btrim(p_store_slug)), '')
  END;
  v_cat text := NULLIF(lower(btrim(p_category_slug)), '');
  v_brand text := NULLIF(lower(btrim(p_brand_slug)), '');
  v_raw_q text := NULLIF(btrim(p_query), '');
  v_raw_lower text;
  v_clean_q text;
  v_compact_q text;
  v_all_tokens text[];
  v_tokens text[] := ARRAY[]::text[];
  v_model_tok text := NULL;
  v_sort text := lower(COALESCE(NULLIF(btrim(p_sort), ''), 'relevance'));
  v_limit integer := LEAST(GREATEST(COALESCE(p_limit, 20), 1), 100);
  v_offset integer := GREATEST(COALESCE(p_offset, 0), 0);
  v_tok text;
  v_anchor text;
  v_where text := 'WHERE 1 = 1';
  v_score_expr text := '0.0::double precision';
  v_order_expr text;
  v_eff_price_expr text;
  v_sql text;
  i integer;
BEGIN
  IF v_store IS NOT NULL THEN
    v_eff_price_expr := 'COALESCE((pss.store_prices ->> $2)::numeric, pss.min_price)';
    v_where := v_where || ' AND pss.store_slugs @> ARRAY[$2]::text[]';
  ELSE
    v_eff_price_expr := 'pss.min_price';
  END IF;

  IF v_cat IS NOT NULL THEN
    v_where := v_where || ' AND (pss.category_slug = $3 OR pss.category_slugs @> ARRAY[$3]::text[])';
  END IF;

  IF v_brand IS NOT NULL THEN
    v_where := v_where || ' AND pss.brand_slug = $4';
  END IF;

  IF p_min_stores IS NOT NULL THEN
    v_where := v_where || ' AND pss.store_count >= $8';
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

  IF v_raw_q IS NOT NULL THEN
    v_raw_lower := lower(v_raw_q);
    v_clean_q := regexp_replace(regexp_replace(v_raw_lower, '[^a-z0-9\s]+', ' ', 'g'), '\s+', ' ', 'g');
    v_clean_q := NULLIF(btrim(v_clean_q), '');
    v_compact_q := NULLIF(regexp_replace(v_raw_lower, '[^a-z0-9]+', '', 'g'), '');

    IF v_clean_q IS NOT NULL THEN
      v_all_tokens := regexp_split_to_array(v_clean_q, '\s+');
      FOR i IN 1 .. COALESCE(array_length(v_all_tokens, 1), 0) LOOP
        v_tok := v_all_tokens[i];
        IF length(v_tok) >= 2 THEN
          v_tokens := array_append(v_tokens, v_tok);
          IF array_length(v_tokens, 1) >= 6 THEN
            EXIT;
          END IF;
        END IF;
      END LOOP;

      IF COALESCE(array_length(v_tokens, 1), 0) = 0 THEN
        v_tokens := v_all_tokens[1:LEAST(COALESCE(array_length(v_all_tokens, 1), 0), 4)];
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
          v_anchor := substring(v_tok FROM '^(?:[a-z]{1,4}|[0-9]{1,4})([a-z0-9]{3,})$');
          IF v_anchor IS NULL OR v_anchor = v_tok THEN
            v_anchor := (SELECT m[1] FROM regexp_matches(v_tok, '([a-z]{3,}|[0-9]{3,})', 'g') AS m ORDER BY length(m[1]) DESC LIMIT 1);
          END IF;
          IF v_anchor IS NOT NULL AND (length(v_anchor) < 3 OR v_anchor = v_tok) THEN
            v_anchor := NULL;
          END IF;
        END IF;

        IF v_anchor IS NOT NULL THEN
          v_where := v_where || format(
            ' AND (pss.search_text LIKE %L OR (pss.search_text LIKE %L AND regexp_replace(pss.search_text, ''[-_/]+'', '''', ''g'') LIKE %L))',
            '%' || v_tok || '%',
            '%' || v_anchor || '%',
            '%' || v_tok || '%'
          );
        ELSE
          v_where := v_where || format(' AND pss.search_text LIKE %L', '%' || v_tok || '%');
        END IF;
      END LOOP;

      v_score_expr := format(
        '(CASE WHEN lower(pss.name) LIKE %L OR pss.normalized_name LIKE %L THEN 600.0 ELSE 0.0 END' ||
        ' + (similarity(pss.normalized_name, %L) * 200.0)' ||
        ' + (LEAST(pss.store_count, 5) * 45.0)' ||
        ' + (CASE WHEN pss.in_stock THEN 50.0 ELSE 0.0 END)',
        '%' || replace(replace(replace(v_raw_lower, '\', '\\'), '%', '\%'), '_', '\_') || '%',
        '%' || v_clean_q || '%',
        v_clean_q
      );

      IF v_model_tok IS NOT NULL THEN
        v_score_expr := v_score_expr || format(
          ' + (CASE WHEN pss.search_text ~ %L THEN 300.0 WHEN pss.search_text LIKE %L THEN 160.0 WHEN regexp_replace(pss.search_text, ''[-_/]+'', '''', ''g'') LIKE %L THEN 220.0 ELSE 0.0 END)',
          '\m' || v_model_tok || '\M',
          '%' || v_model_tok || '%',
          '%' || COALESCE(v_compact_q, v_model_tok) || '%'
        );
      END IF;

      v_score_expr := v_score_expr || ')::double precision';
    END IF;
  END IF;

  IF v_sort = 'price_asc' THEN
    v_order_expr := 'effective_price ASC NULLS LAST, pss_store_count DESC, pss_updated_at DESC, product_id ASC';
  ELSIF v_sort = 'price_desc' THEN
    v_order_expr := 'effective_price DESC NULLS LAST, pss_store_count DESC, pss_updated_at DESC, product_id ASC';
  ELSIF v_sort = 'name_asc' THEN
    v_order_expr := 'pss_name ASC, product_id ASC';
  ELSIF v_sort = 'name_desc' THEN
    v_order_expr := 'pss_name DESC, product_id DESC';
  ELSIF v_sort = 'store_count_desc' THEN
    v_order_expr := 'pss_store_count DESC, effective_price ASC NULLS LAST, pss_updated_at DESC, product_id ASC';
  ELSIF v_sort IN ('updated_desc', 'newest') THEN
    v_order_expr := 'pss_updated_at DESC, product_id DESC';
  ELSIF v_raw_q IS NOT NULL THEN
    v_order_expr := 'relevance_rank DESC, pss_in_stock DESC, pss_store_count DESC, effective_price ASC NULLS LAST, product_id ASC';
  ELSE
    v_order_expr := 'pss_store_count DESC, pss_in_stock DESC, pss_updated_at DESC, product_id DESC';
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
        pss.updated_at AS pss_updated_at,
        pss.name AS pss_name
      FROM product_search_summary pss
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
    USING p_query, v_store, v_cat, v_brand,
          p_min_price, p_max_price, p_in_stock_only, p_min_stores,
          p_sort, v_limit, v_offset;
END;
$$;

REVOKE ALL ON FUNCTION search_products_fast(text, text, text, text, numeric, numeric, boolean, integer, text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_products_fast(text, text, text, text, numeric, numeric, boolean, integer, text, integer, integer) TO anon, authenticated, service_role;
