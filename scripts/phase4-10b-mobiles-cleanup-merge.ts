/**
 * Increment 10B — Phase 4: Global Mobile Category Cleanup, Variant Spec Backfill & Cross-Store Phone Merging
 *
 * 1. Captures baseline `mobiles` multi-store counts BEFORE cleanup/merge.
 * 2. Reassigns misclassified real smartphones across all 5 stores into `mobiles` category
 *    (strictly excluding cases, covers, chargers, cables, protectors, earbuds, watches, power banks, adapters, stands, tablets).
 * 3. Backfills missing `ram_gb` / `storage_gb` on mobile `product_variants` using Increment 10B universal parser.
 * 4. Merges split single-store smartphone cards:
 *    - Pass 1: Single-tier cards matching an existing multi-variant canonical phone's exact `(ram_gb, storage_gb)` variant (e.g. Naheed A07 -> Galaxy A07).
 *    - Pass 2: Remaining duplicate cards sharing exact `(brand, normalized_base_phone_model, ramGb, storageGb)` keeping 4G/5G/Pro/Pro Max/Ultra/Plus/Lite/FE strictly isolated.
 * 5. Guarantees zero duplicate `(variant_id, store_id)` price rows, moves history & identifiers safely, deactivates empty variants/products, and refreshes `product_search_summary()`.
 *
 * Usage:
 *   npx tsx scripts/phase4-10b-mobiles-cleanup-merge.ts [--dry-run]
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';
import {
  decodeHtmlEntities,
  extractRamFromTitle,
  extractStorageFromTitle,
  isConflictingProductFamily,
  normalizeProductName,
} from '@pakprice/shared';
import { enforceDbStorageGuardrail } from '../apps/scraper/src/scripts/crawl-checkpoint';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const DRY_RUN = process.argv.includes('--dry-run');
const HARD_ABORT_MB = 440;

const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
if (!supabaseUrl || !supabaseKey) {
  throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
}
const supabase = createClient(supabaseUrl, supabaseKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

async function fetchAll<T = any>(
  table: string,
  selectCols: string,
  filterFn?: (q: any) => any,
  orderCol = 'id'
): Promise<T[]> {
  const PAGE = 1000;
  let countQ = supabase.from(table).select(orderCol, { count: 'exact', head: true });
  if (filterFn) countQ = filterFn(countQ);
  const { count, error: countErr } = await countQ;
  if (countErr) throw new Error(`fetchAll(${table}) count failed: ${countErr.message}`);

  const total = count ?? 0;
  if (total === 0) return [];
  const offsets: number[] = [];
  for (let o = 0; o < total; o += PAGE) offsets.push(o);

  const out: T[] = [];
  const WAVE = 8;
  for (let i = 0; i < offsets.length; i += WAVE) {
    const wave = offsets.slice(i, i + WAVE);
    const results = await Promise.all(
      wave.map(async (off) => {
        for (let attempt = 0; attempt < 4; attempt++) {
          try {
            let q = supabase
              .from(table)
              .select(selectCols)
              .order(orderCol, { ascending: true })
              .range(off, off + PAGE - 1)
              .abortSignal(AbortSignal.timeout(20000));
            if (filterFn) q = filterFn(q);
            const { data, error } = await q;
            if (error) throw new Error(error.message);
            return (data as T[]) || [];
          } catch (e: any) {
            if (attempt >= 3) throw e;
            await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
          }
        }
        return [] as T[];
      })
    );
    for (const chunk of results) out.push(...chunk);
  }
  return out;
}

const ACCESSORY_OR_NON_PHONE_RE = /\b(?:case|cases|cover|covers|back\s*cover|flip\s*cover|silicone?\s*(?:case|cover)|pouch|bumper|protector|tempered\s*glass|screen\s*guard|camera\s*lens|lens\s*(?:protector|ring)|(?<!with\s+)(?:fast\s+|wall\s+|car\s+|wireless\s+|travel\s+|pd\s+|gan\s+)?charger|charging\s*(?:dock|pad|stand|cable|brick|kit|adapter)|adapter|data\s*cable|cable|(?<!usb\s*)type[-\s]?c\s*(?:cable|adapter|hub|cord)|usb[-\s]?[ac]\s*(?:cable|adapter|hub|cord)|lightning\s*(?:cable|adapter)|power\s*bank|powerbank|earbuds?|airpods?|earphones?|headphones?|headset|neckband|handsfree|tws|smart[\s-]?watch|watch\s*(?:strap|band|series|ultra)|band\s*\d|stylus|pencil|s[\s-]?pen|selfie\s*stick|tripod|gimbal|ring\s*light|car\s*mount|phone\s*holder|stand|cooling\s*fan|gaming\s*trigger|(?:replacement|mobile|phone|li-?ion)\s+battery\b|lcd\s*screen|display\s*replacement|touch\s*panel|housing|sim\s*tray|motherboard|flex\s*cable|memory\s*card|sd\s*card|otg|hub|dongle|router|modem|extender|mesh\b|speaker|soundbar|laptop|macbook|chromebook|notebook|ipad|galaxy\s+tab|redmi\s+pad|mi\s+pad|xiaomi\s+pad|tablet|kindle|e-?reader|hair\s*straightener|trimmer|shaver|iron|blender|kettle|vacuum|fridge|refrigerator|washing\s*machine|air\s*conditioner|ac\b|led\s*tv|smart\s*tv|television|monitor|printer|scanner|perfume|edp|edt|cologne|serum|shampoo|cream|lotion|screwdriver|ratchet|wrench|plier|hammer|drill|tool\s*kit|toothbrush|razor|mower|rice\s*cooker|tv\s*stick|projector|dashcam|webcam|scooter|mug|flask|scale|thermometer|massager|lamp|bulb|(?:action|security|ip|cctv|dslr|digital)\s+camera)\b|\b\d+\s*-?\s*in\s*-?\s*1\b/i;

const REAL_SMARTPHONE_MODEL_RE = /\b(?:iphone\s*(?:\d{1,2}|se|xs|xr|x\b)|galaxy\s+(?:[asmzf]\d{1,2}|note\s*\d+|fold|flip)|redmi\s+(?:note|a\d|c\d|\d{1,2}[a-z]?)|poco\s+[xcfm]\d|xiaomi\s+\d{2}|infinix\s+(?:hot|note|smart|zero|gt)|tecno\s+(?:spark|camon|pova|pop|phantom)|vivo\s+[vyx]\d|oppo\s+(?:[arkf]\d|reno|find)|realme\s+(?:c\d|gt|note|\d{1,2})|oneplus\s+(?:\d{1,2}|nord)|honor\s+(?:x\d|magic|\d{2,3})|pixel\s+\d|moto\s*(?:rola)?\s+(?:moto\s+)?(?:[ge]\d|edge|razr)|itel\s+(?:[asp]\d|vision)|sparx\s+(?:neo|edge|ultra)|dcode\s+(?:cygnal|bold|x)|vgo\s*tel\s+(?:note|smart|new)|sego\s+(?:note|epic|smart|zero)|nokia\s+(?:[cg]\d|\d{3,4}))\b/i;

const PHONE_KEYWORD_RE = /\b(?:smartphone|smart\s+phone|mobile\s+(?:phone|set)|cell\s*phone)\b/i;

const STRICT_PHONE_MODIFIERS = new Set([
  '4g', '5g', 'lte', 'pro', 'max', 'promax', 'proplus', 'ultra', 'plus', 'lite',
  'fe', 'mini', 'se', 'neo', 'turbo', 'gt', 'fold', 'flip', 'air', 'prime',
  'core', 'play', 'power', 'edge', 'racing', 'active', 'youth', 'classic',
]);

const KNOWN_PHONE_BRANDS = [
  'samsung', 'apple', 'xiaomi', 'redmi', 'poco', 'infinix', 'tecno', 'vivo',
  'oppo', 'realme', 'oneplus', 'honor', 'nokia', 'google', 'motorola', 'huawei',
  'itel', 'sparx', 'dcode', 'vgotel', 'sego', 'nothing', 'zte', 'sony', 'meizu',
];

function isNonPhoneAccessoryOrAppliance(name: string): boolean {
  // Strip benign smartphone spec clauses (e.g. "5000mAh Battery", "50MP Camera", "USB-C") BEFORE running accessory exclusion
  const cleanedForCheck = (name || '')
    .replace(/\b\d{3,5}\s*mah\s+battery\b/gi, ' ')
    .replace(/\b\d{1,3}\s*mp(?:\s+(?:ai|main|rear|front|selfie|dual|triple|quad))?\s*camera\b/gi, ' ')
    .replace(/\bwith\s+\d{2,3}w\s+(?:fast\s+)?charger\b/gi, ' ');
  return ACCESSORY_OR_NON_PHONE_RE.test(cleanedForCheck);
}

function isRealSmartphone(name: string, productUrls: string[], minPrice: number): boolean {
  if (!name) return false;
  if (isNonPhoneAccessoryOrAppliance(name)) return false;
  if (productUrls.some((u) => ACCESSORY_OR_NON_PHONE_RE.test(u))) return false;
  if (minPrice > 0 && minPrice < 2500) return false;

  if (productUrls.some((u) => /priceoye\.pk\/mobiles\/|telemart\.pk\/.*smart-?phone|alfatah\.com\.pk\/.*mobile/i.test(u))) {
    // Still require price or phone model signal so stray covers inside /mobiles/ never sneak in
    if (REAL_SMARTPHONE_MODEL_RE.test(name) || PHONE_KEYWORD_RE.test(name) || extractStorageFromTitle(name) !== null) {
      return true;
    }
  }
  if (REAL_SMARTPHONE_MODEL_RE.test(name)) return true;
  if (PHONE_KEYWORD_RE.test(name) && (extractStorageFromTitle(name) !== null || extractRamFromTitle(name) !== null)) {
    return true;
  }
  return false;
}

/**
 * Normalize retailer smartphone titles to an exact canonical base phone model
 * while keeping generation/sub-series tiers (4G/5G/Pro/Pro Max/Ultra/Plus/Lite/FE/etc.)
 * strictly distinct.
 */
function extractCanonicalPhoneIdentity(
  rawName: string,
  brandName: string | null
): { brandKey: string; modelKey: string; modifiers: string[] } | null {
  let s = decodeHtmlEntities(rawName || '').toLowerCase();

  // Strip compact smartphone RAM/storage shorthands BEFORE converting "+" to " plus "
  s = s
    .replace(/\b(\d{1,2})\s*[\/+]\s*(\d{2,4})\s*(?:gb|tb)?\b/gi, ' ')
    .replace(/\b(\d{1,4})\s*(?:gb|tb)\s*(?:[-–,]\s*|\s+)(\d{1,3})\s*gb\s*ram\b/gi, ' ')
    .replace(/\b(\d{1,3})\s*gb\s*(?:[\/+,]|and)?\s*(\d{1,4})\s*(?:gb|tb)\b/gi, ' ')
    .replace(/\b(\d{1,4})\s*(?:gb|tb)\b(?:\s*(?:ram|rom|storage|ssd|internal))?/gi, ' ')
    .replace(/\(\s*\)/g, ' ');

  // Preserve tier/grade "+" distinction ("Pro+" -> "pro plus", "Z3+" -> "z3 plus", "A+ Condition" -> "a plus condition")
  s = s.replace(/\bpro\s*\+/g, ' pro plus ').replace(/([a-z0-9])\+(?!\d)/g, '$1 plus ');

  // Strip marketing/spec/display/battery/camera/warranty phrases
  const stripPatterns: RegExp[] = [
    /\bwith\s+official\s+(?:brand\s+)?warranty\b/gi,
    /\bofficial\s+(?:brand\s+)?warranty\b/gi,
    /\b(?:brand\s+)?warranty\b/gi,
    /\b\d+\s*years?\s*(?:official\s*)?warranty\b/gi,
    /\bpta\s*approved\b/gi,
    /\bnon[\s-]?pta\b/gi,
    /\bdual[\s-]?sim\b/gi,
    /\bsingle[\s-]?sim\b/gi,
    /\bfactory\s*unlocked\b/gi,
    /\bpin\s*pack\b/gi,
    /\bbox\s*pack\b/gi,
    /\b100%\s*original\b/gi,
    /\bglobal\s*version\b/gi,
    /\bprice\s*in\s*pakistan\b/gi,
    /\bfree\s*shipping\b/gi,
    /\bsmartphone\b|\bsmart\s+phone\b|\bmobile\s+phone\b|\bmobile\s+set\b|\bcell\s*phone\b/gi,
    /\b\d{1,2}(?:\.\d{1,2})?\s*(?:-?\s*inch(?:es)?|["″])\s*(?:hd\+?|fhd\+?|uhd|qhd\+?|amoled|super\s*amoled|ips|pls|lcd|oled|ltpo)?\s*(?:display|screen)?\b/gi,
    /\b(?:pls|ips|tft)\s*lcd\s*(?:display|screen)?\b/gi,
    /\b(?:super\s+)?amoled\s*(?:display|screen)?\b/gi,
    /\b(?:lcd|oled|hd\+?)\s*(?:display|screen)\b/gi,
    /\b\d{3,5}\s*mah(?:\s*battery)?\b/gi,
    /\b\d{1,3}\s*w\b(?:\s*fast\s*charg\w*)?/gi,
    /\b\d{1,3}\s*mp\b(?:\s*(?:ai|rear|front|main|selfie|dual|triple|quad)?\s*camera)?/gi,
    /\bip\d{2}\b(?:\s*dust(?:\s+tight)?(?:\s*(?:&|and)\s*water\s*resistant)?|\s*water\s*resistant)?/gi,
    /\bdust\s*tight\s*(?:&|and)\s*water\s*resistant\b/gi,
    /\b(?:octa|quad|hexa)[\s-]?core\b/gi,
    /\bandroid\s*\d+(?:\.\d+)?\b/gi,
    /\b(?:5g|4g)\s*smartphone\b/gi,
  ];
  for (const pat of stripPatterns) {
    s = s.replace(pat, ' ');
  }

  // Strip multi-word or trailing/parenthesized retail color descriptors without stripping model names (e.g. "Black Shark")
  s = s
    .replace(
      /\(\s*(?:midnight\s+black|obsidian\s+black|dark\s+blue|light\s+violet|light\s+green|ocean\s+blue|sand\s+gold|mist\s+purple|lime\s+green|space\s+gray|black|white|silver|gold|blue|green|purple|violet|gray|grey|pink|red|teal|bronze|cream|mint|coral|orange|yellow)\s*\)/gi,
      ' '
    )
    .replace(
      /\b(?:midnight\s+black|obsidian\s+black|onyx\s+black|phantom\s+black|titanium\s+(?:black|gray|grey|white|silver|desert|natural|blue)|awesome\s+(?:black|white|navy|iceblue|lilac|lemon|violet)|ocean\s+blue|dark\s+blue|light\s+(?:blue|violet|green)|sand\s+gold|mist\s+purple|lime\s+green|marble\s+gray|ice\s+blue|space\s+gray|pearl\s+white|starlight|ultramarine)\b/gi,
      ' '
    );
  let prevLen = -1;
  while (s.length !== prevLen) {
    prevLen = s.length;
    s = s
      .replace(
        /(?:,|\s-\s|\s+in|\s+)\s*\b(?:black|white|silver|gold|blue|green|purple|violet|gray|grey|pink|red|teal|bronze|cream|mint|coral|orange|yellow)\b\s*$/gi,
        ''
      )
      .trim();
  }

  // Normalize "Samsung A07" -> "Samsung Galaxy A07" when Galaxy is omitted
  s = s.replace(/\bsamsung\s+([asmzf]\d{2}[a-z]?)\b/gi, 'samsung galaxy $1');
  // Normalize folded tiers: "pro max" -> "promax" after matching, "pro plus" -> "proplus"
  s = s.replace(/\bpro\s+max\b/g, 'promax').replace(/\bpro\s+plus\b/g, 'proplus');

  const normBrand = brandName ? brandName.toLowerCase().replace(/[^a-z0-9]/g, '') : '';
  const cleaned = s.replace(/[^a-z0-9.]+/g, ' ').replace(/(?:^|\s)\.|\.(?=\s|$)/g, ' ').trim();
  const tokens = cleaned.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  // Determine canonical brandKey
  let brandKey = normBrand;
  if (!brandKey) {
    const firstMatch = KNOWN_PHONE_BRANDS.find((b) => tokens.includes(b));
    if (firstMatch) brandKey = firstMatch;
  }
  if (brandKey === 'redmi' || brandKey === 'poco') brandKey = 'xiaomi';
  if (!brandKey) brandKey = tokens[0];

  // Filter redundant brand prefixes/noise from model tokens
  const stopWords = new Set(['with', 'and', 'for', 'the', 'by', 'of', 'in', 'set', 'display', 'battery', 'camera', 'official', 'warranty', 'sim', 'dual', 'single']);
  const modelTokens: string[] = [];
  const modifiers: string[] = [];

  for (const tok of tokens) {
    if (stopWords.has(tok)) continue;
    if (tok === brandKey) continue;
    if (brandKey === 'xiaomi' && tok === 'xiaomi') continue; // keep "redmi"/"poco" inside modelKey
    if (STRICT_PHONE_MODIFIERS.has(tok)) modifiers.push(tok);
    modelTokens.push(tok);
  }

  if (modelTokens.length === 0) return null;
  // Require at least 1 digit OR recognized flagship word so generic "Samsung Smartphone" never merges with real phones
  const joined = modelTokens.join(' ');
  if (!/\d|\b(?:fold|flip|find|magic|pixel|razr|nord)\b/i.test(joined)) return null;

  modifiers.sort();
  return {
    brandKey,
    modelKey: normalizeProductName(joined),
    modifiers,
  };
}

function buildVariantDisplayName(ramGb: number | null, storageGb: number | null, color: string | null): string {
  const parts: string[] = [];
  if (ramGb != null) parts.push(`${ramGb}GB`);
  if (storageGb != null) parts.push(storageGb >= 1024 ? `${storageGb / 1024}TB` : `${storageGb}GB`);
  if (color) parts.push(color);
  return parts.length > 0 ? parts.join(' / ') : 'Default';
}

function isBetterOffer(candidate: any, current: any): boolean {
  if (Boolean(candidate.in_stock) !== Boolean(current.in_stock)) {
    return Boolean(candidate.in_stock);
  }
  const candTime = new Date(candidate.updated_at || candidate.last_scraped_at || candidate.created_at || 0).getTime();
  const currTime = new Date(current.updated_at || current.last_scraped_at || current.created_at || 0).getTime();
  if (candTime !== currTime) return candTime > currTime;
  return Number(candidate.price) < Number(current.price);
}

async function safeMoveVariantRefs(
  table: string,
  oldVarId: string,
  newVarId: string,
  storeId?: string
): Promise<void> {
  let q = supabase.from(table).update({ variant_id: newVarId }).eq('variant_id', oldVarId);
  if (storeId) q = q.eq('store_id', storeId);
  const { error } = await q;
  if (error) {
    let dq = supabase.from(table).delete().eq('variant_id', oldVarId);
    if (storeId) dq = dq.eq('store_id', storeId);
    await dq;
  }
}

async function main() {
  console.log(`=== Increment 10B Phase 4: Mobile Category Cleanup & Phone Merging (dryRun=${DRY_RUN}) ===`);
  await enforceDbStorageGuardrail(supabase, 'phase4-start', HARD_ABORT_MB);

  const [stores, brands, categories] = await Promise.all([
    fetchAll('stores', 'id, slug, is_active'),
    fetchAll('brands', 'id, name, slug'),
    fetchAll('categories', 'id, name, slug'),
  ]);
  const allProds = await fetchAll(
    'products',
    'id, name, slug, normalized_name, brand_id, category_id, image_url, is_active',
    (q) => q.eq('is_active', true)
  );
  const allVars = await fetchAll(
    'product_variants',
    'id, product_id, name, normalized_name, ram_gb, storage_gb, color, is_active',
    (q) => q.eq('is_active', true)
  );
  const allPrices = await fetchAll(
    'prices',
    'id, variant_id, store_id, price, original_price, discount_percent, in_stock, product_url, last_scraped_at, updated_at, created_at'
  );

  const activeStoreIds = new Set(stores.filter((s) => s.is_active).map((s) => s.id));
  const brandById = new Map(brands.map((b) => [b.id, b]));
  const mobilesCat = categories.find((c) => c.slug === 'mobiles');
  if (!mobilesCat) throw new Error('mobiles category missing in DB');

  const pricesByVar = new Map<string, any[]>();
  for (const p of allPrices) {
    if (!activeStoreIds.has(p.store_id)) continue;
    if (!pricesByVar.has(p.variant_id)) pricesByVar.set(p.variant_id, []);
    pricesByVar.get(p.variant_id)!.push(p);
  }

  const varsByProd = new Map<string, any[]>();
  for (const v of allVars) {
    if ((pricesByVar.get(v.id)?.length || 0) === 0) continue;
    if (!varsByProd.has(v.product_id)) varsByProd.set(v.product_id, []);
    varsByProd.get(v.product_id)!.push(v);
  }

  function countMultiStoreMobiles(): { totalMobiles: number; multiStoreMobiles: number } {
    let total = 0;
    let multi = 0;
    for (const p of allProds) {
      if (!p.is_active || p.category_id !== mobilesCat.id) continue;
      const pVars = varsByProd.get(p.id) || [];
      if (pVars.length === 0) continue;
      total++;
      const sIds = new Set<string>();
      for (const v of pVars) {
        for (const pr of pricesByVar.get(v.id) || []) sIds.add(pr.store_id);
      }
      if (sIds.size >= 2) multi++;
    }
    return { totalMobiles: total, multiStoreMobiles: multi };
  }

  const baseline = countMultiStoreMobiles();
  console.log(`[Baseline BEFORE Phase 4] Active Mobiles=${baseline.totalMobiles}, Multi-Store Mobiles=${baseline.multiStoreMobiles}`);

  // ── Step 1: Reassign misclassified real smartphones to `mobiles` category ──
  const movedToMobiles: Array<{ id: string; name: string; oldCatId: string }> = [];
  for (const p of allProds) {
    if (p.category_id === mobilesCat.id) continue;
    const pVars = varsByProd.get(p.id) || [];
    if (pVars.length === 0) continue;
    const urls: string[] = [];
    let minP = Infinity;
    for (const v of pVars) {
      for (const pr of pricesByVar.get(v.id) || []) {
        if (pr.product_url) urls.push(pr.product_url);
        if (Number(pr.price) > 0 && Number(pr.price) < minP) minP = Number(pr.price);
      }
    }
    if (isRealSmartphone(p.name, urls, minP < Infinity ? minP : 0)) {
      movedToMobiles.push({ id: p.id, name: p.name, oldCatId: p.category_id });
      if (!DRY_RUN) {
        p.category_id = mobilesCat.id;
      }
    }
  }

  console.log(`[Step 1] Misclassified real smartphones detected to move -> mobiles: ${movedToMobiles.length}`);
  for (const m of movedToMobiles.slice(0, 15)) {
    console.log(`  + Move to Mobiles: "${m.name}"`);
  }
  if (!DRY_RUN && movedToMobiles.length > 0) {
    const moveIds = movedToMobiles.map((m) => m.id);
    for (let i = 0; i < moveIds.length; i += 200) {
      await supabase.from('products').update({ category_id: mobilesCat.id }).in('id', moveIds.slice(i, i + 200));
    }
  }

  // ── Step 2: Backfill null ram_gb / storage_gb on mobile variants using Phase 1 parser ──
  const mobileProds = allProds.filter((p) => {
    const willBeMobile = p.category_id === mobilesCat.id || movedToMobiles.some((m) => m.id === p.id);
    return willBeMobile && (varsByProd.get(p.id)?.length || 0) > 0;
  });

  let specsBackfilled = 0;
  for (const p of mobileProds) {
    const pVars = varsByProd.get(p.id) || [];
    for (const v of pVars) {
      const combined = `${p.name} ${v.name && v.name !== 'Default' ? v.name : ''}`;
      const pRam = extractRamFromTitle(combined);
      const pSto = extractStorageFromTitle(combined);
      const patch: Record<string, any> = {};
      if (v.ram_gb === null && pRam !== null) patch.ram_gb = pRam;
      if (v.storage_gb === null && pSto !== null) patch.storage_gb = pSto;
      if (Object.keys(patch).length > 0) {
        specsBackfilled++;
        v.ram_gb = patch.ram_gb ?? v.ram_gb;
        v.storage_gb = patch.storage_gb ?? v.storage_gb;
        if (!v.name || v.name === 'Default') {
          patch.name = buildVariantDisplayName(v.ram_gb, v.storage_gb, v.color);
          v.name = patch.name;
        }
        if (!DRY_RUN) {
          await supabase.from('product_variants').update(patch).eq('id', v.id);
        }
      }
    }
  }
  console.log(`[Step 2] Mobile variants with null RAM/Storage backfilled: ${specsBackfilled}`);

  // ── Step 3: Cross-Store Smartphone Merging ──
  interface PhoneEntry {
    product: any;
    variants: any[];
    ident: { brandKey: string; modelKey: string; modifiers: string[] };
    familyKey: string;
    tierKeys: Set<string>;
    storeIds: Set<string>;
    minPrice: number;
    maxPrice: number;
  }

  const phoneEntries: PhoneEntry[] = [];
  for (const p of mobileProds) {
    if (isNonPhoneAccessoryOrAppliance(p.name)) continue;
    const brandName = p.brand_id ? brandById.get(p.brand_id)?.name || null : null;
    const ident = extractCanonicalPhoneIdentity(p.name, brandName);
    if (!ident) continue;
    const pVars = varsByProd.get(p.id) || [];
    const tierKeys = new Set<string>();
    const storeIds = new Set<string>();
    let minP = Infinity;
    let maxP = 0;

    for (const v of pVars) {
      tierKeys.add(`${v.ram_gb ?? 'null'}::${v.storage_gb ?? 'null'}`);
      for (const pr of pricesByVar.get(v.id) || []) {
        storeIds.add(pr.store_id);
        const val = Number(pr.price);
        if (val > 0) {
          if (val < minP) minP = val;
          if (val > maxP) maxP = val;
        }
      }
    }
    phoneEntries.push({
      product: p,
      variants: pVars,
      ident,
      familyKey: `${ident.brandKey}::${ident.modelKey}::${ident.modifiers.join(',')}`,
      tierKeys,
      storeIds,
      minPrice: minP < Infinity ? minP : 0,
      maxPrice: maxP,
    });
  }

  // Group by familyKey to handle BOTH:
  //   - Multi-variant canonical phone hosts (Pass 1)
  //   - Exact (brand, normalized_base_phone_model, ramGb, storageGb) duplicate single-store cards (Pass 2)
  const byFamily = new Map<string, PhoneEntry[]>();
  for (const e of phoneEntries) {
    if (!byFamily.has(e.familyKey)) byFamily.set(e.familyKey, []);
    byFamily.get(e.familyKey)!.push(e);
  }

  interface MergeOperation {
    target: PhoneEntry;
    sources: Array<{ src: PhoneEntry; tierMatchOnly: boolean }>;
  }
  const mergeOps: MergeOperation[] = [];
  const consumedIds = new Set<string>();

  for (const group of byFamily.values()) {
    if (group.length < 2) continue;

    // Pass 1: Multi-variant canonical family host (e.g. Samsung Galaxy A07 holding 4/64, 4/128, 6/128)
    const multiVarHosts = group.filter((e) => e.tierKeys.size >= 2);
    if (multiVarHosts.length > 0) {
      multiVarHosts.sort((a, b) => b.tierKeys.size - a.tierKeys.size || b.storeIds.size - a.storeIds.size);
      const host = multiVarHosts[0];
      const attached: Array<{ src: PhoneEntry; tierMatchOnly: boolean }> = [];

      for (const cand of group) {
        if (cand.product.id === host.product.id || consumedIds.has(cand.product.id)) continue;
        if (isConflictingProductFamily(host.product.name, cand.product.name)) continue;

        // Every variant in cand must match an explicit (ram_gb, storage_gb) tier on host
        const allTiersExistOnHost = cand.variants.every((cv) =>
          host.variants.some(
            (hv) =>
              hv.storage_gb !== null &&
              hv.storage_gb === cv.storage_gb &&
              (hv.ram_gb === cv.ram_gb || (hv.ram_gb === null && cv.ram_gb === null))
          )
        );
        if (!allTiersExistOnHost) continue;

        // Price sanity check per matching variant
        let priceOk = true;
        for (const cv of cand.variants) {
          const hv = host.variants.find((h) => h.storage_gb === cv.storage_gb && h.ram_gb === cv.ram_gb);
          if (!hv) { priceOk = false; break; }
          const hPrice = Math.min(...(pricesByVar.get(hv.id) || []).map((pr) => Number(pr.price) || Infinity));
          const cPrice = Math.min(...(pricesByVar.get(cv.id) || []).map((pr) => Number(pr.price) || Infinity));
          if (hPrice < Infinity && cPrice < Infinity && Math.max(hPrice, cPrice) / Math.min(hPrice, cPrice) > 2.2) {
            priceOk = false;
            break;
          }
        }
        if (!priceOk) continue;

        attached.push({ src: cand, tierMatchOnly: true });
        consumedIds.add(cand.product.id);
      }

      if (attached.length > 0) {
        consumedIds.add(host.product.id);
        mergeOps.push({ target: host, sources: attached });
      }
    }

    // Pass 2: Remaining cards grouped strictly by (familyKey + exact single (ramGb, storageGb) tier)
    const remainingByTier = new Map<string, PhoneEntry[]>();
    for (const cand of group) {
      if (consumedIds.has(cand.product.id)) continue;
      if (cand.tierKeys.size !== 1) continue;
      const tKey = Array.from(cand.tierKeys)[0];
      // Require at least storage_gb OR explicit model match without conflicting storage
      if (!remainingByTier.has(tKey)) remainingByTier.set(tKey, []);
      remainingByTier.get(tKey)!.push(cand);
    }

    for (const tierGroup of remainingByTier.values()) {
      if (tierGroup.length < 2) continue;
      tierGroup.sort((a, b) => {
        const sDiff = b.storeIds.size - a.storeIds.size;
        if (sDiff !== 0) return sDiff;
        const imgDiff = (b.product.image_url ? 1 : 0) - (a.product.image_url ? 1 : 0);
        if (imgDiff !== 0) return imgDiff;
        return a.product.name.length - b.product.name.length; // prefer concise clean canonical names
      });

      const target = tierGroup[0];
      const compatibleSources: Array<{ src: PhoneEntry; tierMatchOnly: boolean }> = [];
      for (const cand of tierGroup.slice(1)) {
        if (consumedIds.has(cand.product.id)) continue;
        if (isConflictingProductFamily(target.product.name, cand.product.name)) continue;
        const minP = Math.min(target.minPrice || Infinity, cand.minPrice || Infinity);
        const maxP = Math.max(target.maxPrice || 0, cand.maxPrice || 0);
        if (minP < Infinity && maxP > 0 && maxP / minP > 2.2) continue;
        compatibleSources.push({ src: cand, tierMatchOnly: false });
        consumedIds.add(cand.product.id);
      }

      if (compatibleSources.length > 0) {
        consumedIds.add(target.product.id);
        mergeOps.push({ target, sources: compatibleSources });
      }
    }
  }

  let totalSourcesMerged = 0;
  let pricesMoved = 0;
  let dupOffersRemoved = 0;
  const deactVarIds: string[] = [];
  const deactProdIds: string[] = [];

  console.log(`[Step 3] Smartphone merge clusters identified: ${mergeOps.length}`);
  for (const op of mergeOps.slice(0, 25)) {
    console.log(
      `  * "${op.target.product.name}" <- [${op.sources.map((s) => `"${s.src.product.name}"`).join(', ')}]`
    );
  }
  for (const op of mergeOps.filter((o) => /a07|a08|note\s*14/i.test(o.target.product.name))) {
    console.log(
      `  [TARGET CHECK] "${op.target.product.name}" <- [${op.sources.map((s) => `"${s.src.product.name}"`).join(', ')}]`
    );
  }

  if (!DRY_RUN) {
    for (const op of mergeOps) {
      const targetProd = op.target.product;
      // Track offers per target variant
      const targetVarOffers = new Map<string, Map<string, any>>();
      for (const tv of op.target.variants) {
        const sMap = new Map<string, any>();
        for (const pr of pricesByVar.get(tv.id) || []) sMap.set(pr.store_id, pr);
        targetVarOffers.set(tv.id, sMap);
      }

      for (const { src } of op.sources) {
        totalSourcesMerged++;
        for (const sv of src.variants) {
          const destVar =
            op.target.variants.find((tv) => tv.ram_gb === sv.ram_gb && tv.storage_gb === sv.storage_gb) ||
            op.target.variants[0];
          if (!destVar) continue;

          const destMap = targetVarOffers.get(destVar.id)!;
          for (const pr of pricesByVar.get(sv.id) || []) {
            const existing = destMap.get(pr.store_id);
            if (!existing) {
              const { error: mvErr } = await supabase
                .from('prices')
                .update({ variant_id: destVar.id, updated_at: new Date().toISOString() })
                .eq('id', pr.id);
              if (!mvErr) {
                destMap.set(pr.store_id, { ...pr, variant_id: destVar.id });
                await safeMoveVariantRefs('price_history', sv.id, destVar.id, pr.store_id);
                await safeMoveVariantRefs('store_product_identifiers', sv.id, destVar.id, pr.store_id);
                pricesMoved++;
              }
            } else {
              if (isBetterOffer(pr, existing)) {
                await supabase
                  .from('prices')
                  .update({
                    price: pr.price,
                    original_price: pr.original_price,
                    discount_percent: pr.discount_percent,
                    in_stock: pr.in_stock,
                    product_url: pr.product_url,
                    last_scraped_at: pr.last_scraped_at,
                    updated_at: new Date().toISOString(),
                  })
                  .eq('id', existing.id);
                destMap.set(pr.store_id, { ...existing, ...pr });
              }
              await safeMoveVariantRefs('price_history', sv.id, destVar.id, pr.store_id);
              await safeMoveVariantRefs('store_product_identifiers', sv.id, destVar.id, pr.store_id);
              await supabase.from('prices').delete().eq('id', pr.id);
              dupOffersRemoved++;
            }
          }
          deactVarIds.push(sv.id);
          sv.is_active = false;
        }
        deactProdIds.push(src.product.id);
        src.product.is_active = false;
      }
    }

    for (let i = 0; i < deactVarIds.length; i += 200) {
      await supabase.from('product_variants').update({ is_active: false }).in('id', deactVarIds.slice(i, i + 200));
    }
    for (let i = 0; i < deactProdIds.length; i += 200) {
      await supabase.from('products').update({ is_active: false }).in('id', deactProdIds.slice(i, i + 200));
    }

    console.log('\nRefreshing product_search_summary materialized view...');
    const { error: refErr } = await supabase.rpc('refresh_product_search_summary');
    if (refErr) console.warn(`[WARN] refresh_product_search_summary: ${refErr.message}`);
  } else {
    totalSourcesMerged = mergeOps.reduce((sum, op) => sum + op.sources.length, 0);
  }

  // Re-count multi-store Mobiles accurately from DB after apply (or projected in dry-run)
  let afterMobilesTotal = baseline.totalMobiles;
  let afterMobilesMulti = baseline.multiStoreMobiles;
  if (!DRY_RUN) {
    const finalMobs = await fetchAll<any>(
      'product_search_summary',
      'product_id, category_slug, store_count',
      (q) => q.eq('category_slug', 'mobiles'),
      'product_id'
    );
    afterMobilesTotal = finalMobs.length;
    afterMobilesMulti = finalMobs.filter((m) => Number(m.store_count) >= 2).length;
  }

  const postGuard = await enforceDbStorageGuardrail(supabase, 'phase4-end', HARD_ABORT_MB);
  const report = {
    generatedAt: new Date().toISOString(),
    dryRun: DRY_RUN,
    movedToMobiles: movedToMobiles.length,
    specsBackfilled,
    mergeClusters: mergeOps.length,
    duplicateCardsMerged: totalSourcesMerged,
    pricesMoved,
    duplicateOffersRemoved: dupOffersRemoved,
    mobilesBefore: baseline.totalMobiles,
    multiStoreMobilesBefore: baseline.multiStoreMobiles,
    mobilesAfter: afterMobilesTotal,
    multiStoreMobilesAfter: afterMobilesMulti,
    dbMb: postGuard.databaseMb,
  };

  if (!DRY_RUN) {
    const outPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/10b-phase4-report.json');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  }

  console.log('\n=== Phase 4 Summary ===');
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error('[Phase 4 Fatal]', err);
  process.exit(1);
});
