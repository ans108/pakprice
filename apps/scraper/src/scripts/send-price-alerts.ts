/**
 * Increment 19 — Nightly Resend Free-Tier Price Drop Alert Notifier
 *
 * Queries active, unnotified public.price_alerts joined against live in-stock
 * lowest prices for each variant_id, dispatches clean HTML/text emails via
 * Resend REST API with a hard MAX_DAILY_ALERT_EMAILS = 85 safety cap (leaving
 * headroom inside Resend's 100 emails/day free tier for password resets), and
 * atomically marks notified alerts inactive.
 *
 * Safe zero-error exit when RESEND_API_KEY is not yet configured.
 */

import path from 'path';
import dotenv from 'dotenv';
import { buildPriceDropEmail } from '@pakprice/shared';
import { createBulkSupabaseClient } from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const MAX_DAILY_ALERT_EMAILS = 85;
const SEND_DELAY_MS = 250;

interface AlertRow {
  id: string;
  user_id: string | null;
  email: string | null;
  variant_id: string;
  target_price: number;
  unsubscribe_token: string | null;
  variant?: {
    id: string;
    name: string;
    product?: {
      id: string;
      name: string;
      slug: string;
    } | null;
  } | null;
}

async function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  if (!apiKey) {
    console.log('RESEND_API_KEY not set — skipping alert dispatch');
    return;
  }

  const fromEmail =
    (process.env.ALERT_FROM_EMAIL || process.env.EMAIL_FROM || 'PakPrice Alerts <alerts@pakprice.me>').trim();
  const siteUrl = (process.env.SITE_URL || process.env.NEXT_PUBLIC_SITE_URL || 'https://pakprice-lime.vercel.app')
    .trim()
    .replace(/\/+$/, '');
  const apiBaseUrl = (process.env.API_BASE_URL || 'https://pakprice-api.vercel.app')
    .trim()
    .replace(/\/+$/, '');

  const supabase = createBulkSupabaseClient();

  console.log(`=== Increment 19 Nightly Price Alert Dispatcher (cap=${MAX_DAILY_ALERT_EMAILS}/run) ===`);

  const { data: rawAlerts, error: alertErr } = await supabase
    .from('price_alerts')
    .select(`
      id, user_id, email, variant_id, target_price, unsubscribe_token,
      variant:product_variants (
        id, name,
        product:products ( id, name, slug )
      )
    `)
    .eq('is_active', true)
    .is('notified_at', null)
    .is('triggered_at', null)
    .order('created_at', { ascending: true })
    .limit(500);

  if (alertErr) {
    if (/column .* does not exist/i.test(alertErr.message || '')) {
      console.log('Migration 019 columns not yet applied in Supabase — skipping alert dispatch.');
      return;
    }
    throw new Error(`Failed loading price_alerts: ${alertErr.message}`);
  }

  const alerts = ((rawAlerts as unknown) as AlertRow[]) || [];
  if (alerts.length === 0) {
    console.log('No active pending price alerts found.');
    return;
  }

  const variantIds = Array.from(new Set(alerts.map((a) => a.variant_id)));
  const bestOfferByVariant = new Map<string, { price: number; storeName: string }>();

  for (let i = 0; i < variantIds.length; i += 200) {
    const chunk = variantIds.slice(i, i + 200);
    const { data: priceRows, error: pErr } = await supabase
      .from('prices')
      .select('variant_id, price, in_stock, stores(name)')
      .in('variant_id', chunk)
      .eq('in_stock', true)
      .gt('price', 0);

    if (pErr) {
      throw new Error(`Failed loading live prices: ${pErr.message}`);
    }

    for (const row of (priceRows as any[]) || []) {
      const price = Number(row.price);
      if (!Number.isFinite(price) || price <= 0) continue;
      const existing = bestOfferByVariant.get(row.variant_id);
      if (!existing || price < existing.price) {
        bestOfferByVariant.set(row.variant_id, {
          price,
          storeName: row.stores?.name || 'Verified Store',
        });
      }
    }
  }

  const matches = alerts.filter((a) => {
    const best = bestOfferByVariant.get(a.variant_id);
    return best && best.price > 0 && best.price <= Number(a.target_price);
  });

  console.log(`Active pending alerts: ${alerts.length} | Matching target drops: ${matches.length}`);

  let sentCount = 0;
  let failedCount = 0;
  const userEmailCache = new Map<string, string | null>();

  for (const alert of matches) {
    if (sentCount >= MAX_DAILY_ALERT_EMAILS) {
      console.log(`Reached MAX_DAILY_ALERT_EMAILS=${MAX_DAILY_ALERT_EMAILS}; deferring remaining matches to next run.`);
      break;
    }

    let recipient = alert.email?.trim().toLowerCase() || null;
    if (!recipient && alert.user_id) {
      if (userEmailCache.has(alert.user_id)) {
        recipient = userEmailCache.get(alert.user_id) ?? null;
      } else {
        const { data: uRes } = await supabase.auth.admin.getUserById(alert.user_id);
        recipient = uRes?.user?.email?.trim().toLowerCase() || null;
        userEmailCache.set(alert.user_id, recipient);
      }
    }
    if (!recipient) continue;

    const best = bestOfferByVariant.get(alert.variant_id)!;
    const product = alert.variant?.product;
    if (!product?.slug || !product?.name) continue;

    const productUrl = `${siteUrl}/products/${product.slug}`;
    const unsubscribeUrl = alert.unsubscribe_token
      ? `${apiBaseUrl}/api/v1/alerts/unsubscribe?token=${encodeURIComponent(alert.unsubscribe_token)}`
      : null;

    const emailPayload = buildPriceDropEmail({
      productName: product.name,
      variantLabel: alert.variant?.name,
      storeName: best.storeName,
      currentPricePkr: best.price,
      targetPricePkr: Number(alert.target_price),
      productUrl,
      unsubscribeUrl,
    });

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(10000),
        body: JSON.stringify({
          from: fromEmail,
          to: [recipient],
          subject: emailPayload.subject,
          html: emailPayload.html,
          text: emailPayload.text,
        }),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        console.warn(`  [WARN] Resend HTTP ${res.status} for alert ${alert.id}: ${body.slice(0, 180)}`);
        failedCount++;
      } else {
        const nowIso = new Date().toISOString();
        const { error: updErr } = await supabase
          .from('price_alerts')
          .update({
            is_active: false,
            triggered_at: nowIso,
            notified_at: nowIso,
            last_notified_price_pkr: Math.round(best.price),
          })
          .eq('id', alert.id);

        if (updErr) {
          console.warn(`  [WARN] Sent email for ${alert.id} but failed DB update: ${updErr.message}`);
        } else {
          sentCount++;
          console.log(
            `  [SENT ${sentCount}/${MAX_DAILY_ALERT_EMAILS}] ${product.name} -> Rs. ${best.price.toLocaleString('en-PK')} (${best.storeName})`
          );
        }
      }
    } catch (err: any) {
      console.warn(`  [WARN] Resend fetch failed for alert ${alert.id}: ${err?.message || err}`);
      failedCount++;
    }

    await sleep(SEND_DELAY_MS);
  }

  console.log(`\n=== Alert Dispatch Complete === sent=${sentCount} failed=${failedCount}`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Price Alert Dispatcher Failed]', err);
    process.exit(1);
  });
