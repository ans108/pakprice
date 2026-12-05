/**
 * Increment 10A — Final Bulk Workflow Telemetry & Storage Check
 *
 * Refreshes product_search_summary(), logs get_db_storage_stats() MB against the 500 MB quota,
 * and reports per-store <24h / <72h / >72h freshness metrics.
 */

import dotenv from 'dotenv';
import path from 'path';
import { createBulkSupabaseClient, finalizeBulkRun } from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const CORE_STORES = ['priceoye', 'telemart', 'shophive', 'naheed', 'al-fatah'] as const;

async function main() {
  const supabase = createBulkSupabaseClient();
  const now = Date.now();
  const h24Iso = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const h72Iso = new Date(now - 72 * 60 * 60 * 1000).toISOString();

  const { data: stores, error: sErr } = await supabase
    .from('stores')
    .select('id, name, slug')
    .in('slug', [...CORE_STORES])
    .eq('is_active', true);

  if (sErr || !stores) {
    throw new Error(`Failed loading core stores: ${sErr?.message}`);
  }

  const perStore: Record<string, { total: number; fresh24h: number; fresh72h: number; stale72h: number }> = {};

  for (const store of stores) {
    const [totRes, f24Res, f72Res] = await Promise.all([
      supabase.from('prices').select('id', { count: 'exact', head: true }).eq('store_id', store.id),
      supabase.from('prices').select('id', { count: 'exact', head: true }).eq('store_id', store.id).gte('last_scraped_at', h24Iso),
      supabase.from('prices').select('id', { count: 'exact', head: true }).eq('store_id', store.id).gte('last_scraped_at', h72Iso),
    ]);

    const total = totRes.count ?? 0;
    const fresh24h = f24Res.count ?? 0;
    const fresh72h = f72Res.count ?? 0;
    perStore[store.slug] = {
      total,
      fresh24h,
      fresh72h,
      stale72h: Math.max(0, total - fresh72h),
    };
  }

  const storage = await finalizeBulkRun(supabase, 'Freshness Audit');

  console.log('=== PakPrice 5-Store Freshness & Storage Summary ===');
  console.log(JSON.stringify({ perStore, storage }, null, 2));
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Freshness Audit] Error:', err?.message || err);
    process.exit(1);
  });
