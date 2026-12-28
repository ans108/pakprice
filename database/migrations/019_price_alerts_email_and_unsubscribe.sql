-- =============================================================
-- PakPrice: Migration 019 — Email Price Drop Alerts & Unsubscribe
-- =============================================================
-- Extends existing public.price_alerts (from 001 + 006) so BOTH
-- logged-in Supabase Auth users AND guest email subscribers can
-- set price drop alerts with 1-click unsubscribe tokens and
-- Resend free-tier dispatch tracking.
--
-- Note: PakPrice uses Supabase Auth natively for sign-up, sign-in,
-- forgot-password, and reset-password flows, so no custom
-- password_reset_tokens table is needed.
--
-- Idempotent & non-breaking. Run in Supabase SQL Editor.
-- =============================================================

-- Allow guest email subscriptions alongside authenticated users
ALTER TABLE public.price_alerts
  ALTER COLUMN user_id DROP NOT NULL;

-- Add email, product_id, unsubscribe_token, and notification tracking columns
ALTER TABLE public.price_alerts
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS product_id UUID REFERENCES public.products(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS unsubscribe_token TEXT,
  ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_notified_price_pkr INTEGER CHECK (last_notified_price_pkr IS NULL OR last_notified_price_pkr > 0);

-- Set default unsubscribe token generator for new rows
ALTER TABLE public.price_alerts
  ALTER COLUMN unsubscribe_token SET DEFAULT encode(gen_random_bytes(24), 'hex');

-- Backfill existing rows safely
UPDATE public.price_alerts pa
SET product_id = pv.product_id
FROM public.product_variants pv
WHERE pa.variant_id = pv.id
  AND pa.product_id IS NULL;

UPDATE public.price_alerts
SET unsubscribe_token = encode(gen_random_bytes(24), 'hex')
WHERE unsubscribe_token IS NULL;

-- Normalize stored emails to lowercase
UPDATE public.price_alerts
SET email = lower(trim(email))
WHERE email IS NOT NULL
  AND email <> lower(trim(email));

-- Enforce uniqueness on unsubscribe_token
CREATE UNIQUE INDEX IF NOT EXISTS idx_price_alerts_unsubscribe_token
  ON public.price_alerts (unsubscribe_token)
  WHERE unsubscribe_token IS NOT NULL;

-- Prevent duplicate active alerts for the same (email, variant_id)
CREATE UNIQUE INDEX IF NOT EXISTS idx_price_alerts_active_email_variant
  ON public.price_alerts (lower(email), variant_id)
  WHERE is_active = true AND email IS NOT NULL;

-- Fast index for nightly Resend price alert dispatch
CREATE INDEX IF NOT EXISTS idx_price_alerts_pending_dispatch
  ON public.price_alerts (variant_id, target_price)
  WHERE is_active = true AND notified_at IS NULL AND triggered_at IS NULL;

-- Enforce lowercase email constraint when email is provided
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'price_alerts_email_lowercase_check'
  ) THEN
    ALTER TABLE public.price_alerts
      ADD CONSTRAINT price_alerts_email_lowercase_check
      CHECK (email IS NULL OR (email = lower(email) AND length(email) <= 254));
  END IF;
END $$;

-- =============================================================
-- END OF MIGRATION 019
-- =============================================================
