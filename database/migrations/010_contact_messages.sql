-- =============================================================
-- PakPrice: Migration 010 — Contact Messages (Increment 8A)
-- =============================================================
-- Stores user inquiries submitted via POST /api/v1/contact.
-- RLS enabled with no public policies -> service-role access only.
-- =============================================================

CREATE TABLE IF NOT EXISTS public.contact_messages (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_ref  TEXT NOT NULL,
  name        TEXT NOT NULL,
  email       TEXT NOT NULL,
  topic       TEXT NOT NULL,
  product_url TEXT,
  message     TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_contact_messages_created_at
  ON public.contact_messages (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_contact_messages_ticket_ref
  ON public.contact_messages (ticket_ref);

ALTER TABLE public.contact_messages ENABLE ROW LEVEL SECURITY;

-- Force PostgREST schema cache reload
NOTIFY pgrst, 'reload schema';
