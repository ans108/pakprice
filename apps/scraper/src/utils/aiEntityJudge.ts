/**
 * Increment 15 — Optional Free Gemini AI Semantic Entity Judge
 *
 * Verifies borderline cross-store candidate pairs (e.g. same brand + model code
 * with slightly different wording or 1.45x–1.85x price gap) in batches of 20.
 *
 * - When `process.env.GEMINI_API_KEY` is configured: calls Google AI Studio's
 *   free-tier Gemini model (`gemini-2.5-flash` by default), requesting strict
 *   JSON verdicts and caching results in `.crawl-state/ai-judge-cache.json`.
 * - When `GEMINI_API_KEY` is NOT configured: gracefully skips network calls and
 *   logs how many borderline pairs would benefit if enabled.
 */

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import axios from 'axios';

export type AiEntityVerdict =
  | 'SAME_PRODUCT_SAME_VARIANT'
  | 'SAME_PRODUCT_DIFF_VARIANT'
  | 'DIFFERENT_PRODUCT';

export interface BorderlinePairInput {
  id: string;
  titleA: string;
  priceA: number | null;
  storeA: string;
  titleB: string;
  priceB: number | null;
  storeB: string;
  categoryFamily: string;
}

export interface AiJudgeVerdictEntry {
  verdict: AiEntityVerdict;
  reason: string;
  judgedAt: string;
  model: string;
}

export interface AiJudgeBatchResult {
  skipped: boolean;
  borderlineCount: number;
  cachedHits: number;
  newlyJudged: number;
  verdicts: Map<string, AiJudgeVerdictEntry>;
}

const CACHE_FILE = path.resolve(process.cwd(), 'apps/scraper/.crawl-state/ai-judge-cache.json');
const BATCH_SIZE = 20;

function computePairHash(pair: BorderlinePairInput): string {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  const [first, second] = [norm(pair.titleA), norm(pair.titleB)].sort();
  return crypto
    .createHash('sha256')
    .update(`${pair.categoryFamily}|${first}|${second}`)
    .digest('hex')
    .slice(0, 24);
}

function loadCache(): Record<string, AiJudgeVerdictEntry> {
  try {
    if (!fs.existsSync(CACHE_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveCache(cache: Record<string, AiJudgeVerdictEntry>): void {
  try {
    fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2), 'utf8');
  } catch (err: any) {
    console.warn(`[AI Judge] Failed saving cache: ${err?.message || err}`);
  }
}

export async function judgeBorderlinePairs(
  pairs: BorderlinePairInput[]
): Promise<AiJudgeBatchResult> {
  const verdicts = new Map<string, AiJudgeVerdictEntry>();
  if (pairs.length === 0) {
    return { skipped: true, borderlineCount: 0, cachedHits: 0, newlyJudged: 0, verdicts };
  }

  const cache = loadCache();
  const uncached: Array<{ pair: BorderlinePairInput; hash: string }> = [];
  let cachedHits = 0;

  for (const pair of pairs) {
    const hash = computePairHash(pair);
    const hit = cache[hash];
    if (hit) {
      verdicts.set(pair.id, hit);
      cachedHits++;
    } else {
      uncached.push({ pair, hash });
    }
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    if (uncached.length > 0) {
      console.log(
        `[AI Judge] GEMINI_API_KEY not configured — using deterministic semanticNormalize + identityGate rules (${uncached.length} borderline pairs could additionally be reviewed if GEMINI_API_KEY is added; ${cachedHits} cache hits).`
      );
    }
    return {
      skipped: true,
      borderlineCount: pairs.length,
      cachedHits,
      newlyJudged: 0,
      verdicts,
    };
  }

  const model = (process.env.GEMINI_MODEL || 'gemini-flash-lite-latest').trim();
  let newlyJudged = 0;
  let activeModel = model;
  const fallbackModels = ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-flash-latest'].filter((m) => m !== model);

  for (let i = 0; i < uncached.length; i += BATCH_SIZE) {
    const slice = uncached.slice(i, i + BATCH_SIZE);
    const payloadPairs = slice.map((s, idx) => ({
      idx,
      category: s.pair.categoryFamily,
      a: { title: s.pair.titleA, store: s.pair.storeA, pricePkr: s.pair.priceA },
      b: { title: s.pair.titleB, store: s.pair.storeB, pricePkr: s.pair.priceB },
    }));

    const prompt = [
      'You are an expert e-commerce entity resolution judge for Pakistani retail products.',
      'For each numbered pair (a vs b), decide whether they represent:',
      '- SAME_PRODUCT_SAME_VARIANT: exact same brand, model, capacity/GPU/CPU/PTA/tier, safe to combine prices',
      '- SAME_PRODUCT_DIFF_VARIANT: same product family but different storage/RAM/capacity/color/PTA variant',
      '- DIFFERENT_PRODUCT: different model number, tier (Pro/Plus/Ultra/ANC/5G), GPU/CPU, or accessory vs main item',
      'Respond strictly as a JSON array of objects: [{"idx":0,"verdict":"...","reason":"<=12 words"}]',
      JSON.stringify(payloadPairs),
    ].join('\n');

    let parsed: Array<{ idx: number; verdict: AiEntityVerdict; reason: string }> | null = null;
    for (const candidateModel of [activeModel, ...fallbackModels.filter((m) => m !== activeModel)]) {
      try {
        const res = await axios.post(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0 },
          },
          { timeout: 45000 }
        );
        const rawText = res.data?.candidates?.[0]?.content?.parts?.[0]?.text || '[]';
        parsed = JSON.parse(rawText);
        activeModel = candidateModel;
        break;
      } catch (err: any) {
        const status = err?.response?.status;
        if ((status === 404 || status === 503 || status === 429) && candidateModel !== fallbackModels[fallbackModels.length - 1]) {
          continue;
        }
        console.warn(`[AI Judge] Batch ${i / BATCH_SIZE + 1} (${candidateModel}) failed (${status ?? ''} ${err?.response?.data?.error?.message || err?.message || err}); falling back to deterministic rules.`);
        break;
      }
    }

    if (!parsed) continue;
    const now = new Date().toISOString();
    for (const row of parsed) {
      const target = slice[row.idx];
      if (!target) continue;
      if (
        row.verdict !== 'SAME_PRODUCT_SAME_VARIANT' &&
        row.verdict !== 'SAME_PRODUCT_DIFF_VARIANT' &&
        row.verdict !== 'DIFFERENT_PRODUCT'
      ) {
        continue;
      }
      const entry: AiJudgeVerdictEntry = {
        verdict: row.verdict,
        reason: String(row.reason || '').slice(0, 120),
        judgedAt: now,
        model: activeModel,
      };
      cache[target.hash] = entry;
      verdicts.set(target.pair.id, entry);
      newlyJudged++;
    }
    // Persist cache after each batch so interrupted runs never re-spend free quota
    saveCache(cache);
  }

  return {
    skipped: false,
    borderlineCount: pairs.length,
    cachedHits,
    newlyJudged,
    verdicts,
  };
}
