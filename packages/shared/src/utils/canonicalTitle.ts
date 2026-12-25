/**
 * Shared Canonical Title Cleaner & Parent-Model / Appliance Color-Code Key Extractor
 * (Increment 11B)
 *
 * Ensures consistent retailer-spam stripping, parent-model unification, and strict
 * variant separation across scrapers, live matching, API search, and catalog backfill.
 */

import { extractRamFromTitle, extractStorageFromTitle, extractSpaceRamStoragePair } from './normalize';
import { normalizeSemanticText } from './semanticNormalize';

export type PtaStatus = 'pta' | 'non-pta' | 'jv' | 'cpid' | null;

export interface BaseModelKeyResult {
  /** Normalized canonical grouping key (empty string when product should NOT be parent-merged). */
  baseKey: string;
  /** Clean human-readable parent product name (e.g. "Xiaomi Redmi 17", "Haier HRF-316EP 11 CFT Refrigerator"). */
  parentDisplayName: string;
  /** Extracted variant label when unifying under a parent model (e.g. "8GB / 256GB", "EPBA - Black"). */
  variantLabel: string | null;
  extractedColor: string | null;
  extractedRamGb: number | null;
  extractedStorageGb: number | null;
  extractedPtaStatus: PtaStatus;
  applianceSubCode: string | null;
  isAccessory: boolean;
}

const ACCESSORY_TITLE_RE =
  /\b(?:cases?|covers?|back\s*covers?|pouches?|pouch|bumpers?|protectors?|tempered\s*glass|screen\s*guards?|lens\s*guards?|phone\s*skins?|laptop\s*skins?|vinyl\s*skins?|device\s*skins?|straps?|watch\s*bands?|stands?|holders?|phone\s*mounts?|car\s*mounts?|monitor\s*mounts?|cables?|data\s*cables?|charging\s*cords?|adapters?|chargers?|power\s*banks?|remotes?|stabilizers?|backpacks?|sleeves?|tripods?|gimbals?|stylus|pen\s*tips?|keyboards?|mice|mouse|mouse\s*pads?|mousepads?|replacement\s*filters?|purifier\s*filters?|air\s*purifier\s*filters?)\b/i;

export function isAccessoryTitle(rawTitle: string): boolean {
  if (!rawTitle) return false;
  return ACCESSORY_TITLE_RE.test(rawTitle);
}

const SPAM_PHRASES: ReadonlyArray<RegExp> = [
  /\bprice\s+in\s+pakistan\b/gi,
  /\bwith\s+official\s+(?:brand\s+)?warranty\b/gi,
  /\bofficial\s+brand\s+warranty\b/gi,
  /\bofficial\s+warranty\b/gi,
  /\b\d+\s*years?\s+(?:brand\s+|official\s+)?warranty\b/gi,
  /\b100%\s*(?:original|genuine|authentic)\b/gi,
  /\b(?:brand\s+new|sealed\s+pack|seal\s+pack|box\s+pack|pin\s+pack|factory\s+sealed)\b/gi,
  /\bfree\s+(?:shipping|delivery|nationwide\s+delivery)\b/gi,
  /\bcash\s+on\s+delivery\b/gi,
  /\bbest\s+price\b/gi,
  /\blimited\s+stock\b/gi,
  /\bdual\s+sim\b/gi,
  /(?<!non[\s-])\b(?:with\s+)?pta\s+approved\b/gi,
  /\bglobal\s+version\b/gi,
  /\b(?:genuine|authentic)\s+(?:product|item)\b/gi,
  /\b(?<!guess\s)original\s+(?:product|warranty|box)\b/gi,
  /\b100%\s*original\b/gi,
  /\bmobile\s+sets?\b/gi,
  /\bmobile\s+phones?\b/gi,
  /\bsmart\s*phones?\b/gi,
  /\bhandsets?\b/gi,
];

const KNOWN_COLOR_NAMES: ReadonlyArray<{ re: RegExp; label: string }> = [
  { re: /\bnatural\s+titanium\b/i, label: 'Natural Titanium' },
  { re: /\bdesert\s+titanium\b/i, label: 'Desert Titanium' },
  { re: /\bblack\s+titanium\b/i, label: 'Black Titanium' },
  { re: /\bwhite\s+titanium\b/i, label: 'White Titanium' },
  { re: /\btitanium\s+(?:black|gr[ae]y|silver|violet|yellow|blue|green|orange|white|gold|whitesilver|pinkgold)\b/i, label: '' },
  { re: /\bspace\s+gr[ae]y\b/i, label: 'Space Gray' },
  { re: /\bspace\s+black\b/i, label: 'Space Black' },
  { re: /\bmidnight\s+(?:black|blue|green|purple)\b/i, label: '' },
  { re: /\bcobalt\s+violet\b/i, label: 'Cobalt Violet' },
  { re: /\bice\s+blue\b/i, label: 'Ice Blue' },
  { re: /\bsky\s+(?:teal|blue)\b/i, label: '' },
  { re: /\bcelestial\s+purple\b/i, label: 'Celestial Purple' },
  { re: /\blight\s+violet\b/i, label: 'Light Violet' },
  { re: /\bobsidian\s+black\b/i, label: 'Obsidian Black' },
  { re: /\b(?:navy|arctic|pacific|sierra|alpine|cosmic|forest|sage|mint|emerald|coral|pearl|frost|charcoal|marble|amber|olive|pastel|deep|rose|champagne|graphite|aurora)\s+(?:blue|green|red|gold|white|silver|black|gr[ae]y|orange|purple|violet|pink|yellow)\b/i, label: '' },
  { re: /\bawesome\s+(?:navy|iceblue|lilac|lemon|graphite|charcoal|olive|pink|black|white)\b/i, label: '' },
  { re: /\bphantom\s+(?:black|silver|white|green|violet)\b/i, label: '' },
  { re: /\bmystic\s+(?:black|silver|bronze|green|white)\b/i, label: '' },
  { re: /\bblueberry\b/i, label: 'Blueberry' },
  { re: /\bgraphite\b/i, label: 'Graphite' },
  { re: /\btitanium\b/i, label: 'Titanium' },
  { re: /\bmidnight\b/i, label: 'Midnight' },
  { re: /\bstarlight\b/i, label: 'Starlight' },
  { re: /\blavender\b/i, label: 'Lavender' },
  { re: /\bemerald\b/i, label: 'Emerald' },
  { re: /\bmaroon\b/i, label: 'Maroon' },
  { re: /\bviolet\b/i, label: 'Violet' },
  { re: /\bpurple\b/i, label: 'Purple' },
  { re: /\borange\b/i, label: 'Orange' },
  { re: /\byellow\b/i, label: 'Yellow' },
  { re: /\bsilver\b/i, label: 'Silver' },
  { re: /\bbronze\b/i, label: 'Bronze' },
  { re: /\bcopper\b/i, label: 'Copper' },
  { re: /\bcream\b/i, label: 'Cream' },
  { re: /\bbeige\b/i, label: 'Beige' },
  { re: /\bblack\b/i, label: 'Black' },
  { re: /\bwhite\b/i, label: 'White' },
  { re: /\bgreen\b/i, label: 'Green' },
  { re: /\bblue\b/i, label: 'Blue' },
  { re: /\bgold\b/i, label: 'Gold' },
  { re: /\bpink\b/i, label: 'Pink' },
  { re: /\bteal\b/i, label: 'Teal' },
  { re: /\bnavy\b/i, label: 'Navy' },
  { re: /\bcyan\b/i, label: 'Cyan' },
  { re: /\bgr[ae]y\b/i, label: 'Grey' },
  { re: /\bred\b/i, label: 'Red' },
];

/**
 * Strip store marketing spam, collapse duplicate consecutive brand/words,
 * and normalize common Pakistani unit labels (Cubic Feet -> CFT, Inches -> Inch).
 */
export function cleanCanonicalTitle(rawTitle: string, _categorySlug?: string | null): string {
  if (!rawTitle) return '';
  let s = rawTitle.replace(/\s+/g, ' ').trim();

  // Strip parenthesized spam-only blocks like "(Official Warranty)" or "(PTA Approved)"
  s = s.replace(/\(([^)]*)\)/g, (full, inner: string) => {
    const cleanedInner = inner
      .replace(/\b(?:official\s+(?:brand\s+)?warranty|price\s+in\s+pakistan|100%\s*original|free\s+(?:shipping|delivery)|cash\s+on\s+delivery|dual\s+sim|box\s+pack|seal\s+pack|pin\s+pack|best\s+price|limited\s+stock)\b/gi, '')
      .replace(/(?<!non[\s-])\bpta\s+approved\b/gi, '')
      .replace(/[\s,|/-]+/g, '')
      .trim();
    return cleanedInner.length === 0 ? ' ' : full;
  });

  // Strip marketing spam phrases
  for (const re of SPAM_PHRASES) {
    s = s.replace(re, ' ');
  }

  // Strip standalone marketing "Genuine" / "Original" tokens when not part of "Guess Originals"
  s = s
    .replace(/\bgenuine\b/gi, ' ')
    .replace(/\b100%\b/g, ' ');

  // Normalize common Pakistani units cleanly
  s = s
    .replace(/\bcubic\s*feet\b|\bcu\.?\s*ft\.?\b|\bcft\.?\b/gi, 'CFT')
    .replace(/\binches\b/gi, 'Inch')
    .replace(/\b(\d+(?:\.\d+)?)\s*tons\b/gi, '$1 Ton');

  // Remove empty parentheses/brackets and dangling separators
  s = s
    .replace(/\(\s*\)/g, ' ')
    .replace(/\[\s*\]/g, ' ')
    .replace(/\s+[|•–—-]+\s+/g, ' ')
    .replace(/^[\s,|/•–—-]+|[\s,|/•–—-]+$/g, '')
    .replace(/,\s*,+/g, ',')
    .replace(/,\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Remove duplicate consecutive brand/word tokens (e.g. "Haier Haier ..." -> "Haier ...")
  const words = s.split(' ');
  const deduped: string[] = [];
  for (const w of words) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.toLowerCase() === w.toLowerCase() && /^[a-z]+$/i.test(w)) {
      continue;
    }
    deduped.push(w);
  }
  s = deduped.join(' ');

  // Remove dangling trailing dashes, pipes, or slashes left after stripping
  s = s.replace(/[\s,|/•–—-]+$/g, '').replace(/^[\s,|/•–—-]+/g, '').trim();
  return s || rawTitle.trim();
}

const APPLIANCE_FINISH_LABELS: Record<string, string> = {
  BA: 'Black',
  RA: 'Red',
  SA: 'Silver',
  WA: 'White',
  GA: 'Grey',
  PA: 'Purple',
  CG: 'Grey',
  BK: 'Black',
  WH: 'White',
  SL: 'Silver',
  GR: 'Grey',
  RD: 'Red',
  BL: 'Blue',
  GD: 'Gold',
};

const SINGLE_COLOR_MAP: Record<string, string> = {
  R: 'Red',
  W: 'White',
  B: 'Black',
  G: 'Grey',
  S: 'Silver',
  P: 'Purple',
  BL: 'Blue',
  RD: 'Red',
  WH: 'White',
  GR: 'Grey',
  SL: 'Silver',
  GD: 'Gold',
  BK: 'Black',
  RT: 'Red',
};

function formatApplianceSubCodeLabel(rawCode: string): { label: string; color: string | null } {
  const code = rawCode.replace(/\s+/g, '').toUpperCase();
  if (!code) return { label: code, color: null };

  // Hyphenated color suffix: EPB-R -> "EPB-R (Red)", EPB-W -> "EPB-W (White)", IDB-RT -> "IDB-RT (Red)"
  const hyphMatch = code.match(/^([A-Z0-9]+)-([A-Z]{1,2})(\+?)$/);
  if (hyphMatch && SINGLE_COLOR_MAP[hyphMatch[2]]) {
    const color = SINGLE_COLOR_MAP[hyphMatch[2]];
    return { label: `${code} (${color})`, color };
  }

  // Trailing '+' finish code: IARA+ -> "IARA+ (Red)", IAPA+ -> "IAPA+ (Purple)"
  if (code.endsWith('+')) {
    const core = code.slice(0, -1);
    const suf2 = core.slice(-2);
    const color = APPLIANCE_FINISH_LABELS[suf2] || SINGLE_COLOR_MAP[core.slice(-1)] || null;
    return { label: color ? `${code} (${color})` : code, color };
  }

  // Classic 4-char Haier finish code (preserves existing "EPBA - Black", "EPRA - Red" convention)
  if (code.length >= 4 && APPLIANCE_FINISH_LABELS[code.slice(-2)]) {
    const color = APPLIANCE_FINISH_LABELS[code.slice(-2)];
    return { label: `${code} - ${color}`, color };
  }

  // 3-char finish code (e.g., EPR -> "EPR (Red)", EPG -> "EPG (Grey)", EPB -> "EPB (Black)")
  if (code.length === 3 && SINGLE_COLOR_MAP[code.slice(-1)]) {
    const color = SINGLE_COLOR_MAP[code.slice(-1)];
    return { label: `${code} (${color})`, color };
  }

  return { label: code, color: null };
}

const APPLIANCE_CATEGORIES = new Set([
  'refrigerators',
  'air-conditioners',
  'tvs',
  'washing-machines',
  'water-dispensers',
  'home-appliances',
  'microwave-ovens',
]);

const TECH_DEVICE_CATEGORIES = new Set([
  'mobiles',
  'tablets',
  'laptops',
  'gaming-laptops',
]);

function extractPtaStatus(raw: string): PtaStatus {
  if (/\bnon[\s-]*pta\b/i.test(raw)) return 'non-pta';
  if (/\bcpid(?:\s*approved)?\b/i.test(raw)) return 'cpid';
  if (/\bjv\s*(?:sim|phone|only|locked)?\b/i.test(raw) && /\biphone|apple\b/i.test(raw)) return 'jv';
  if (/\bpta\s*approved\b|\bpta\b/i.test(raw)) return 'pta';
  return null;
}

function extractColorFromTitle(raw: string): { color: string | null; stripped: string } {
  let working = raw;
  // Prefer color explicitly trailing after dash/comma/slash or parenthesized
  for (const entry of KNOWN_COLOR_NAMES) {
    const trailingRe = new RegExp(`(?:[\\s,\\-–—/]+|\\(\\s*)(${entry.re.source})(?:\\s*\\))?\\s*$`, 'i');
    const m = working.match(trailingRe);
    if (m && m[1]) {
      const label = entry.label || m[1].replace(/\s+/g, ' ').trim();
      working = working.replace(trailingRe, ' ').trim();
      return { color: label, stripped: working };
    }
  }
  return { color: null, stripped: working };
}

function formatSpecVariantLabel(
  ramGb: number | null,
  storageGb: number | null,
  color: string | null,
  ptaStatus: PtaStatus
): string | null {
  const parts: string[] = [];
  if (ramGb !== null && storageGb !== null) {
    const sto = storageGb >= 1024 && storageGb % 1024 === 0 ? `${storageGb / 1024}TB` : `${storageGb}GB`;
    parts.push(`${ramGb}GB / ${sto}`);
  } else if (storageGb !== null) {
    parts.push(storageGb >= 1024 && storageGb % 1024 === 0 ? `${storageGb / 1024}TB` : `${storageGb}GB`);
  } else if (ramGb !== null) {
    parts.push(`${ramGb}GB RAM`);
  }
  if (ptaStatus === 'non-pta') parts.push('Non-PTA');
  else if (ptaStatus === 'jv') parts.push('JV');
  else if (ptaStatus === 'cpid') parts.push('CPID');
  if (color) parts.push(color);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * Extract canonical parent-model grouping key + variant metadata from a product title.
 *
 * Guarantees:
 * - Accessories are never merged into parent device families.
 * - Mobile differentiators (`5G`, `4G`, `Pro`, `Pro+`, `Ultra`, `Plus`, `Max`, `Lite`, `Mini`, `Note`, `FE`, `SE`, `T`) stay distinct.
 * - Pakistani appliance color-code suffixes (`HRF-316EPB / EPC / EPG / EPR`, `HRF-316EPBA`, `HRF-316EPRA`)
 *   collapse onto one base series (`haier hrf-316ep 11 cft refrigerator`) while keeping series (`EP` vs `IF` vs `IP`)
 *   and capacities (`10 CFT` vs `11 CFT`, `1.0 Ton` vs `1.5 Ton`) strictly isolated.
 */
export function extractBaseModelKey(
  rawTitle: string,
  brand?: string | null,
  categorySlug?: string | null
): BaseModelKeyResult {
  const cleaned = cleanCanonicalTitle(rawTitle, categorySlug);
  const cat = (categorySlug || '').toLowerCase().trim();
  const accessory = isAccessoryTitle(cleaned);

  const emptyResult: BaseModelKeyResult = {
    baseKey: '',
    parentDisplayName: cleaned,
    variantLabel: null,
    extractedColor: null,
    extractedRamGb: null,
    extractedStorageGb: null,
    extractedPtaStatus: null,
    applianceSubCode: null,
    isAccessory: accessory,
  };

  if (!cleaned || accessory) return emptyResult;

  const brandClean = (brand || '').replace(/\s+/g, ' ').trim();
  const brandLower = brandClean.toLowerCase();

  // ── Path 1: Pakistani Appliance Color-Code Series Unification ────────────
  const looksLikeAppliance =
    APPLIANCE_CATEGORIES.has(cat) ||
    /\b(?:refrigerator|fridge|freezer|air\s*conditioner|inverter\s*ac|washing\s*machine|water\s*dispenser|led\s*tv|qled|oled|smart\s*tv|hrf[\s-]*\d{3,4}|hsu[\s-]*\d{2}|hwm[\s-]*\d{2,3})\b/i.test(
      cleaned
    );

  if (looksLikeAppliance) {
    // Pattern A: Haier refrigerator multi-code slash/space list OR single suffix (including -R, -W, +, TIF/TID 3-letter series):
    //   "HRF-316 EPB / EPC / EPG / EPR"
    //   "HRF-538 EPB EPC EPG EPR E Star 19 CFT"
    //   "HRF-438EPB-R", "HRF-438EPB-W", "HRF-438EP", "HRF-438EPR"
    //   "HRF-538IARA+", "HRF-538IAPA", "HRF-538IA"
    //   "HRF-438 IFGA / IFPA / IFRA", "HRF438IDB-RT"
    const hrfMatch = cleaned.match(
      /\b(HRF)[\s-]*(\d{3,4})[\s-]*(TI[A-Z]|[A-Z]{2})([A-Z]{0,3}(?:-[A-Z]{1,2})?\+?)((?:\s*(?:\/|,)\s*[A-Z0-9+-]+|\s+(?:EP|EB|IF|IP|IA|ID|TIF|TID)[A-Z]{1,3}(?:-[A-Z]{1,2})?\+?)*)/i
    );
    if (hrfMatch) {
      const prefix = hrfMatch[1].toUpperCase();
      const digits = hrfMatch[2];
      const series = hrfMatch[3].toUpperCase();
      const firstSubTail = (hrfMatch[4] || '').toUpperCase();
      const extraListRaw = (hrfMatch[5] || '').trim();
      const baseCode = `${prefix}-${digits}${series}`;

      // Collect clean finish sub-codes (e.g. ["EPB-R"], ["EPB","EPC","EPG","EPR"], ["IARA+"], or ["EP"])
      const rawSubTokens: string[] = [];
      const firstFullSub = `${series}${firstSubTail}`.trim();
      if (firstFullSub) rawSubTokens.push(firstFullSub);
      if (extraListRaw) {
        for (const tok of extraListRaw.split(/[\s/,]+/)) {
          const t = tok.trim().toUpperCase();
          if (
            t &&
            /^(?:TI[A-Z]|EP|EB|IF|IP|IA|ID)[A-Z]{0,3}(?:-[A-Z]{1,2})?\+?$/.test(t)
          ) {
            rawSubTokens.push(t);
          }
        }
      }
      const subCodes = Array.from(new Set(rawSubTokens));

      let subLabel = subCodes.join('/');
      let extractedColor: string | null = null;
      if (subCodes.length === 1 && subCodes[0].length > series.length) {
        const formatted = formatApplianceSubCodeLabel(subCodes[0]);
        subLabel = formatted.label;
        extractedColor = formatted.color;
      } else if (subCodes.length === 1) {
        subLabel = series;
      }

      const cftMatch = cleaned.match(/\b(\d{1,2}(?:\.\d)?)\s*CFT\b/i);
      const cftToken = cftMatch ? `${cftMatch[1]} CFT` : '';
      const isTwinInverter = /\btwin\s+inverter\b/i.test(cleaned) || series === 'TIF';
      const isDigitalInverter = /\bdigital\s+inverter\b/i.test(cleaned) || series === 'IF' || series === 'ID' || series === 'TID';
      const isNonInverterSeries = series === 'EP' || series === 'EB';
      const isExplicitInverter =
        !isNonInverterSeries &&
        !/\bnon[\s-]*inverter\b/i.test(cleaned) &&
        (/\binverter\b/i.test(cleaned) || series === 'IA' || series === 'IP' || series === 'IF' || series === 'ID' || series === 'TIF' || series === 'TID');
      const isEStar = /\be[\s-]*star\b/i.test(cleaned) || isNonInverterSeries;

      const rawBrand = brandClean || 'Haier';
      const inferredBrand = rawBrand === rawBrand.toLowerCase() ? rawBrand.replace(/\b\w/g, (c) => c.toUpperCase()) : rawBrand;
      const typeLabel = isTwinInverter
        ? 'Twin Inverter'
        : isDigitalInverter && isExplicitInverter
          ? 'Digital Inverter'
          : isExplicitInverter
            ? 'Inverter'
            : isEStar
              ? 'E-Star'
              : '';
      const parentName = [inferredBrand, baseCode, cftToken, typeLabel, 'Refrigerator']
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      // Base key omits exact CFT so 18 CFT vs 19 CFT (or 15 CFT vs 16 CFT) on the SAME model+series
      // ALWAYS enter the same bucket — identityGate enforces the <= 1.5 CFT safety bound!
      const keyParts = [inferredBrand.toLowerCase(), baseCode.toLowerCase(), 'refrigerator'];

      return {
        baseKey: keyParts.join('|'),
        parentDisplayName: parentName,
        variantLabel: subLabel || null,
        extractedColor,
        extractedRamGb: null,
        extractedStorageGb: null,
        extractedPtaStatus: null,
        applianceSubCode: subCodes.join('/') || series,
        isAccessory: false,
      };
    }

    // Pattern A2: Dawlance / PEL / Orient Refrigerator Series Color-Variant Unification
    if (cat === 'refrigerators' || /\b(?:refrigerator|fridge)\b/i.test(cleaned)) {
      const dawMatch = cleaned.match(/\b(?:REF[\s-]*)?(9\d{4})(?:\s*(WB|LF))?\b/i);
      if (dawMatch && /\bdawlance\b/i.test(cleaned)) {
        const num = dawMatch[1];
        const variantSuffix = (dawMatch[2] || '').toUpperCase();
        const isIot = /\biot\b/i.test(cleaned);
        const seriesMatch = cleaned.match(
          /\b(avante\s*\+|avante\s+plus|avante|digital\s+pro|chrome\s+pro|m[\s-]*chrome|chrome|acce\s+pro|acce|graze\s*\+|graze\s+plus|graze|nature\s+lock|lvs)\b/i
        );
        const rawSeries = seriesMatch ? seriesMatch[1].replace(/\s+/g, ' ').replace(/\s+plus\b/i, '+').trim() : '';
        if (rawSeries) {
          const normSeries = `${rawSeries.toLowerCase().replace(/[^a-z0-9+]+/g, '-')}${isIot ? '-iot' : ''}`;
          const colorMatch =
            cleaned.match(
              /\b(cloud\s+white|platinum\s+silver|magnetic\s+red|hairline\s+black|hairline\s+silver|pearl\s+copper|gem\s+black|obsidian\s+black|noir|crimson|coral|diamond|maroon|purple|silver|black|red|white|grey|gray)\b/i
            )?.[1] ||
            extractColorFromTitle(
              cleaned.replace(/\bseries\b|\(\d{4,5}\w*\)|\bdouble\s+door\b|\btop\s+mount\b|\brefrigerator\b/gi, ' ').trim()
            ).color ||
            null;
          const cftMatch = cleaned.match(/\b(\d{1,2}(?:\.\d)?)\s*CFT\b/i);
          const cftToken = cftMatch ? `${cftMatch[1]} CFT` : '';
          const displaySeries = rawSeries.replace(/\b\w/g, (c) => c.toUpperCase()) + (isIot ? ' IoT' : '');
          return {
            baseKey: ['dawlance', `${num}${variantSuffix.toLowerCase()}`, normSeries, 'refrigerator'].join('|'),
            parentDisplayName: ['Dawlance', `${num}${variantSuffix}`, cftToken, displaySeries, 'Refrigerator'].filter(Boolean).join(' '),
            variantLabel: colorMatch ? colorMatch.replace(/\b\w/g, (c) => c.toUpperCase()) : null,
            extractedColor: colorMatch,
            extractedRamGb: null,
            extractedStorageGb: null,
            extractedPtaStatus: null,
            applianceSubCode: `${num}${variantSuffix}`,
            isAccessory: false,
          };
        }
      }
    }

    // Pattern B: General AC / Appliance model codes with trailing slash color list or single color letter
    // Keep Ton / CFT / Inch capacity strictly in the baseKey so 1.0T != 1.5T and 43" != 55"
    const acMatch = cleaned.match(/\b(HSU|HS|HPU|DF|GD|GS|IF|T3)[\s-]*(\d{2}[A-Z]{2,5})\b/i);
    if (acMatch && /\b(?:ac|air\s*conditioner|inverter|ton)\b/i.test(cleaned)) {
      const tonM = cleaned.match(/\b(\d+(?:\.\d)?)\s*(?:ton|t)\b/i);
      const tonStr = tonM ? `${tonM[1]} Ton` : '';
      const normCode = `${acMatch[1].toUpperCase()}-${acMatch[2].toUpperCase()}`;
      const rawBrand = brandClean || cleaned.split(' ')[0];
      const inferredBrand = rawBrand === rawBrand.toLowerCase() ? rawBrand.replace(/\b\w/g, (c) => c.toUpperCase()) : rawBrand;
      return {
        baseKey: [inferredBrand.toLowerCase(), normCode.toLowerCase(), tonStr.toLowerCase(), 'ac'].filter(Boolean).join('|'),
        parentDisplayName: [inferredBrand, normCode, tonStr, 'Inverter AC'].filter(Boolean).join(' '),
        variantLabel: null,
        extractedColor: null,
        extractedRamGb: null,
        extractedStorageGb: null,
        extractedPtaStatus: null,
        applianceSubCode: normCode,
        isAccessory: false,
      };
    }

    return emptyResult;
  }

  // ── Path 2: Mobiles / Tablets / Laptops Parent-Model Unification ──────────
  const looksLikeDevice =
    TECH_DEVICE_CATEGORIES.has(cat) ||
    /\b(?:iphone|galaxy\s*[aszmfe]\d|samsung\s+[aszmfe]\d|redmi|poco|infinix|tecno|vivo|oppo|realme|honor|oneplus|google\s*pixel|itel|macbook|ipad)\b/i.test(
      cleaned
    );

  if (!looksLikeDevice) {
    return emptyResult;
  }

  const extractedRamGb = extractRamFromTitle(cleaned);
  const extractedStorageGb = extractStorageFromTitle(cleaned);
  const extractedPtaStatus = extractPtaStatus(cleaned);

  let stem = cleaned;

  // Strip noisy mobile descriptors & long spec essays after comma (e.g. Naheed: "Samsung A07 Smartphone, 6.7 Inches...", "Mobile Set", "Handset")
  stem = stem.replace(/,\s*\d+(?:\.\d+)?\s*(?:inch|in\b).*$/i, ' ');
  stem = stem.replace(/\b\d{4,5}\s*mah\b.*$/i, ' ');
  stem = stem.replace(/\bip\d{2}\b.*$/i, ' ');
  stem = stem.replace(/\b(?:smart\s*phones?|mobile\s*sets?|mobile\s*phones?|handsets?)\b/gi, ' ');

  // Strip PTA / CPID / JV / SIM / warranty suffixes
  stem = stem
    .replace(/\bnon[\s-]*pta\b/gi, ' ')
    .replace(/\bcpid(?:\s*approved)?\b/gi, ' ')
    .replace(/\bpta\s*approved\b/gi, ' ')
    .replace(/\bpta\b/gi, ' ');

  // Strip RAM/storage combinations and standalone storage/RAM tokens (including "12 256GB" & 1TB/2TB/4TB/8TB + SSD)
  let spacePair = extractSpaceRamStoragePair(stem);
  while (spacePair) {
    stem = `${stem.slice(0, spacePair.index)} ${stem.slice(spacePair.index + spacePair.matchText.length)}`.replace(/\s+/g, ' ').trim();
    spacePair = extractSpaceRamStoragePair(stem);
  }
  stem = stem
    .replace(/\(\s*\d{1,4}\s*(?:gb|tb)(?:\s*[-–,/+\s]\s*\d{1,3}\s*gb(?:\s*ram)?)?\s*\)/gi, ' ')
    .replace(/\(\s*\d{1,3}\s*(?:gb)?\s*[-–,/+\s]\s*\d{1,4}\s*(?:gb|tb)\s*\)/gi, ' ')
    .replace(/\b\d{1,4}\s*(?:gb|tb)\s*[-–]\s*\d{1,3}\s*gb\s*ram\b/gi, ' ')
    .replace(/\b\d{1,3}\s*gb\s*[\/+, ]\s*\d{1,4}\s*(?:gb|tb)(?:\s*ssd)?\b/gi, ' ')
    .replace(/\b\d{1,2}\s*(?:gb)?\s*[\/+]\s*\d{2,4}\s*(?:gb|tb)(?:\s*ssd)?\b/gi, ' ')
    .replace(/\b\d{1,2}\s*gb\s*ram\b/gi, ' ')
    .replace(/\b(?:16|32|64|128|256|512)\s*gb(?:\s*ssd)?\b/gi, ' ')
    .replace(/\b(?:1|2|4|8)\s*tb(?:\s*ssd)?\b/gi, ' ');

  // Strip trailing color name cleanly
  const { color: extractedColor, stripped: colorStripped } = extractColorFromTitle(stem);
  stem = colorStripped;

  // Normalize Samsung optional "Galaxy" (Samsung A07 === Samsung Galaxy A07)
  stem = stem.replace(/\b(samsung)\s+(?!galaxy\b|tab\b|watch\b|buds\b)([aszmfe]\d{1,2}\w*)\b/i, '$1 Galaxy $2');

  // Clean dangling punctuation & collapse whitespace
  stem = stem
    .replace(/\(\s*\)/g, ' ')
    .replace(/[\s,|/•–—-]+$/g, '')
    .replace(/^[\s,|/•–—-]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Remove consecutive duplicate words
  const stemWords = stem.split(' ');
  const compactWords: string[] = [];
  for (const w of stemWords) {
    const prev = compactWords[compactWords.length - 1];
    if (prev && prev.toLowerCase() === w.toLowerCase()) continue;
    compactWords.push(w);
  }
  stem = compactWords.join(' ').trim();

  // Normalize Apple/Samsung/Xiaomi/etc. leading brand if missing
  let normalizedBrand = brandLower;
  if (!normalizedBrand) {
    const first = stem.split(' ')[0]?.toLowerCase() || '';
    if (['apple', 'samsung', 'xiaomi', 'infinix', 'tecno', 'vivo', 'oppo', 'realme', 'honor', 'oneplus', 'google', 'itel', 'nokia', 'motorola', 'huawei'].includes(first)) {
      normalizedBrand = first;
    } else if (/^iphone|ipad|macbook/i.test(stem)) {
      normalizedBrand = 'apple';
    } else if (/^redmi|poco/i.test(stem)) {
      normalizedBrand = 'xiaomi';
    }
  }

  // Build strict normalized key — applies semantic synonyms (ANC/ENC/TWS/Earbuds/Smartwatch) while
  // PRESERVING 5g, 4g, pro, pro+, ultra, plus, max, lite, mini, note, fe, se, t-suffix (17t != 17!)
  const keyCore = normalizeSemanticText(stem)
    .toLowerCase()
    .replace(/\bpro\s*\+/g, 'proplus')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Require at least 2 meaningful tokens so generic titles ("Samsung", "iPhone") never collapse
  if (keyCore.split(' ').filter(Boolean).length < 2) {
    return emptyResult;
  }

  // Prefix brand cleanly into display name if missing
  let displayStem = stem;
  if (brandClean && !displayStem.toLowerCase().startsWith(brandLower)) {
    displayStem = `${brandClean} ${displayStem}`;
  }

  const baseKey = `${cat === 'laptops' || cat === 'gaming-laptops' ? 'laptop' : cat === 'tablets' ? 'tablet' : 'mobile'}|${normalizedBrand || 'generic'}|${keyCore}`;

  return {
    baseKey,
    parentDisplayName: displayStem,
    variantLabel: formatSpecVariantLabel(extractedRamGb, extractedStorageGb, extractedColor, extractedPtaStatus),
    extractedColor,
    extractedRamGb,
    extractedStorageGb,
    extractedPtaStatus,
    applianceSubCode: null,
    isAccessory: false,
  };
}
