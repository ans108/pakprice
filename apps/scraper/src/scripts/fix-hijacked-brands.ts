/**
 * Increment 15 — Part 1: Full-Catalog Brand-Hijack Repair Script
 *
 * Scans ALL 56,000+ active products for cases where a generic/collision brand
 * (e.g., "Noise" stealing "QCY T13 Active Noise Cancelling Wireless Earbuds",
 * or "Max" stealing "Pitaka iPhone 18 Pro Max Edge Case") overrode the true
 * leading brand at position 0 of the product title.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/fix-hijacked-brands.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/fix-hijacked-brands.ts --apply
 */

import dotenv from 'dotenv';
import path from 'path';
import { detectHijackedBrand } from '@pakprice/shared';
import { createBulkSupabaseClient, finalizeBulkRun } from '../utils/bulkRefreshHelpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

async function fetchAllActiveProducts(supabase: any): Promise<Array<{ id: string; name: string; brand_id: string | null }>> {
  const PAGE = 1000;
  const rows: Array<{ id: string; name: string; brand_id: string | null }> = [];
  let lastId: string | null = null;
  while (true) {
    let q = supabase
      .from('products')
      .select('id, name, brand_id')
      .eq('is_active', true)
      .order('id', { ascending: true })
      .limit(PAGE);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) throw new Error(`fetchAllActiveProducts failed: ${error.message}`);
    const batch = (data as any[]) || [];
    rows.push(...batch);
    if (batch.length < PAGE) break;
    lastId = batch[batch.length - 1].id;
  }
  return rows;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const supabase = createBulkSupabaseClient();
  console.log(`=== Increment 15 Brand-Hijack Repair | mode=${apply ? 'APPLY' : 'DRY-RUN'} ===\n`);

  const brands: Array<{ id: string; name: string; slug: string }> = [];
  let brandLastId: string | null = null;
  while (true) {
    let bq = supabase.from('brands').select('id, name, slug').order('id', { ascending: true }).limit(1000);
    if (brandLastId) bq = bq.gt('id', brandLastId);
    const { data: bBatch, error: bErr } = await bq;
    if (bErr) throw new Error(`Failed loading brands: ${bErr.message}`);
    const rows = (bBatch as Array<{ id: string; name: string; slug: string }>) || [];
    brands.push(...rows);
    if (rows.length < 1000) break;
    brandLastId = rows[rows.length - 1].id;
  }

  const brandById = new Map<string, { id: string; name: string; slug: string }>();
  const brandBySlug = new Map<string, { id: string; name: string; slug: string }>();
  const knownSlugs = new Set<string>();
  for (const b of brands as Array<{ id: string; name: string; slug: string }>) {
    brandById.set(b.id, b);
    brandBySlug.set(b.slug.toLowerCase(), b);
    knownSlugs.add(b.slug.toLowerCase());
  }

  const products = await fetchAllActiveProducts(supabase);
  console.log(`Loaded ${products.length.toLocaleString()} active products across ${brands.length.toLocaleString()} brands.`);

  interface HijackFix {
    productId: string;
    name: string;
    oldBrand: string;
    newBrand: string | null;
    newBrandId: string | null;
    reason: string;
  }

  const fixes: HijackFix[] = [];
  const countsByOldBrand: Record<string, number> = {};

  for (const p of products) {
    const curBrand = p.brand_id ? brandById.get(p.brand_id) : null;
    const curSlug = curBrand?.slug?.toLowerCase() ?? null;
    const res = detectHijackedBrand(p.name, curSlug, knownSlugs);
    if (!res.hijacked) continue;

    // Only auto-reassign when true leading brand exists in brands table (or set null for pure acoustic noise hijack)
    const targetBrand = res.trueBrandSlug ? brandBySlug.get(res.trueBrandSlug.toLowerCase()) || null : null;
    if (res.trueBrandSlug && !targetBrand) continue;
    if (targetBrand && targetBrand.id === p.brand_id) continue;

    fixes.push({
      productId: p.id,
      name: p.name,
      oldBrand: curBrand?.name || curSlug || 'none',
      newBrand: targetBrand?.name || null,
      newBrandId: targetBrand?.id || null,
      reason: res.reason,
    });
    const k = curBrand?.slug || 'none';
    countsByOldBrand[k] = (countsByOldBrand[k] || 0) + 1;
  }

  console.log(`Total hijacked products detected: ${fixes.length}`);
  console.log(
    'Top hijacking brands:',
    Object.entries(countsByOldBrand)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
  );

  // Always show QCY fixes explicitly
  const qcyFixes = fixes.filter((f) => /qcy/i.test(f.name));
  console.log(`\nQCY brand-hijack fixes (${qcyFixes.length}):`);
  for (const f of qcyFixes) {
    console.log(`  "${f.name}" : ${f.oldBrand} -> ${f.newBrand ?? 'null'} (${f.reason})`);
  }

  console.log('\nTop 20 sample fixes:');
  for (const f of fixes.slice(0, 20)) {
    console.log(`  "${f.name}" : ${f.oldBrand} -> ${f.newBrand ?? 'null'} (${f.reason})`);
  }

  if (!apply) {
    console.log('\n[DRY-RUN] Exiting without DB writes.');
    return;
  }

  let updated = 0;
  let errors = 0;
  const CONC = 20;
  for (let i = 0; i < fixes.length; i += CONC) {
    const wave = fixes.slice(i, i + CONC);
    const results = await Promise.all(
      wave.map((f) =>
        supabase
          .from('products')
          .update({ brand_id: f.newBrandId, updated_at: new Date().toISOString() })
          .eq('id', f.productId)
      )
    );
    for (const r of results) {
      if (r.error) errors++;
      else updated++;
    }
  }

  const dbStats = await finalizeBulkRun(supabase, 'Fix Hijacked Brands 15');

  console.log('\n=== Increment 15 Brand-Hijack Repair Complete ===');
  console.log(
    JSON.stringify(
      {
        totalDetected: fixes.length,
        updated,
        errors,
        countsByOldBrand: Object.fromEntries(
          Object.entries(countsByOldBrand)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 15)
        ),
        databaseMb: dbStats?.databaseMb ?? null,
      },
      null,
      2
    )
  );
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Brand Hijack Repair Failed]', err);
    process.exit(1);
  });
