-- =============================================================
-- PakPrice: Migration 018 — Real Live Promos, Bank Offers
-- Provenance & Seed Purge (Increment 13)
--
-- 1. Purges all synthetic placeholder seed rows from public.coupons
--    and public.bank_offers (valid_until >= '2027-12-31' or known fake codes).
-- 2. Adds real provenance & auto-expiry columns:
--    source_url, last_verified_at, auto_scraped, offer_hash.
-- 3. Adds unique partial indexes on offer_hash for idempotent daily upserts.
-- =============================================================

-- 1. Add provenance & freshness columns to public.coupons
ALTER TABLE public.coupons
  ADD COLUMN IF NOT EXISTS source_url TEXT,
  ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS auto_scraped BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS offer_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_coupons_offer_hash
  ON public.coupons (offer_hash)
  WHERE offer_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_coupons_auto_scraped
  ON public.coupons (auto_scraped, is_active);

-- 2. Add provenance & freshness columns to public.bank_offers
ALTER TABLE public.bank_offers
  ADD COLUMN IF NOT EXISTS source_url TEXT,
  ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS auto_scraped BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS offer_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_offers_offer_hash
  ON public.bank_offers (offer_hash)
  WHERE offer_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bank_offers_auto_scraped
  ON public.bank_offers (auto_scraped, is_active);

-- 3. Purge ALL synthetic Jan 1, 2028 / Dec 31, 2027 placeholder seed rows
DELETE FROM public.coupons
WHERE auto_scraped = FALSE
  AND (
    upper(code) IN ('TMDEAL1000', 'PO500', 'APPFIRST', 'SUPERTECH', 'SHOPSAVE', 'NAHEED10', 'ONLINE1000', 'HIVE500')
    OR (valid_until IS NOT NULL AND valid_until >= '2027-12-31T00:00:00Z'::timestamptz)
    OR source_url IS NULL
  );

DELETE FROM public.bank_offers
WHERE auto_scraped = FALSE
  AND (
    (valid_until IS NOT NULL AND valid_until >= '2027-12-31T00:00:00Z'::timestamptz)
    OR source_url IS NULL
  );

-- 4. Grants
GRANT SELECT ON public.coupons TO anon, authenticated, service_role;
GRANT SELECT ON public.bank_offers TO anon, authenticated, service_role;
GRANT ALL ON public.coupons TO service_role;
GRANT ALL ON public.bank_offers TO service_role;
