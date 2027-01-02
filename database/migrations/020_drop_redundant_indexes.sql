-- =============================================================
-- PakPrice: Migration 020 — Drop 9 Verified Redundant / Prefix Indexes (~22.15 MB)
-- =============================================================
-- NOTE FOR SUPABASE SQL EDITOR:
--   `DROP INDEX CONCURRENTLY` cannot run inside an explicit transaction block.
--   Run statements without `BEGIN ... COMMIT` (or execute one statement at a time
--   if your SQL client wraps multi-statement scripts in a transaction).
--
-- Exact live index sizes verified on 2027-01-02 (total: 22.15 MB):
--   1. public.idx_products_slug                 (5.34 MB) -> exact dup of products_slug_key
--   2. public.idx_price_history_variant_store   (4.03 MB) -> prefix of idx_price_history_variant_store_scraped
--   3. public.idx_price_history_variant_id      (2.43 MB) -> prefix of idx_price_history_variant_store_scraped
--   4. public.idx_prices_variant_id             (3.72 MB) -> prefix of prices_variant_id_store_id_key
--   5. public.idx_prices_store_id               (1.34 MB) -> prefix of idx_prices_store_variant
--   6. public.idx_store_product_ids_variant_id  (1.88 MB) -> prefix of store_product_identifiers_variant_id_store_id_identifier_ty_key
--   7. public.idx_store_product_ids_store_id    (0.50 MB) -> prefix of uq_store_identifier_unique (store_id, identifier_type, identifier)
--   8. public.idx_product_variants_product_id   (1.81 MB) -> prefix of idx_variants_product_active & UNIQUE constraint
--   9. public.idx_product_variants_name_trgm    (1.10 MB) -> storefront search queries product_search_summary
--
-- All search/filtering indexes on product_search_summary are kept 100% intact.
-- =============================================================

DROP INDEX CONCURRENTLY IF EXISTS public.idx_products_slug;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_price_history_variant_store;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_price_history_variant_id;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_prices_variant_id;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_prices_store_id;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_store_product_ids_variant_id;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_store_product_ids_store_id;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_product_variants_product_id;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_product_variants_name_trgm;
