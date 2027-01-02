/**
 * Gemini Flash AI TV Series Classifier & Consolidation Runner.
 *
 * Processes remaining active TV products that deterministic parseTvIdentity() left ungrouped
 * or single-product, grouped by brand in compact batches of 30 titles+URLs, requesting strict
 * structured JSON output:
 *   { id, canonicalSeries, screenSizeInches, panelType, confidence }
 *
 * Hard Safety Gates:
 *   - confidence >= 0.90
 *   - canonicalSeries non-null valid series code (no generic TV/4K/SMART words)
 *   - screenSizeInches in VALID_TV_SIZES and strictly agrees with listing if detectable
 *   - Zero PRO/PLUS/MAX/ULTRA tier conflation
 *   - Zero M2 / Mark 2 / II generation conflation (e.g. Sony K55XR80M2 != XR80)
 *   - Zero URL size or series conflict
 *   - Reuses applyConsolidationPlan() from consolidate-tv-variants.ts for safe DB writes
 *
 * Usage:
 *   npx tsx apps/scraper/src/scripts/classify-tv-series-ai.ts --dry-run
 *   npx tsx apps/scraper/src/scripts/classify-tv-series-ai.ts --apply
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import axios from 'axios';
import {
  VALID_TV_SIZES,
  extractTvGenerationSuffix,
  parseTvIdentity,
  pickMajorityPanelType,
} from '@pakprice/shared';
import { createBulkSupabaseClient } from '../utils/bulkRefreshHelpers';
import {
  applyConsolidationPlan,
  buildConsolidationPlan,
  loadActiveTvProducts,
  type ConsolidationBucket,
  type SizeBucket,
  type TvProductRow,
} from './consolidate-tv-variants';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

const CACHE_FILE = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/tv-series-ai-cache.json');
const BATCH_SIZE = 30;
const MIN_CONFIDENCE = 0.90;
const VALID_PANEL_TYPES = new Set(['QLED', 'OLED', 'Mini LED', 'LED', 'DLED', 'UHD']);
const GENERIC_SERIES_WORDS = new Set([
  'TV', 'SMART', 'LED', 'QLED', 'OLED', 'DLED', 'UHD', 'FHD', 'HD', '4K', '8K', '2K',
  'GOOGLE', 'ANDROID', 'WEBOS', 'TIZEN', 'SERIES', 'MINI', 'NONE', 'NULL', 'UNKNOWN',
]);

interface AiTvClassification {
  canonicalSeries: string | null;
  screenSizeInches: number | null;
  panelType: 'QLED' | 'OLED' | 'Mini LED' | 'LED' | 'DLED' | 'UHD' | null;
  confidence: number;
  cachedAt: string;
  model: string;
}

function hashProductInput(p: TvProductRow): string {
  const urls = p.variants.flatMap((v) => v.prices).map((pr) => pr.product_url || '').sort().join('|');
  return crypto
    .createHash('sha256')
    .update(`${p.brand_name || ''}|${p.name}|${urls}`)
    .digest('hex')
    .slice(0, 24);
}

function loadCache(): Record<string, AiTvClassification> {
  try {
    if (!fs.existsSync(CACHE_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveCache(cache: Record<string, AiTvClassification>): void {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch (err: any) {
    console.warn(`[TV AI] Cache save warning: ${err?.message || err}`);
  }
}

function hasTierKeyword(text: string): string | null {
  const m = text.match(/\b(PRO|PLUS|MAX|ULTRA)\b/i);
  if (!m?.[1]) return null;
  const idx = m.index ?? 0;
  const before = text.slice(0, idx);
  if (/\b(?:aipq|tsr|dolby|hdr|audio|picture|sound)\s*$/i.test(before)) return null;
  return m[1].toUpperCase();
}

function isValidSeriesCode(code: string | null): code is string {
  if (!code) return false;
  const upper = code.trim().toUpperCase();
  if (upper.length < 2 || upper.length > 20) return false;
  if (GENERIC_SERIES_WORDS.has(upper)) return false;
  // Must contain at least one letter and one digit (e.g. S80E, C655, DU7000, K85, S800 PRO)
  return /[A-Z]/.test(upper) && /\d/.test(upper);
}

async function classifyBatchWithGemini(
  brand: string,
  items: TvProductRow[],
  apiKey: string
): Promise<Map<string, AiTvClassification>> {
  const preferredModel = (process.env.GEMINI_MODEL || 'gemini-flash-lite-latest').trim();
  const candidates = [
    preferredModel,
    ...['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-flash-latest'].filter((m) => m !== preferredModel),
  ];

  const payload = items.map((p, idx) => ({
    idx,
    title: p.name,
    urls: Array.from(
      new Set(p.variants.flatMap((v) => v.prices).map((pr) => pr.product_url).filter(Boolean))
    ).slice(0, 3),
  }));

  const prompt = [
    `You are a strict TV catalog normalizer for Pakistani retail (${brand} TVs).`,
    'For each TV listing below, return its canonical parent TV series code, exact screen size in inches, panel type, and confidence.',
    'Rules:',
    '- canonicalSeries: Strip leading screen-size digits and resolution-only suffixes (e.g. Haier H32S80EFX / H43S80EUX / H75S80EUX -> "S80E"; Haier H40K85FX / H40K85FUX -> "K85"; TCL 43S59K -> "S59K"; Samsung UA43DU7000 -> "DU7000").',
    '- NEVER merge distinct series or tiers (S80E != S80G != S800; keep "PRO" inside canonicalSeries like "S800 PRO" so PRO stays separate from non-PRO; keep generation suffixes like "M2" / "Mark 2" / "II" inside canonicalSeries like "XR80M2" so Bravia 8 II stays separate from XR80; keep sub-brand "iFFALCON" like "iFFALCON S55A").',
    '- Return canonicalSeries: null if the product is generic/standalone/ambiguous or an accessory.',
    '- screenSizeInches: Exact integer screen diagonal (e.g. 32, 40, 43, 50, 55, 65, 75, 85), or null if undetectable.',
    '- panelType: One of "QLED", "OLED", "Mini LED", "LED", "DLED", "UHD", or null.',
    '- confidence: Number between 0.0 and 1.0.',
    'Respond strictly as a JSON array:',
    '[{"idx":0,"canonicalSeries":"S80E","screenSizeInches":43,"panelType":"QLED","confidence":0.96}]',
    JSON.stringify(payload),
  ].join('\n');

  const out = new Map<string, AiTvClassification>();
  let rawParsed: any[] | null = null;
  let usedModel = preferredModel;

  for (const model of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              responseMimeType: 'application/json',
              temperature: 0,
            },
          },
          { timeout: 45000 }
        );
        const text = res.data?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
        const parsed = JSON.parse(text);
        if (Array.isArray(parsed)) {
          rawParsed = parsed;
          usedModel = model;
          break;
        }
      } catch (err: any) {
        const status = err?.response?.status;
        console.warn(`[TV AI] Model ${model} (attempt ${attempt + 1}) failed for ${brand} batch: ${status || err?.message}`);
        if ((status === 429 || status === 503) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 2500));
          continue;
        }
        break;
      }
    }
    if (rawParsed) break;
  }

  if (!rawParsed) return out;
  const nowIso = new Date().toISOString();

  for (const entry of rawParsed) {
    const idx = Number(entry?.idx);
    if (!Number.isInteger(idx) || idx < 0 || idx >= items.length) continue;
    const prod = items[idx];

    const seriesRaw = typeof entry?.canonicalSeries === 'string' ? entry.canonicalSeries.trim().toUpperCase() : null;
    const sizeRaw = typeof entry?.screenSizeInches === 'number' && Number.isInteger(entry.screenSizeInches)
      ? entry.screenSizeInches
      : null;
    const panelRaw = typeof entry?.panelType === 'string' && VALID_PANEL_TYPES.has(entry.panelType.trim())
      ? (entry.panelType.trim() as AiTvClassification['panelType'])
      : null;
    const conf = typeof entry?.confidence === 'number' && Number.isFinite(entry.confidence)
      ? Math.max(0, Math.min(1, entry.confidence))
      : 0;

    out.set(prod.id, {
      canonicalSeries: seriesRaw,
      screenSizeInches: sizeRaw,
      panelType: panelRaw,
      confidence: conf,
      cachedAt: nowIso,
      model: usedModel,
    });
  }

  return out;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const dryRun = !apply;
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is required for classify-tv-series-ai.ts');
  }

  const supabase = createBulkSupabaseClient();
  console.log(`=== TV Series Consolidation (Deterministic + Gemini Flash AI) | mode=${dryRun ? 'DRY-RUN' : 'APPLY'} ===`);

  const tvProducts = await loadActiveTvProducts(supabase);
  const detPlan = buildConsolidationPlan(tvProducts);

  console.log(
    '[Stage 1 — Deterministic]',
    JSON.stringify({
      totalActiveTvProductsBefore: detPlan.totalBefore,
      afterDeterministic: detPlan.totalAfter,
      deterministicSeriesBuckets: detPlan.seriesConsolidated,
      deterministicMergedAway: detPlan.productsMergedAway,
      panelTitleFixes: detPlan.panelFixesOnly.length,
    })
  );

  // Track products already grouped by deterministic multi-product buckets
  const detGroupedIds = new Set<string>();
  const detParentByKey = new Map<string, TvProductRow>();
  for (const b of detPlan.actionableBuckets) {
    detParentByKey.set(b.parentGroupKey, b.canonicalProduct);
    for (const p of b.sourceProducts) detGroupedIds.add(p.id);
  }
  for (const p of detPlan.singletonWithSeries) {
    if (p.tvId.parentGroupKey) detParentByKey.set(p.tvId.parentGroupKey, p);
  }

  // Stage 2: Feed remaining non-accessory TVs (singletonWithSeries + skippedNoSeries) grouped by brand to Gemini Flash
  const aiCandidates = [...detPlan.singletonWithSeries, ...detPlan.skippedNoSeries].filter(
    (p) => !detGroupedIds.has(p.id) && p.brand_name && p.variants.every((v) => v.prices.length > 0)
  );
  // Skip already-consolidated multi-variant parents from being re-grouped as singletons
  const ungroupedCandidates = aiCandidates.filter((p) => p.variants.length <= 1);

  console.log(`[Stage 2 — AI Candidates] ${ungroupedCandidates.length} remaining single-variant TV products across brands`);

  const byBrand = new Map<string, TvProductRow[]>();
  for (const p of ungroupedCandidates) {
    const b = p.brand_name!.trim();
    const list = byBrand.get(b) || [];
    list.push(p);
    byBrand.set(b, list);
  }

  const cache = loadCache();
  let cacheHits = 0;
  let newlyClassified = 0;
  const aiResults = new Map<string, AiTvClassification>();

  for (const [brand, brandProds] of byBrand.entries()) {
    const uncached: TvProductRow[] = [];
    for (const p of brandProds) {
      const h = hashProductInput(p);
      if (cache[h]) {
        aiResults.set(p.id, cache[h]);
        cacheHits++;
      } else {
        uncached.push(p);
      }
    }

    for (let i = 0; i < uncached.length; i += BATCH_SIZE) {
      const slice = uncached.slice(i, i + BATCH_SIZE);
      const batchRes = await classifyBatchWithGemini(brand, slice, apiKey);
      for (const p of slice) {
        const entry = batchRes.get(p.id);
        if (entry) {
          cache[hashProductInput(p)] = entry;
          aiResults.set(p.id, entry);
          newlyClassified++;
        }
      }
      saveCache(cache);
      if (i + BATCH_SIZE < uncached.length) {
        await new Promise((r) => setTimeout(r, 1200));
      }
    }
    if (uncached.length > 0) {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }

  console.log(`[Stage 2 — Gemini Flash] cacheHits=${cacheHits}, newlyClassified=${newlyClassified}`);

  // Safety Gate on AI classifications
  const aiGroups = new Map<string, Array<{ prod: TvProductRow; ai: AiTvClassification; size: number }>>();
  let rejectedLowConf = 0;
  let rejectedInvalidSeries = 0;
  let rejectedSizeMismatch = 0;
  let rejectedTierConflict = 0;
  let rejectedGenerationConflict = 0;

  for (const p of ungroupedCandidates) {
    const ai = aiResults.get(p.id);
    if (!ai) continue;
    if (ai.confidence < MIN_CONFIDENCE) {
      rejectedLowConf++;
      continue;
    }
    if (!isValidSeriesCode(ai.canonicalSeries)) {
      rejectedInvalidSeries++;
      continue;
    }
    const size = ai.screenSizeInches;
    if (size === null || !VALID_TV_SIZES.has(size)) {
      rejectedSizeMismatch++;
      continue;
    }
    // Strict size agreement against deterministic extraction
    const detCheck = parseTvIdentity(p.name, p.brand_name, p.variants[0]?.prices[0]?.product_url || null);
    if (detCheck.screenSizeInches !== null && detCheck.screenSizeInches !== size) {
      rejectedSizeMismatch++;
      continue;
    }
    // Strict PRO/PLUS/MAX/ULTRA tier consistency
    const titleTier = hasTierKeyword(p.name);
    const aiHasTier = /\b(PRO|PLUS|MAX|ULTRA)\b/i.test(ai.canonicalSeries);
    if (titleTier && !ai.canonicalSeries.includes(titleTier)) {
      rejectedTierConflict++;
      continue;
    }
    if (!titleTier && aiHasTier) {
      rejectedTierConflict++;
      continue;
    }
    // Strict M2 / Mark 2 / II generation consistency (e.g. Sony K55XR80M2 != Sony XR80)
    const offerUrlsText = p.variants
      .flatMap((v) => v.prices)
      .map((pr) => pr.product_url || '')
      .join(' ')
      .replace(/[-_/]+/g, ' ');
    const titleGen = extractTvGenerationSuffix(`${p.name} ${offerUrlsText}`);
    const aiGen = extractTvGenerationSuffix(ai.canonicalSeries);
    if (titleGen !== aiGen) {
      rejectedGenerationConflict++;
      continue;
    }

    const brandKey = (p.brand_name || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
    const seriesKey = ai.canonicalSeries.toLowerCase().replace(/\s+/g, '-');
    const groupKey = `${brandKey}||${seriesKey}`;
    const list = aiGroups.get(groupKey) || [];
    list.push({ prod: p, ai, size });
    aiGroups.set(groupKey, list);
  }

  // Only propose AI merges when >= 2 products share a group OR a product joins an existing deterministic parent
  const aiBuckets: ConsolidationBucket[] = [];
  let aiProductsMergedAway = 0;
  const detBucketByKey = new Map(detPlan.actionableBuckets.map((b) => [b.parentGroupKey, b]));

  for (const [groupKey, members] of aiGroups.entries()) {
    const existingDetBucket = detBucketByKey.get(groupKey);
    const existingDetParent = detParentByKey.get(groupKey);
    const alreadyInDet = members.every((m) => m.prod.id === existingDetParent?.id);
    if (alreadyInDet) continue;
    if (!existingDetBucket && !existingDetParent && members.length < 2) continue;

    // Combine with existing deterministic parent if present
    const combinedProducts: TvProductRow[] = [];
    const seenIds = new Set<string>();
    if (existingDetBucket) {
      for (const sp of existingDetBucket.sourceProducts) {
        if (!seenIds.has(sp.id)) { seenIds.add(sp.id); combinedProducts.push(sp); }
      }
    } else if (existingDetParent) {
      seenIds.add(existingDetParent.id);
      combinedProducts.push(existingDetParent);
    }
    let addedCount = 0;
    for (const m of members) {
      if (!seenIds.has(m.prod.id)) {
        seenIds.add(m.prod.id);
        combinedProducts.push(m.prod);
        addedCount++;
      }
    }
    if (addedCount === 0 || combinedProducts.length < 2) continue;

    const canonicalProduct = existingDetBucket?.canonicalProduct || existingDetParent || combinedProducts[0];
    const seriesCode = members[0].ai.canonicalSeries!;
    const panelVotes = [
      ...members.map((m) => m.ai.panelType),
      ...combinedProducts.map((p) => p.tvId.panelType),
    ];
    const majorityPanel = pickMajorityPanelType(panelVotes);
    const parentTitle = [canonicalProduct.brand_name, seriesCode, majorityPanel, 'Smart TV']
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    const bySize = new Map<number, SizeBucket>();
    if (existingDetBucket) {
      for (const [sz, sb] of existingDetBucket.bySize.entries()) {
        bySize.set(sz, { ...sb, offers: [...sb.offers] });
      }
    } else if (existingDetParent) {
      for (const v of existingDetParent.variants) {
        const sz = v.sizeInches ?? existingDetParent.tvId.screenSizeInches;
        if (sz === null) continue;
        const existingSz = bySize.get(sz) || {
          screenSizeInches: sz,
          variantLabel: `${sz}"`,
          canonicalModelCode: `${sz}${seriesCode.replace(/\s+/g, '-')}`,
          offers: [],
          duplicateStoreConflicts: 0,
        };
        for (const offer of v.prices) {
          existingSz.offers.push({ offer, sourceProductName: existingDetParent.name, sourceProductSlug: existingDetParent.slug });
        }
        bySize.set(sz, existingSz);
      }
    }

    for (const m of members) {
      if (m.prod.id === existingDetParent?.id) continue;
      const sb = bySize.get(m.size) || {
        screenSizeInches: m.size,
        variantLabel: `${m.size}"`,
        canonicalModelCode: `${m.size}${seriesCode.replace(/\s+/g, '-')}`,
        offers: [],
        duplicateStoreConflicts: 0,
      };
      for (const v of m.prod.variants) {
        for (const offer of v.prices) {
          sb.offers.push({ offer, sourceProductName: m.prod.name, sourceProductSlug: m.prod.slug });
        }
      }
      bySize.set(m.size, sb);
    }

    aiProductsMergedAway += existingDetBucket
      ? addedCount
      : combinedProducts.length - 1;

    aiBuckets.push({
      parentGroupKey: groupKey,
      parentTitle,
      panelType: majorityPanel,
      canonicalProduct,
      sourceProducts: combinedProducts,
      bySize,
    });
  }

  console.log('\n=== COMBINED DRY-RUN SUMMARY (DETERMINISTIC + GEMINI FLASH AI) ===');
  console.log(
    JSON.stringify(
      {
        mode: dryRun ? 'dry-run' : 'apply',
        totalActiveTvProductsBefore: detPlan.totalBefore,
        afterDeterministicOnly: detPlan.totalAfter,
        afterDeterministicPlusAi: detPlan.totalAfter - aiProductsMergedAway,
        deterministicSeriesBuckets: detPlan.seriesConsolidated,
        deterministicMergedAway: detPlan.productsMergedAway,
        aiSeriesBuckets: aiBuckets.length,
        aiAdditionalProductsMergedAway: aiProductsMergedAway,
        panelTitleFixes: detPlan.panelFixesOnly.length,
        aiSafetyRejections: {
          lowConfidence: rejectedLowConf,
          invalidSeries: rejectedInvalidSeries,
          sizeMismatch: rejectedSizeMismatch,
          tierConflict: rejectedTierConflict,
          generationConflict: rejectedGenerationConflict,
        },
      },
      null,
      2
    )
  );

  // Sample AI-discovered merges for human review
  console.log('\n--- Sample AI-Discovered TV Merges (up to 15) ---');
  for (const b of aiBuckets.slice(0, 15)) {
    const sizes = Array.from(b.bySize.keys()).sort((a, b) => a - b).map((s) => `${s}"`).join(' | ');
    console.log(`  ${b.parentTitle} (${b.sourceProducts.length} products -> 1 parent) : [${sizes}]`);
    for (const sp of b.sourceProducts.slice(0, 4)) {
      const conf = aiResults.get(sp.id)?.confidence;
      console.log(`    - "${sp.name}"${conf !== undefined ? ` (conf=${conf.toFixed(2)})` : ' (det parent)'}`);
    }
  }

  if (apply) {
    // Merge deterministic buckets overridden by AI buckets (no double-processing)
    const aiKeys = new Set(aiBuckets.map((b) => b.parentGroupKey));
    const finalBuckets = [
      ...detPlan.actionableBuckets.filter((b) => !aiKeys.has(b.parentGroupKey)),
      ...aiBuckets,
    ];
    await applyConsolidationPlan(supabase, finalBuckets, detPlan.panelFixesOnly);
  } else {
    console.log('\n[DRY-RUN] Zero database changes made. Review above before running with --apply.');
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('[TV AI Classifier] Fatal error:', err?.message || err);
      process.exit(1);
    });
}
