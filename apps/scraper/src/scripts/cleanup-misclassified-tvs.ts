/**
 * One-time Safe Cleanup Pass:
 *   1. Re-categorizes the misclassified non-TV items sitting inside `tvs`
 *      (monitors, laptops, power strips/extensions, presenters/laser pens, cables,
 *      projectors/projector screens, aurora galaxy lamp) into their proper categories.
 *   2. Fixes `Multynet IQ50 Series 4K UHD Google TV` brand_id (`dawlance` -> `multynet`).
 *   3. Refreshes `product_search_summary` on --apply.
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/cleanup-misclassified-tvs.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/cleanup-misclassified-tvs.ts --apply
 */

import dotenv from 'dotenv';
import path from 'path';
import { createBulkSupabaseClient, finalizeBulkRun } from '../utils/bulkRefreshHelpers';
import { loadActiveTvProducts, buildConsolidationPlan } from './consolidate-tv-variants';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const NON_TV_RE =
  /\b(?:monitor|projector|remote(?:\s*control)?|presenter|extension|power\s*strip|power\s*socket|socket\s*box|cord\s*organizer|cable|laptop|omnibook|lamp|laser\s*pen|projector\s*screen|wall\s*mount|bracket|soundbar)\b/i;

function targetCategoryForNonTv(title: string): string | null {
  if (/\b(?:omnibook|laptop|macbook|notebook)\b/i.test(title)) return 'laptops';
  if (/\bmonitor\b/i.test(title) && !/\bprojector\b/i.test(title)) return 'monitors';
  if (/\b(?:aurora\s+light|galaxy\s+lamp)\b/i.test(title)) return 'home-kitchen';
  if (/\b(?:projector(?:\s+screen)?)\b/i.test(title)) return 'electronics';
  if (/\b(?:data\s+cable|charging\s+cable|type\s+c|usb\s+cable|hdmi\s+cable|cable)\b/i.test(title)) return 'computer-accessories';
  if (/\b(?:power\s+extension|power\s+strip|power\s+socket|socket\s+box|extension\s+power|cord\s+organizer)\b/i.test(title)) return 'computer-accessories';
  if (/\b(?:presenter|presentation\s+remote|laser\s+pen)\b/i.test(title)) return 'computer-accessories';
  return null;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const supabase = createBulkSupabaseClient();

  console.log(`=== Cleanup Misclassified Non-TVs & Multynet IQ50 Brand | mode=${apply ? 'APPLY' : 'DRY-RUN'} ===`);

  const { data: cats, error: catErr } = await supabase.from('categories').select('id, slug');
  if (catErr || !cats) throw new Error(`Failed loading categories: ${catErr?.message}`);
  const catIdBySlug = new Map<string, string>(cats.map((c: any) => [c.slug, c.id]));

  const { data: multynetBrand, error: brandErr } = await supabase
    .from('brands')
    .select('id, slug, name')
    .eq('slug', 'multynet')
    .single();
  if (brandErr || !multynetBrand) throw new Error(`Multynet brand missing: ${brandErr?.message}`);

  const tvs = await loadActiveTvProducts(supabase);
  const plan = buildConsolidationPlan(tvs);
  const nonTvs = plan.skippedSizeless.filter(
    (p) => !(/\b(?:tv|television)\b/i.test(p.name) && !NON_TV_RE.test(p.name))
  );

  const moves: Array<{ id: string; name: string; targetSlug: string; targetCatId: string }> = [];
  const unmapped: string[] = [];
  for (const p of nonTvs) {
    const slug = targetCategoryForNonTv(p.name);
    const targetCatId = slug ? catIdBySlug.get(slug) : undefined;
    if (!slug || !targetCatId) {
      unmapped.push(p.name);
      continue;
    }
    moves.push({ id: p.id, name: p.name, targetSlug: slug, targetCatId });
  }

  const byTarget: Record<string, number> = {};
  for (const m of moves) byTarget[m.targetSlug] = (byTarget[m.targetSlug] || 0) + 1;
  console.log('RE_CATEGORIZE_COUNTS:', JSON.stringify(byTarget));
  console.log('UNMAPPED:', JSON.stringify(unmapped));
  for (const m of moves) {
    console.log(`  [${m.targetSlug}] "${m.name}"`);
  }

  // Check Multynet IQ50 brand fix
  const { data: iq50 } = await supabase
    .from('products')
    .select('id, name, slug, brand_id, brands(slug, name)')
    .eq('slug', 'dawlance-multynet-iq50-series-4k-uhd-google-tv-with-official-warranty')
    .single();

  console.log('MULTYNET_IQ50_BEFORE:', JSON.stringify(iq50));

  if (!apply) {
    console.log('\n[DRY-RUN] Zero database changes made.');
    return;
  }

  const nowIso = new Date().toISOString();
  let movedCount = 0;
  for (const [slug, catId] of catIdBySlug.entries()) {
    const ids = moves.filter((m) => m.targetSlug === slug).map((m) => m.id);
    if (ids.length === 0) continue;
    const { error } = await supabase
      .from('products')
      .update({ category_id: catId, updated_at: nowIso })
      .in('id', ids);
    if (error) {
      throw new Error(`Failed moving ${ids.length} products to ${slug}: ${error.message}`);
    }
    movedCount += ids.length;
  }

  let brandFixed = false;
  if (iq50 && iq50.brand_id !== multynetBrand.id) {
    const { error: bUpErr } = await supabase
      .from('products')
      .update({ brand_id: multynetBrand.id, updated_at: nowIso })
      .eq('id', iq50.id);
    if (bUpErr) throw new Error(`Failed updating Multynet IQ50 brand: ${bUpErr.message}`);
    brandFixed = true;
  }

  console.log('[APPLY DONE]', JSON.stringify({ movedCount, brandFixed }));
  await finalizeBulkRun(supabase, 'Cleanup Non-TVs');
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[Cleanup Non-TVs] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
