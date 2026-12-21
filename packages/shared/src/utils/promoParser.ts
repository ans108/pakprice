/**
 * Increment 13 — Pure Zero-Fabrication Promo Code & Bank Offer Parser
 *
 * Extracts ONLY verbatim, publicly published promo codes and Pakistani bank
 * card discounts/cashbacks from live store HTTP 200 HTML/banner text.
 * Never fabricates codes, percentages, or expiry dates.
 */

export interface ParsedPromoCode {
  storeSlug: string;
  code: string;
  description: string;
  discountType: 'percent' | 'fixed';
  discountValue: number;
  minOrder: number | null;
  sourceUrl: string;
  offerHash: string;
}

export interface ParsedBankOffer {
  storeSlug: string;
  bankName: string;
  cardType: string | null;
  discountPercent: number | null;
  cashbackPercent: number | null;
  description: string;
  sourceUrl: string;
  offerHash: string;
}

export const KNOWN_PK_BANKS: ReadonlyArray<{ name: string; pattern: RegExp }> = [
  { name: 'HBL', pattern: /\b(?:HBL|Habib\s+Bank(?:\s+Limited)?)\b/i },
  { name: 'UBL', pattern: /\b(?:UBL|United\s+Bank(?:\s+Limited)?)\b/i },
  { name: 'MCB', pattern: /\bMCB(?:\s+Bank)?\b/i },
  { name: 'Meezan Bank', pattern: /\bMeezan(?:\s+Bank)?\b/i },
  { name: 'Bank Alfalah', pattern: /\b(?:Bank\s+Alfalah|Alfalah|Alfa\s+Card)\b/i },
  { name: 'Standard Chartered', pattern: /\b(?:Standard\s+Chartered|SCB)\b/i },
  { name: 'Faysal Bank', pattern: /\bFaysal(?:\s+Bank)?\b/i },
  { name: 'Askari Bank', pattern: /\bAskari(?:\s+Bank)?\b/i },
  { name: 'Allied Bank', pattern: /\b(?:Allied\s+Bank|ABL)\b/i },
  { name: 'Bank of Punjab', pattern: /\b(?:Bank\s+of\s+Punjab|BOP)\b/i },
  { name: 'HabibMetro', pattern: /\bHabib\s*Metro\b/i },
  { name: 'JazzCash', pattern: /\bJazz\s*Cash\b/i },
  { name: 'EasyPaisa', pattern: /\bEasy\s*Paisa\b/i },
  { name: 'SadaPay', pattern: /\bSada\s*Pay\b/i },
  { name: 'NayaPay', pattern: /\bNaya\s*Pay\b/i },
];

const STOP_CODES = new Set([
  'HERE', 'NOW', 'FREE', 'ORDER', 'ORDERS', 'CHECKOUT', 'ONLINE', 'TODAY', 'MORE',
  'VIEW', 'SHOP', 'HOME', 'NULL', 'TRUE', 'FALSE', 'CODE', 'CODES', 'PROMO', 'COUPON',
  'DISCOUNT', 'OFFER', 'OFFERS', 'VALID', 'ONLY', 'SAVE', 'EXTRA', 'APPLY', 'ENTER',
  'COPY', 'CLICK', 'SALE', 'DEAL', 'DEALS', 'CARD', 'CARDS', 'BANK', 'NONE', 'AUTO',
  'HTTP', 'HTTPS', 'HTML', 'JSON', 'TEXT', 'UTF8', 'WILL', 'WITH', 'YOUR', 'FROM',
  'THIS', 'THAT', 'WHEN', 'HAVE', 'MORE', 'GET', 'FOR', 'AND', 'THE', 'OFF', 'PKR',
]);

/**
 * Pure deterministic browser-safe hash (two 32-bit FNV-1a lanes -> 16 hex chars).
 */
export function computeOfferHash(parts: ReadonlyArray<string | number | null | undefined>): string {
  const input = parts.map((p) => String(p ?? '').trim().toLowerCase()).join('|');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + (i << 1);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

/**
 * Strip <script>, <style>, <noscript>, SVG, and HTML tags into readable plain segments.
 */
export function extractVisibleTextSegments(html: string): string[] {
  if (!html) return [];
  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/td|\/section|\/article|\/span)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&rsquo;|&lsquo;|&#39;/gi, "'")
    .replace(/&quot;/gi, '"');

  return cleaned
    .split(/\n+|[|•]+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 10 && s.length <= 360);
}

/**
 * Extract verbatim promo codes ONLY when explicitly introduced as a code
 * (e.g. "Use code EID10 for 10% off") AND accompanied by an explicit % or PKR discount.
 */
export function extractPromoCodesFromText(
  segments: string[],
  storeSlug: string,
  sourceUrl: string
): ParsedPromoCode[] {
  const results = new Map<string, ParsedPromoCode>();

  for (const seg of segments) {
    // Require explicit cue phrase right before the candidate uppercase code
    const codeMatch = seg.match(
      /\b(?:use|apply|enter)\s+(?:promo\s+|coupon\s+|voucher\s+|discount\s+)?code\s*[:\-]?\s*["'`]?([A-Z0-9][A-Z0-9_-]{3,19})["'`]?/i
    ) || seg.match(
      /\b(?:promo|coupon|voucher|discount)\s+code\s*[:\-]\s*["'`]?([A-Z0-9][A-Z0-9_-]{3,19})["'`]?/i
    );
    if (!codeMatch) continue;

    const rawCode = codeMatch[1].trim();
    const upper = rawCode.toUpperCase();
    // Reject purely lowercase prose words, stop words, or code lacking uppercase letters/digits
    if (STOP_CODES.has(upper)) continue;
    if (!/[A-Z]/.test(upper)) continue;
    if (!/^[A-Z0-9][A-Z0-9_-]{3,19}$/.test(upper)) continue;
    // Must either match original uppercase OR contain a digit (e.g. "SAVE10", "EID500")
    if (rawCode !== upper && !/\d/.test(rawCode)) continue;

    let discountType: 'percent' | 'fixed' | null = null;
    let discountValue: number | null = null;

    const pctMatch = seg.match(/\b(\d{1,2})\s*%\s*(?:off|discount|instant\s*off|extra\s*off)\b/i);
    const rsMatch = seg.match(/\b(?:rs\.?|pkr)\s*([\d,]{3,6})\s*(?:off|discount|instant\s*off)\b/i);
    if (pctMatch) {
      const v = parseInt(pctMatch[1], 10);
      if (v >= 2 && v <= 60) {
        discountType = 'percent';
        discountValue = v;
      }
    } else if (rsMatch) {
      const v = parseInt(rsMatch[1].replace(/,/g, ''), 10);
      if (v >= 100 && v <= 50000) {
        discountType = 'fixed';
        discountValue = v;
      }
    }

    if (!discountType || !discountValue) continue;

    const minMatch = seg.match(/\b(?:min(?:imum)?(?:\s+order|\s+spend|\s+purchase)?|above|orders?\s+above)\s*(?:of\s*)?(?:rs\.?|pkr)\s*([\d,]{3,7})\b/i);
    const minOrder = minMatch ? parseInt(minMatch[1].replace(/,/g, ''), 10) : null;

    const hash = computeOfferHash(['coupon', storeSlug, upper, discountType, discountValue]);
    if (!results.has(hash)) {
      results.set(hash, {
        storeSlug,
        code: upper,
        description: seg.slice(0, 220),
        discountType,
        discountValue,
        minOrder: minOrder && Number.isFinite(minOrder) ? minOrder : null,
        sourceUrl,
        offerHash: hash,
      });
    }
  }

  return Array.from(results.values());
}

/**
 * Extract verbatim Pakistani bank / wallet card offers ONLY when a recognized
 * bank name and an explicit % discount or % cashback appear in the same visible line.
 */
export function extractBankOffersFromText(
  segments: string[],
  storeSlug: string,
  sourceUrl: string
): ParsedBankOffer[] {
  const results = new Map<string, ParsedBankOffer>();

  for (const seg of segments) {
    // Reject obvious "0% markup" installment notices without an actual discount/cashback
    const hasRealPct = /\b(\d{1,2})\s*%\s*(?:instant\s+)?(?:off|discount|cashback|cash\s*back|savings?)\b/i.exec(seg);
    if (!hasRealPct) continue;

    const pctVal = parseInt(hasRealPct[1], 10);
    if (!Number.isFinite(pctVal) || pctVal < 1 || pctVal > 50) continue;

    const isCashback = /cash\s*back/i.test(hasRealPct[0]);
    let cardType: string | null = null;
    if (/\bcredit\s*(?:&|and|\/)\s*debit\b/i.test(seg) || /\bdebit\s*(?:&|and|\/)\s*credit\b/i.test(seg)) {
      cardType = 'Credit & Debit';
    } else if (/\bcredit\s*cards?\b/i.test(seg)) {
      cardType = 'Credit Card';
    } else if (/\bdebit\s*cards?\b/i.test(seg)) {
      cardType = 'Debit Card';
    } else if (/\bmastercard\b/i.test(seg)) {
      cardType = 'Mastercard';
    } else if (/\bvisa\b/i.test(seg)) {
      cardType = 'Visa';
    }

    for (const bank of KNOWN_PK_BANKS) {
      if (!bank.pattern.test(seg)) continue;
      const hash = computeOfferHash([
        'bank',
        storeSlug,
        bank.name,
        isCashback ? 'cb' : 'disc',
        pctVal,
        cardType || 'all',
      ]);
      if (!results.has(hash)) {
        results.set(hash, {
          storeSlug,
          bankName: bank.name,
          cardType,
          discountPercent: isCashback ? null : pctVal,
          cashbackPercent: isCashback ? pctVal : null,
          description: seg.slice(0, 240),
          sourceUrl,
          offerHash: hash,
        });
      }
    }
  }

  return Array.from(results.values());
}

/**
 * Pure auto-expiry planner: returns IDs of previously `auto_scraped = true`
 * rows that must be deactivated (`is_active = false`) because either:
 *   1. Their `offer_hash` is no longer present on the store's live pages, OR
 *   2. Their `valid_until` timestamp is strictly in the past.
 */
export function planAutoExpiryDeactivations(
  existingAutoRows: ReadonlyArray<{
    id: string;
    offer_hash: string | null;
    valid_until: string | null;
    is_active: boolean;
    store_slug: string;
  }>,
  liveHashesByStore: Map<string, Set<string>>,
  successfullyScannedStores: Set<string>,
  nowIso: string = new Date().toISOString()
): string[] {
  const nowMs = new Date(nowIso).getTime();
  const idsToDeactivate: string[] = [];

  for (const row of existingAutoRows) {
    if (!row.is_active) continue;
    const isExpired =
      row.valid_until !== null &&
      !Number.isNaN(new Date(row.valid_until).getTime()) &&
      new Date(row.valid_until).getTime() < nowMs;

    if (isExpired) {
      idsToDeactivate.push(row.id);
      continue;
    }

    // Only deactivate missing offers for stores we successfully fetched HTTP 200 today
    // (never wipe a store's live offers due to a transient network timeout).
    if (successfullyScannedStores.has(row.store_slug)) {
      const liveSet = liveHashesByStore.get(row.store_slug);
      if (!row.offer_hash || !liveSet || !liveSet.has(row.offer_hash)) {
        idsToDeactivate.push(row.id);
      }
    }
  }

  return idsToDeactivate;
}
