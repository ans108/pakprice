-- =============================================================
-- PakPrice: Migration 017 — Strict Exact-Token Before Trigram
--
-- Tightens public.search_products_fast so pg_trgm similarity >= 0.28
-- ONLY runs when the exact-token match returns 0 rows.
--   - "iphone 16" -> only real iPhone 16 matches (never iPhone 17/18)
--   - "redmi 17"  -> only real Redmi 17 / 17T / Note 17 (never Redmi 15)
--   - "samsng a07" -> exact match is 0 rows, so pg_trgm rescues cleanly
--
-- Fast (<1s), idempotent, zero materialized view rebuild needed.
-- =============================================================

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
  v_base_where text := 'WHERE 1 = 1';
  v_exact_where text;
  v_trgm_where text;
  v_score_expr text := '0.0::double precision';
  v_order_expr text;
  v_eff_price_expr text;
  v_sql text;
  v_exact_exists boolean := FALSE;
  v_row_count integer := 0;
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
    v_base_where := v_base_where || ' AND pss.store_slugs @> ARRAY[$2]::text[]';
  ELSE
    v_eff_price_expr := 'COALESCE(pss.lowest_price_in_stock, pss.min_price)';
  END IF;

  IF v_cat IS NOT NULL THEN
    v_base_where := v_base_where || ' AND (pss.category_slug = $3 OR pss.category_slugs @> ARRAY[$3]::text[])';
  END IF;

  IF v_brands IS NOT NULL THEN
    v_base_where := v_base_where || ' AND pss.brand_slug = ANY($4::text[])';
  END IF;

  IF v_min_stores IS NOT NULL THEN
    v_base_where := v_base_where || format(' AND pss.store_count >= %s', v_min_stores);
  END IF;

  IF p_in_stock_only IS NOT NULL THEN
    IF v_store IS NOT NULL THEN
      IF p_in_stock_only THEN
        v_base_where := v_base_where || ' AND pss.in_stock_store_slugs @> ARRAY[$2]::text[]';
      ELSE
        v_base_where := v_base_where || ' AND NOT (pss.in_stock_store_slugs @> ARRAY[$2]::text[])';
      END IF;
    ELSE
      IF p_in_stock_only THEN
        v_base_where := v_base_where || ' AND pss.in_stock = TRUE';
      ELSE
        v_base_where := v_base_where || ' AND pss.in_stock = FALSE';
      END IF;
    END IF;
  END IF;

  IF p_min_price IS NOT NULL THEN
    v_base_where := v_base_where || format(' AND %s >= $5', v_eff_price_expr);
  END IF;

  IF p_max_price IS NOT NULL THEN
    v_base_where := v_base_where || format(' AND %s <= $6', v_eff_price_expr);
  END IF;

  IF v_ram IS NOT NULL THEN
    v_base_where := v_base_where || format(' AND pss.ram_tokens @> ARRAY[%L]::text[]', v_ram);
  END IF;

  IF v_storage IS NOT NULL THEN
    v_base_where := v_base_where || format(' AND pss.storage_tokens @> ARRAY[%L]::text[]', v_storage);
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

  IF v_raw_q IS NOT NULL THEN
    v_norm_q := lower(v_raw_q);
    -- Pakistani shorthand normalization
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

      IF NOT v_has_acc_intent THEN
        v_score_expr := v_score_expr ||
          '  + (CASE WHEN lower(pss.name) ~ ''\m(cases?|covers?|protectors?|tempered\s+glass|pouch|pouches|cables?|adapters?|chargers?|skins?|straps?|bands?|stands?|holders?|remotes?|stabilizers?)\M''' ||
          '           OR COALESCE(pss.category_slug, '''') IN (''computer-accessories'', ''gaming-accessories'', ''fashion-accessories'')' ||
          '         THEN -40.0 ELSE 0.0 END)';
      END IF;

      v_score_expr := v_score_expr || ')::double precision';

      -- Step 1: Strictly run exact-token query first
      v_exact_where := v_base_where || format(' AND (%s)', array_to_string(v_token_predicates, ' AND '));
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
        SELECT c.product_id, c.total_count, c.relevance_rank, c.effective_price
        FROM counted c
        ORDER BY %s
        LIMIT $10 OFFSET $11
        $q$,
        v_score_expr, v_eff_price_expr, v_exact_where, v_order_expr
      );

      RETURN QUERY EXECUTE v_sql
        USING p_query, v_store, v_cat, v_brands,
              p_min_price, p_max_price, p_in_stock_only, v_min_stores,
              p_sort, v_limit, v_offset;

      GET DIAGNOSTICS v_row_count = ROW_COUNT;
      IF v_row_count > 0 OR length(v_norm_q) < 4 THEN
        RETURN;
      END IF;

      -- Guard against falling back to trigram on page 2+ when page 1 had exact matches
      IF v_offset > 0 THEN
        EXECUTE format(
          'SELECT EXISTS (SELECT 1 FROM public.product_search_summary pss %s LIMIT 1)',
          v_exact_where
        )
        INTO v_exact_exists
        USING p_query, v_store, v_cat, v_brands,
              p_min_price, p_max_price, p_in_stock_only, v_min_stores,
              p_sort, v_limit, v_offset;
        IF v_exact_exists THEN
          RETURN;
        END IF;
      END IF;

      -- Step 2: Only when exact-token matching returned 0 rows total, fall back to pg_trgm typo rescue
      v_trgm_where := v_base_where || format(
        ' AND similarity(COALESCE(pss.normalized_name, lower(pss.name)), %L) >= 0.28',
        v_norm_q
      );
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
        SELECT c.product_id, c.total_count, c.relevance_rank, c.effective_price
        FROM counted c
        ORDER BY %s
        LIMIT $10 OFFSET $11
        $q$,
        v_score_expr, v_eff_price_expr, v_trgm_where, v_order_expr
      );

      RETURN QUERY EXECUTE v_sql
        USING p_query, v_store, v_cat, v_brands,
              p_min_price, p_max_price, p_in_stock_only, v_min_stores,
              p_sort, v_limit, v_offset;
      RETURN;
    END IF;
  END IF;

  -- Browse mode (no text query)
  v_sql := format(
    $q$
    WITH filtered AS (
      SELECT
        pss.product_id,
        0.0::double precision AS relevance_rank,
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
    SELECT c.product_id, c.total_count, c.relevance_rank, c.effective_price
    FROM counted c
    ORDER BY %s
    LIMIT $10 OFFSET $11
    $q$,
    v_eff_price_expr, v_base_where, v_order_expr
  );

  RETURN QUERY EXECUTE v_sql
    USING p_query, v_store, v_cat, v_brands,
          p_min_price, p_max_price, p_in_stock_only, v_min_stores,
          p_sort, v_limit, v_offset;
END;
$$;

GRANT EXECUTE ON FUNCTION public.search_products_fast(text, text, text, text, numeric, numeric, boolean, integer, text, integer, integer, text, text, boolean) TO anon, authenticated, service_role;
