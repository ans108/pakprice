-- =============================================================
-- PakPrice: Migration 015 — Same-Variant In-Stock Savings Summary
-- Ensures product_search_summary max_price reflects real same-variant
-- in-stock spreads rather than cross-storage or dead OOS spreads.
-- =============================================================

CREATE OR REPLACE FUNCTION get_same_variant_max_in_stock(p_product_id uuid)
RETURNS numeric(12,2)
LANGUAGE sql
STABLE
AS $$
  WITH per_var AS (
    SELECT
      MIN(pr.price)::numeric(12,2) AS v_min,
      MAX(pr.price)::numeric(12,2) AS v_max,
      COUNT(DISTINCT pr.store_id)::integer AS v_stores
    FROM product_variants v
    JOIN prices pr ON pr.variant_id = v.id AND pr.in_stock = TRUE AND pr.price > 0
    JOIN stores s ON s.id = pr.store_id AND s.is_active = TRUE
    WHERE v.product_id = p_product_id AND v.is_active = TRUE
    GROUP BY v.id
  )
  SELECT COALESCE(
    (SELECT MAX(v_max) FROM per_var WHERE v_stores >= 2),
    (SELECT MIN(v_min) FROM per_var)
  );
$$;
