/**
 * Increment 12 — Layer 1: Hard-Veto Deterministic Identity Gate
 *
 * Pure, zero-I/O identity extractor & veto checker inspired by PriceRunner,
 * Idealo, and PriceSpy. Inspects BOTH product title AND retailer URL path slug
 * to block false cross-store merges before fuzzy similarity can ever accept them.
 */

import {
  extractRamFromTitle,
  extractStorageFromTitle,
  extractScreenSizeInches,
  extractAcTonnage,
  extractPackAndSizeSpec,
  PackSizeSpec,
} from './normalize';
import { isAccessoryTitle, PtaStatus } from './canonicalTitle';
import { normalizeSemanticText, extractLaptopSpecs } from './semanticNormalize';

export interface StructuredApplianceModel {
  /** Family prefix (e.g., 'hrf', 'hsu', 'hwm', 'dpm', 'ref', 'gd') */
  family: string;
  /** Numeric series (e.g., '246', '316', '538', '19') */
  number: string;
  /** Full alphanumeric suffix after digits (e.g., 'ebs', 'tidga', 'ipga', 'hfab') */
  suffix: string;
  /** First 2-letter appliance series token when present (e.g., 'eb', 'ep', 'ip', 'ti', 'id') */
  series2: string | null;
  /** Canonical full code string (e.g., 'hrf-538tidga') */
  fullCode: string;
}

export interface IdentitySignature {
  rawTitle: string;
  rawUrl: string;
  categorySlug: string;
  /** Normalized alphanumeric model codes extracted from title + URL slug */
  modelCodes: string[];
  /** Full (>=6 char mixed alnum) model codes usable as exact-identity override for price spreads */
  exactFullModelCodes: string[];
  /** Structured appliance model codes (HRF-246EBS, HRF-538TIDGA, HSU-19HFAB, etc.) */
  applianceModels: StructuredApplianceModel[];
  /** Primary numeric model series identifiers (excluding RAM/storage/capacity/year/battery/size) */
  modelNumbers: string[];
  /** Brand-line family identifier for smartphones/audio (e.g., 'iphone-16', 'galaxy-a07', 'redmi-17', 'qcy-t13') */
  deviceLineKey: string | null;
  capacityCft: number | null;
  tonnage: number | null;
  screenInches: number | null;
  ramGb: number | null;
  storageGb: number | null;
  gpuTier: string | null;
  cpuTier: string | null;
  cpuModel: string | null;
  packSize: PackSizeSpec;
  ptaStatus: PtaStatus;
  tierModifiers: string[];
  isAccessory: boolean;
}

export type IdentityVetoReason =
  | 'accessory_mismatch'
  | 'model_number_mismatch'
  | 'model_series_mismatch'
  | 'spec_mismatch'
  | 'tier_mismatch'
  | 'price_outlier_spread';

export interface OfferMatchDecision {
  allowed: boolean;
  vetoReason?: IdentityVetoReason;
  /** Every hard veto violated (useful for unit tests and auditor reports) */
  allVetoReasons: IdentityVetoReason[];
  details?: string;
  hasExactFullModelCode: boolean;
}

export interface IdentityInput {
  title: string;
  url?: string | null;
  categorySlug?: string | null;
  ramGb?: number | null;
  storageGb?: number | null;
  ptaStatus?: PtaStatus;
}

const KNOWN_APPLIANCE_PREFIXES = new Set([
  'hrf', 'hsu', 'hs', 'hwm', 'hpu', 'hcf', 'hd', 'df', 'dp', 'dpm', 'dw', 'ref',
  'gd', 'gs', 'gc', 'dawlance', 'pel', 'prgd', 'prgf', 'prin', 'dwf', 'dwd',
  'ultron', 'lvs', 'ec', 'h43', 'h50', 'h55', 'h65',
]);

const GENERIC_NON_MODEL_CODES = new Set([
  '2g', '3g', '4g', '5g', '3d', 't3', 'dc', 'ac', 'hd', 'fhd', 'uhd', 'qled', 'oled',
  '4k', '8k', '720p', '1080p', '1440p', '2160p', 'hdr10', 'hdr10plus',
  'wifi5', 'wifi6', 'wifi6e', 'wifi7', 'usba', 'usbc', 'typec',
  'ddr3', 'ddr4', 'ddr5', 'lpddr4', 'lpddr5', 'lpddr5x',
  'bt5', 'bt50', 'bt51', 'bt52', 'bt53', 'bt54', 'bt55',
  'ip54', 'ip55', 'ip64', 'ip65', 'ip67', 'ip68', 'ip69', 'ip69k',
  'hdmi2', 'hdmi20', 'hdmi21', 'ps4', 'ps5',
  '2020', '2021', '2022', '2023', '2024', '2025', '2026', '2027',
  '2in1', '3in1', '4in1', '5in1', '6in1', '7in1', '8in1',
  'm1', 'm2', 'm3', 'm4', 'm5', 'a14', 'a15', 'a16', 'a17', 'a18', 'a19',
  'a4tech',
  'ax1500', 'ax1800', 'ax3000', 'ax3600', 'ax5400', 'ax6000', 'ax11000',
  'ac1200', 'ac1350', 'ac1750', 'ac1900', 'ac2100', 'ac2600', 'ac3000',
  'be3600', 'be5000', 'be6500', 'be9300', 'be11000',
]);

const UNIT_ONLY_CODE_RE =
  /^\d+(?:\.\d+)?(?:gb|tb|mb|kb|mah|wh|w|watt|watts|hz|khz|mhz|ghz|mp|px|ml|l|ltr|ltrs|liter|litre|g|gm|gms|gram|kg|kgs|mg|oz|floz|lb|mm|cm|in|inch|inches|ft|cft|ton|tons|btu|rpm|db|v|va|a|amp|pc|pcs|pk|pack|packs|hrs|hr|min)$/i;

/**
 * Extract readable slug text from a store URL path (plus storage/ram query params).
 * e.g. "https://alfatah.com.pk/products/haier-refrigerator-hrf-538tidga-inverter"
 *   -> "haier refrigerator hrf-538tidga inverter"
 */
export function extractUrlSlugText(url?: string | null): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname
      .split('/')
      .map((s) => {
        try {
          return decodeURIComponent(s);
        } catch {
          return s;
        }
      })
      .filter((s) => s && !/^(?:products?|product|mobiles?|tablets?|laptops?|refrigerators?|air-conditioners?|tvs?|wireless-earbuds?|smart-watches?|catalogsearch|result|shop|item|p|dp)$/i.test(s));

    // Re-join hyphenated model tokens safely while restoring decimal units in slugs:
    //   "1-5-ton" -> "1.5 ton", "4-5ml" -> "4.5ml", "13-6-cu-ft" -> "13.6 cu ft", "1-8-liter" -> "1.8 liter"
    let pathText = segments
      .join(' ')
      .replace(/\.html?$/i, '')
      .replace(/_/g, ' ')
      .replace(/\b(\d{1,2})-(\d{1,2})(?=-?(?:ml|l|ltrs?|liters?|litres?|g|gm|gms|kg|kgs|mg|oz|ton|tons|in|inch|inches|cm|mm|cft|cu-?ft|cubic-?feet|cubic-?foot)\b)/gi, '$1.$2')
      .replace(/\b(r|a|s|m|f|z|e|c|t|x|h)-(\d{2,4})\b/gi, '$1$2')
      .replace(/-/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // Preserve explicit ?storage=... / ?ram=... query params (e.g. PriceOye variants)
    const extra: string[] = [];
    const sto = parsed.searchParams.get('storage');
    const ram = parsed.searchParams.get('ram');
    if (sto) extra.push(sto);
    if (ram) extra.push(`${ram} ram`);

    return [pathText, ...extra].filter(Boolean).join(' ').trim();
  } catch {
    return String(url)
      .replace(/^https?:\/\/[^/]+/i, '')
      .replace(/[?#].*$/, '')
      .replace(/[/_-]+/g, ' ')
      .trim();
  }
}

function extractCapacityCft(text: string): number | null {
  if (!text) return null;
  const m = text
    .toLowerCase()
    .match(/\b(\d{1,2}(?:\.\d)?)\s*(?:cft|cu\.?\s*ft\.?|cubic\s*(?:feet|foot))\b/i);
  if (!m) return null;
  const val = parseFloat(m[1]);
  if (!Number.isFinite(val) || val < 1 || val > 40) return null;
  return Math.round(val * 10) / 10;
}

function extractTonnageFromCombined(text: string): number | null {
  // Handle URL slug forms like "1 5 ton" BEFORE generic single-digit "5 ton"
  const slugDec = text.toLowerCase().match(/\b([1-4])\s+([05])\s*tons?\b/i);
  if (slugDec) {
    const val = parseFloat(`${slugDec[1]}.${slugDec[2]}`);
    if (val >= 0.75 && val <= 5) return val;
  }
  return extractAcTonnage(text);
}

function extractPtaStatus(text: string): PtaStatus {
  if (/\bnon[\s-]*pta\b/i.test(text)) return 'non-pta';
  if (/\bcpid(?:\s*approved)?\b/i.test(text)) return 'cpid';
  if (/\bjv\s*(?:sim|phone|only|locked)?\b/i.test(text) && /\b(?:iphone|apple)\b/i.test(text)) return 'jv';
  if (/\bpta\s*approved\b|\bpta\b/i.test(text)) return 'pta';
  return null;
}

function extractApplianceModels(rawText: string): StructuredApplianceModel[] {
  const results: StructuredApplianceModel[] = [];
  const seen = new Set<string>();
  const text = rawText.replace(/\b(?:tm|sh|po|nh|af)[\s-]/gi, ' ');

  // Match patterns like: HRF-538TIDGA, HRF-438EPB-R, HRF-438EPB-W, HRF-538IARA+, HRF438IDB-RT, HSU-19HFAB, HWM 120-1678
  const re = /\b(hrf|hsu|hwm|hpu|hcf|prgd|prgf|prfg|prvcm|pgrd|prin|dwf|dwd|dpm|dw|df|hs|gd|gs|gc)[\s-]*(\d{2,4})(?:[\s-]*([a-z]{1,6}(?:-[a-z]{1,2})?\+?))?\b/gi;
  for (const m of text.matchAll(re)) {
    const family = m[1].toLowerCase();
    const number = m[2];
    const rawSuffix = (m[3] || '').toLowerCase();
    // Avoid swallowing English words like "inverter", "top", "mount", "ton", "cft", "door", "star", "smart"
    const suffix =
      /^(?:inverter|top|mount|ton|tons|cft|cu|cubic|door|star|smart|digital|direct|cool|double|single|with|official|warranty|freezer|fridge|refrigerator|split|ac|air|conditioner|new|price|in|pakistan|pro|plus|max|mini|white|black|silver|grey|gray|red|blue|gold|green|glass|edition|series|model|non|e-star|io)$/i.test(
        rawSuffix
      )
        ? ''
        : rawSuffix;
    // Preserve 3-letter Haier TI* series prefixes (TIF Twin Inverter vs TID Digital vs TIB)
    const compactSuf = suffix.replace(/[^a-z]/g, '');
    const series2 =
      family === 'hrf' && compactSuf.length >= 2
        ? /^ti[a-z]/.test(compactSuf)
          ? compactSuf.slice(0, 3)
          : compactSuf.slice(0, 2)
        : null;
    const fullCode = `${family}-${number}${suffix}`;
    if (seen.has(fullCode)) continue;
    seen.add(fullCode);
    results.push({ family, number, suffix, series2, fullCode });
  }
  return results;
}

function extractDeviceLineKey(text: string): string | null {
  const s = text.toLowerCase().replace(/\s+/g, ' ');
  // Apple iPhone
  const iphoneDuo = s.match(/\biphone\s+(duo|fold|flip|air|se)\b/i);
  if (iphoneDuo) return `iphone-${iphoneDuo[1].toLowerCase()}`;
  const iphoneNum = s.match(/\biphone\s*(\d{1,2})([es])?\b/i);
  if (iphoneNum) return `iphone-${iphoneNum[1]}${(iphoneNum[2] || '').toLowerCase()}`;

  // Samsung Galaxy A/S/M/F/Z series (with optional "Galaxy", excluding Tab/Watch/Buds/Book)
  const samsung = s.match(/\b(?:samsung\s+)?(?:galaxy\s+)?([asmfz]\d{1,2})([se]|fe)?\b/i);
  if (
    samsung &&
    /\b(?:samsung|galaxy)\b/i.test(s) &&
    !/\b(?:tab|watch|buds|book)\s+[asmfz]\d/i.test(s)
  ) {
    return `galaxy-${samsung[1].toLowerCase()}${(samsung[2] || '').toLowerCase()}`;
  }

  // Xiaomi Redmi / Poco
  const redmi = s.match(/\bredmi\s+(note\s+)?(\d{1,2})([ctsa])?\b/i);
  if (redmi) {
    const note = redmi[1] ? 'note-' : '';
    return `redmi-${note}${redmi[2]}${(redmi[3] || '').toLowerCase()}`;
  }
  const poco = s.match(/\bpoco\s+([xmfc]\d{1,2})\b/i);
  if (poco) return `poco-${poco[1].toLowerCase()}`;

  // Vivo V/Y/X/T series (e.g. "Vivo V80 Dual Sim With Official Warranty" -> "vivo-v80")
  const vivo = s.match(/\bvivo\s+([vyxt]\d{1,3}[a-z]?)\b/i);
  if (vivo) return `vivo-${vivo[1].toLowerCase()}`;

  // Oppo A/Reno/Find/F/K series
  const oppo = s.match(/\boppo\s+(reno|find\s*[xn]|a|f|k)[\s-]*(\d{1,3}[a-z]?)\b/i);
  if (oppo) return `oppo-${oppo[1].replace(/\s+/g, '').toLowerCase()}${oppo[2].toLowerCase()}`;

  // Infinix Hot/Note/Smart/Zero/GT
  const infinix = s.match(/\binfinix\s+(hot|note|smart|zero|gt)[\s-]*(\d{1,2}[a-z]?)\b/i);
  if (infinix) return `infinix-${infinix[1].toLowerCase()}${infinix[2].toLowerCase()}`;

  // Tecno Spark/Camon/Pova/Pop/Phantom
  const tecno = s.match(/\btecno\s+(spark|camon|pova|pop|phantom)[\s-]*(\d{1,2}[a-z]?)\b/i);
  if (tecno) return `tecno-${tecno[1].toLowerCase()}${tecno[2].toLowerCase()}`;

  // Realme C/Note/GT/Narzo/num
  const realme = s.match(/\brealme\s+(c|note|gt|narzo)?[\s-]*(\d{1,3}[a-z]?)\b/i);
  if (realme) return `realme-${(realme[1] || '').toLowerCase()}${realme[2].toLowerCase()}`;

  // Honor X/Magic/num
  const honor = s.match(/\bhonor\s+(magic|x)?[\s-]*(\d{1,3}[a-z]?)\b/i);
  if (honor) return `honor-${(honor[1] || '').toLowerCase()}${honor[2].toLowerCase()}`;

  // OnePlus Nord / num
  const oneplus = s.match(/\boneplus\s+(nord[\s-]*ce|nord)?[\s-]*(\d{1,2}[rt]?)\b/i);
  if (oneplus) return `oneplus-${(oneplus[1] || '').replace(/\s+/g, '').toLowerCase()}${oneplus[2].toLowerCase()}`;

  // Google Pixel
  const pixel = s.match(/\bpixel\s+(\d{1,2}[a]?)\b/i);
  if (pixel) return `pixel-${pixel[1].toLowerCase()}`;

  // Itel A/S/P/Super S
  const itel = s.match(/\bitel\s+(?:super\s+)?([asp]\d{1,3}[a-z]?)\b/i);
  if (itel) return `itel-${itel[1].toLowerCase()}`;

  // ZTE Nubia / Blade
  const zte = s.match(/\bzte\s+(?:nubia|blade)\s+([va]\d{1,3}[a-z]?)\b/i);
  if (zte) return `zte-${zte[1].toLowerCase()}`;

  // Nothing Phone
  const nothing = s.match(/\bnothing\s+phone\s*\(?(\d{1,2}[a]?)\)?/i);
  if (nothing) return `nothing-phone${nothing[1].toLowerCase()}`;

  // QCY / earbuds (e.g., QCY T13, T13 Pro, T20)
  const qcy = s.match(/\bqcy\s+([a-z]{1,2}\d{1,3})\b/i);
  if (qcy) return `qcy-${qcy[1].toLowerCase()}`;

  return null;
}

function extractTierModifiers(text: string): string[] {
  const s = text.toLowerCase();
  const mods = new Set<string>();

  if (/\bpro\s*max\b/i.test(s)) mods.add('pro_max');
  if (/\bpro\s*\+/i.test(s) || /\bpro\s*plus\b/i.test(s)) mods.add('pro_plus');
  if (/\bpro\b/i.test(s)) mods.add('pro');
  if (/\bplus\b/i.test(s)) mods.add('plus');
  if (/\bultra\b/i.test(s)) mods.add('ultra');
  if (/\blite\b/i.test(s)) mods.add('lite');
  if (/\bmini\b/i.test(s)) mods.add('mini');
  if (/\bfe\b/i.test(s)) mods.add('fe');
  if (/\bse\b/i.test(s)) mods.add('se');
  if (/\bair\b/i.test(s) && /\b(?:iphone|macbook|ipad)\b/i.test(s)) mods.add('air');
  if (/\bfold\b/i.test(s)) mods.add('fold');
  if (/\bflip\b/i.test(s)) mods.add('flip');
  if (/\bduo\b/i.test(s)) mods.add('duo');
  if (/\bnote\b/i.test(s) && /\b(?:redmi|xiaomi|infinix|galaxy|samsung)\b/i.test(s)) mods.add('note');
  if (/\b5g\b/i.test(s)) mods.add('5g');
  if (/\b4g\b/i.test(s)) mods.add('4g');
  if (/\bnon[\s-]*inverter\b/i.test(s)) mods.add('non_inverter');
  else if (/\binverter\b/i.test(s)) mods.add('inverter');
  if (/\banc\b/i.test(s) || /\bactive\s+noise\s+cancellation\b/i.test(s)) mods.add('anc');

  // Trailing letter differentiators on model numbers (e.g., 17t vs 17, 16e vs 16, a07s vs a07)
  if (/\b(?:redmi|xiaomi|mi)\s+(?:note\s+)?\d{1,2}t\b/i.test(s)) mods.add('t_suffix');
  if (/\biphone\s*\d{1,2}e\b/i.test(s)) mods.add('e_suffix');
  if (/\b(?:galaxy\s+|samsung\s+)?[asmfz]\d{1,2}s\b/i.test(s)) mods.add('s_suffix');

  return Array.from(mods).sort();
}

function extractGenericModelCodes(rawText: string): { codes: string[]; numbers: string[]; fullCodes: string[] } {
  // Strip retailer SKU prefixes like "TM-IPHONEDUO256-STWT" so they never pollute model codes
  const cleaned = rawText
    .replace(/\bTM-[A-Z0-9-]+\b/gi, ' ')
    .replace(/\b\d{4,5}\s*mah\b/gi, ' ')
    .replace(/\b\d{1,2}(?:\.\d)?\s*(?:cft|cubic\s*feet|cu\.?\s*ft\.?|ton|tons|inch|inches|")\b/gi, ' ')
    .replace(/\b(?:19|20)\d{2}\b/g, ' ');

  const codes = new Set<string>();
  const fullCodes = new Set<string>();
  const numbers = new Set<string>();

  // Hyphenated or contiguous mixed alphanumeric tokens (e.g., hrf-538tidga, h43k85ffx, a07, s25, t13)
  const re = /\b([a-z]{1,6}(?:-[a-z0-9]+)+|[a-z]{1,5}\d{1,5}[a-z0-9]{0,8}|\d{2,4}[a-z]{1,4}\d*[a-z]*)\b/gi;
  for (const m of cleaned.matchAll(re)) {
    const raw = m[1].toLowerCase();
    const compact = raw.replace(/-/g, '');
    if (!/[a-z]/.test(compact) || !/\d/.test(compact)) continue;
    if (compact.length < 3 || compact.length > 20) continue;
    if (UNIT_ONLY_CODE_RE.test(compact)) continue;
    if (GENERIC_NON_MODEL_CODES.has(compact)) continue;
    // Skip TV resolution / audio codecs / brand-marketing prefixes
    if (/^(?:hdr|uhd|fhd|usb|bt|wi-?fi|cat|ddr|lpddr|sim|pin|box|gen|v\d)/i.test(compact)) continue;
    // Skip generic "2-door" / "3-year" / "1-year" / "4-in-1"
    if (/^\d{1,2}-?(?:door|year|yr|way|in|pc|pcs|pk|pack|star|stage|speed|blade|jar|slice|cup|burner)/i.test(raw)) continue;

    codes.add(compact);
    if (compact.length >= 6) {
      fullCodes.add(compact);
    }

    const digitMatch = compact.match(/\d{2,4}/);
    if (digitMatch) {
      numbers.add(digitMatch[0]);
    }
  }

  // Also capture explicit standalone model numbers after known series nouns ("iPhone 16", "Redmi 17", "Pixel 9")
  // Guard against watch screen specs like "watch 1 96" (from 1.96" AMOLED)
  for (const m of cleaned.matchAll(/\b(?:iphone|redmi|note|poco|pixel|watch|series)\s+(\d{1,2})\b(?!\s+\d{2}\b)/gi)) {
    numbers.add(m[1]);
  }

  return {
    codes: Array.from(codes).sort(),
    numbers: Array.from(numbers).sort(),
    fullCodes: Array.from(fullCodes).sort(),
  };
}

/**
 * Extract a deterministic hard-attribute IdentitySignature from title + optional URL slug.
 */
export function extractIdentitySignature(
  title: string,
  url?: string | null,
  categorySlug?: string | null
): IdentitySignature {
  const rawTitle = (title || '').replace(/\s+/g, ' ').trim();
  const rawUrl = (url || '').trim();
  const urlText = extractUrlSlugText(rawUrl);
  const rawCombined = [rawTitle, urlText].filter(Boolean).join(' ');
  const combined = normalizeSemanticText(rawCombined);

  const applianceModels = extractApplianceModels(combined);
  const { codes, numbers, fullCodes } = extractGenericModelCodes(combined);
  const laptopSpecs = extractLaptopSpecs(rawCombined);

  // Add normalized appliance codes to modelCodes & fullCodes
  for (const am of applianceModels) {
    const compact = am.fullCode.replace(/-/g, '');
    if (!codes.includes(compact)) codes.push(compact);
    if (am.suffix.length >= 2 && compact.length >= 6 && !fullCodes.includes(compact)) {
      fullCodes.push(compact);
    }
    if (!numbers.includes(am.number)) numbers.push(am.number);
  }

  return {
    rawTitle,
    rawUrl,
    categorySlug: (categorySlug || '').toLowerCase().trim(),
    modelCodes: Array.from(new Set(codes)).sort(),
    exactFullModelCodes: Array.from(new Set(fullCodes)).sort(),
    applianceModels,
    modelNumbers: Array.from(new Set(numbers)).sort(),
    deviceLineKey: extractDeviceLineKey(combined),
    capacityCft: extractCapacityCft(combined),
    tonnage: extractTonnageFromCombined(combined),
    screenInches: extractScreenSizeInches(combined),
    ramGb: extractRamFromTitle(combined),
    storageGb: extractStorageFromTitle(combined),
    gpuTier: laptopSpecs.gpuTier,
    cpuTier: laptopSpecs.cpuTier,
    cpuModel: laptopSpecs.cpuModel,
    packSize: extractPackAndSizeSpec(combined),
    ptaStatus: extractPtaStatus(combined),
    tierModifiers: extractTierModifiers(combined),
    isAccessory: isAccessoryTitle(rawTitle),
  };
}

function toSignature(input: IdentitySignature | IdentityInput): IdentitySignature {
  if ('modelCodes' in input && 'tierModifiers' in input) return input;
  const sig = extractIdentitySignature(input.title, input.url, input.categorySlug);
  if (input.ramGb !== undefined && input.ramGb !== null) sig.ramGb = input.ramGb;
  if (input.storageGb !== undefined && input.storageGb !== null) sig.storageGb = input.storageGb;
  if (input.ptaStatus !== undefined && input.ptaStatus !== null) sig.ptaStatus = input.ptaStatus;
  return sig;
}

const STRICT_DIFFERENTIATOR_TIERS = [
  'pro_max', 'pro_plus', 'pro', 'plus', 'ultra', 'lite', 'mini',
  'fe', 'se', 'air', 'fold', 'flip', 'duo', 'note', 'anc',
  't_suffix', 'e_suffix', 's_suffix',
];

function numericDiffers(a: number | null, b: number | null, tolPct = 0.02): boolean {
  if (a === null || b === null) return false;
  const maxVal = Math.max(a, b);
  return maxVal > 0 && Math.abs(a - b) / maxVal > tolPct;
}

/**
 * Layer 1 Hard-Veto Identity Gate.
 *
 * Returns `{ allowed: false, vetoReason, allVetoReasons }` if ANY immutable
 * attribute conflicts — regardless of fuzzy Dice title similarity.
 */
export function canOffersMatch(
  inputA: IdentitySignature | IdentityInput,
  inputB: IdentitySignature | IdentityInput,
  options?: { priceA?: number | null; priceB?: number | null; skipPriceOutlier?: boolean }
): OfferMatchDecision {
  const a = toSignature(inputA);
  const b = toSignature(inputB);
  const vetoes: IdentityVetoReason[] = [];
  const details: string[] = [];

  const fullCodeSetA = new Set(a.exactFullModelCodes);
  const sharedFullModelCode = b.exactFullModelCodes.filter((c) => fullCodeSetA.has(c));
  const hasExactFullModelCode = sharedFullModelCode.length > 0;

  // ── Veto 0: Accessory vs Main Device ──────────────────────────────────
  if (a.isAccessory !== b.isAccessory) {
    vetoes.push('accessory_mismatch');
    details.push(`accessory=${a.isAccessory} vs ${b.isAccessory}`);
  }

  // ── Veto 1: Conflicting Model Numbers / Appliance Series ──────────────
  let sameApplianceModelAndSeries = false;
  if (a.applianceModels.length > 0 && b.applianceModels.length > 0) {
    // Check shared families (e.g. both 'hrf', both 'hsu', both 'hwm')
    const famsA = new Set(a.applianceModels.map((m) => m.family));
    const sharedFams = b.applianceModels.map((m) => m.family).filter((f) => famsA.has(f));
    if (sharedFams.length > 0) {
      const pairKeysA = new Set(a.applianceModels.map((m) => `${m.family}:${m.number}`));
      const sharedPairs = b.applianceModels.filter((m) => pairKeysA.has(`${m.family}:${m.number}`));
      if (sharedPairs.length === 0) {
        vetoes.push('model_number_mismatch');
        details.push(
          `appliance_model=${a.applianceModels.map((m) => m.fullCode).join('/')} vs ${b.applianceModels.map((m) => m.fullCode).join('/')}`
        );
      } else {
        // For Haier HRF refrigerators with explicit series (EP, EB, IA, IP, IF, ID, TIF, TID),
        // forbid merging different cooling/inverter series (e.g., HRF-438EP vs HRF-438IF, HRF-246EPG vs HRF-246IPGA)
        const sA = new Set(
          a.applianceModels.filter((m) => m.series2).map((m) => `${m.family}:${m.number}:${m.series2}`)
        );
        const sB = new Set(
          b.applianceModels.filter((m) => m.series2).map((m) => `${m.family}:${m.number}:${m.series2}`)
        );
        if (sA.size > 0 && sB.size > 0) {
          const overlap = Array.from(sB).some((k) => sA.has(k));
          if (!overlap) {
            vetoes.push('model_series_mismatch');
            details.push(`series=${Array.from(sA).join('/')} vs ${Array.from(sB).join('/')}`);
          } else {
            sameApplianceModelAndSeries = true;
          }
        }
      }
    }
  } else if (a.deviceLineKey && b.deviceLineKey && a.deviceLineKey !== b.deviceLineKey) {
    vetoes.push('model_number_mismatch');
    details.push(`deviceLine=${a.deviceLineKey} vs ${b.deviceLineKey}`);
  } else if (a.modelNumbers.length > 0 && b.modelNumbers.length > 0) {
    const numSetA = new Set(a.modelNumbers);
    const hasSharedNum = b.modelNumbers.some((n) => numSetA.has(n));
    if (!hasSharedNum && !hasExactFullModelCode) {
      vetoes.push('model_number_mismatch');
      details.push(`modelNumbers=${a.modelNumbers.join('/')} vs ${b.modelNumbers.join('/')}`);
    }
  }

  // ── Veto 2: Conflicting Physical Specs ────────────────────────────────
  // Smart CFT Rounding Rule (Increment 17):
  //   - When brand/model number + series match identically (e.g., HRF-538EP 18 vs 19 CFT,
  //     HRF-538IA 18 vs 19 CFT, HRF-438IF 15 vs 16 CFT), allow <= 1.5 CFT retailer rounding.
  //   - Strictly veto whenever |cftA - cftB| > 1.5 OR model/series differ (9 vs 11, 17 vs 20/24).
  if (a.capacityCft !== null && b.capacityCft !== null) {
    const diff = Math.abs(a.capacityCft - b.capacityCft);
    const maxTol = sameApplianceModelAndSeries || hasExactFullModelCode ? 1.5 : 0.5;
    if (diff > maxTol) {
      vetoes.push('spec_mismatch');
      details.push(`cft=${a.capacityCft} vs ${b.capacityCft}`);
    }
  }
  if (a.tonnage !== null && b.tonnage !== null) {
    const tol = hasExactFullModelCode ? 0.25 : 0.05;
    if (Math.abs(a.tonnage - b.tonnage) > tol) {
      vetoes.push('spec_mismatch');
      details.push(`tonnage=${a.tonnage} vs ${b.tonnage}`);
    }
  }
  // Screen sizes only apply to display/TV/monitor/laptop/tablet/phone categories (never lunch boxes/flasks!)
  const isDisplayCategory =
    !a.categorySlug ||
    ['tvs', 'monitors', 'laptops', 'gaming-laptops', 'tablets', 'mobiles', 'smart-watches', 'electronics'].includes(a.categorySlug);
  if (isDisplayCategory && a.screenInches !== null && b.screenInches !== null && Math.abs(a.screenInches - b.screenInches) > 0.25) {
    vetoes.push('spec_mismatch');
    details.push(`screen=${a.screenInches}" vs ${b.screenInches}"`);
  }
  if (a.ramGb !== null && b.ramGb !== null && a.ramGb !== b.ramGb) {
    vetoes.push('spec_mismatch');
    details.push(`ram=${a.ramGb} vs ${b.ramGb}`);
  }
  if (a.storageGb !== null && b.storageGb !== null && a.storageGb !== b.storageGb) {
    vetoes.push('spec_mismatch');
    details.push(`storage=${a.storageGb} vs ${b.storageGb}`);
  }
  // Laptop GPU / CPU tier isolation (e.g. RTX 5050 vs RTX 5060, i5-13450HX vs i7-13650HX)
  if (a.gpuTier !== null && b.gpuTier !== null && a.gpuTier !== b.gpuTier) {
    vetoes.push('spec_mismatch');
    details.push(`gpu=${a.gpuTier} vs ${b.gpuTier}`);
  }
  if (a.cpuTier !== null && b.cpuTier !== null && a.cpuTier !== b.cpuTier) {
    vetoes.push('spec_mismatch');
    details.push(`cpu=${a.cpuTier} vs ${b.cpuTier}`);
  } else if (a.cpuModel !== null && b.cpuModel !== null && a.cpuModel !== b.cpuModel) {
    vetoes.push('spec_mismatch');
    details.push(`cpuModel=${a.cpuModel} vs ${b.cpuModel}`);
  }
  if (
    numericDiffers(a.packSize.volumeMl, b.packSize.volumeMl) ||
    numericDiffers(a.packSize.weightG, b.packSize.weightG) ||
    numericDiffers(a.packSize.oz, b.packSize.oz) ||
    ((a.packSize.packCount !== null || b.packSize.packCount !== null) &&
      (a.packSize.packCount ?? 1) !== (b.packSize.packCount ?? 1))
  ) {
    vetoes.push('spec_mismatch');
    details.push('packSize mismatch');
  }
  // Increment 14: Official Pakistani phones on PriceOye/Telemart often omit "PTA Approved"
  // while Shophive states it explicitly -> treat null and 'pta' as compatible ('pta').
  // ONLY explicit 'non-pta', 'jv', or 'cpid' must be isolated and vetoed against 'pta'/unmarked!
  const effectivePtaA = a.ptaStatus ?? 'pta';
  const effectivePtaB = b.ptaStatus ?? 'pta';
  if (effectivePtaA !== effectivePtaB) {
    vetoes.push('spec_mismatch');
    details.push(`pta=${a.ptaStatus ?? 'pta(unmarked)'} vs ${b.ptaStatus ?? 'pta(unmarked)'}`);
  }

  // ── Veto 3: Conflicting Tier Modifiers ────────────────────────────────
  const tiersA = new Set(a.tierModifiers);
  const tiersB = new Set(b.tierModifiers);
  let tierConflict: string | null = null;
  for (const mod of STRICT_DIFFERENTIATOR_TIERS) {
    if (tiersA.has(mod) !== tiersB.has(mod)) {
      tierConflict = mod;
      break;
    }
  }
  // 5G vs non-5G (when both are mobile/device context)
  if (!tierConflict && tiersA.has('5g') !== tiersB.has('5g')) {
    const isPhoneLike =
      a.categorySlug === 'mobiles' ||
      b.categorySlug === 'mobiles' ||
      Boolean(a.deviceLineKey) ||
      Boolean(b.deviceLineKey);
    if (isPhoneLike) {
      tierConflict = '5g';
    }
  }
  // Inverter vs Non-Inverter (Increment 17 fix):
  //   - Treat known Haier Non-Inverter series (EP, EB) as compatible with explicit `non_inverter`
  //     AND unmarked E-Star listings (so HRF-438EPB-W Non Inverter === HRF-438EP).
  //   - Strictly veto whenever one side is Inverter and the other is Non-Inverter (or EP/EB).
  if (!tierConflict && !hasExactFullModelCode) {
    const NON_INVERTER_SERIES = new Set(['ep', 'eb']);
    const INVERTER_SERIES = new Set(['ia', 'ip', 'if', 'id', 'tif', 'tid', 'tib']);
    const isNonInvSeriesA = a.applianceModels.some((m) => m.series2 && NON_INVERTER_SERIES.has(m.series2));
    const isNonInvSeriesB = b.applianceModels.some((m) => m.series2 && NON_INVERTER_SERIES.has(m.series2));
    const isInvSeriesA = a.applianceModels.some((m) => m.series2 && INVERTER_SERIES.has(m.series2));
    const isInvSeriesB = b.applianceModels.some((m) => m.series2 && INVERTER_SERIES.has(m.series2));

    const effInvA = tiersA.has('inverter') || isInvSeriesA;
    const effInvB = tiersB.has('inverter') || isInvSeriesB;
    const effNonInvA = tiersA.has('non_inverter') || isNonInvSeriesA;
    const effNonInvB = tiersB.has('non_inverter') || isNonInvSeriesB;

    if ((effInvA && effNonInvB) || (effNonInvA && effInvB)) {
      tierConflict = 'inverter';
    } else if (
      sameApplianceModelAndSeries &&
      (effNonInvA || effNonInvB) &&
      !effInvA &&
      !effInvB
    ) {
      // Both sides are the exact same Non-Inverter series (e.g. HRF-438EPB-W Non Inverter vs HRF-438EP) -> COMPATIBLE!
    } else if (
      sameApplianceModelAndSeries &&
      (effInvA || effInvB) &&
      !effNonInvA &&
      !effNonInvB
    ) {
      // Both sides are the exact same Inverter series (e.g. HRF-538IA vs HRF-538IARA+) -> COMPATIBLE!
    } else if (
      (effInvA !== effInvB) &&
      (a.applianceModels.length > 0 || b.applianceModels.length > 0)
    ) {
      tierConflict = 'inverter';
    }
  }
  if (tierConflict) {
    vetoes.push('tier_mismatch');
    details.push(`tier=${tierConflict}`);
  }

  // ── Veto 4: Smart Tiered Price-Outlier Circuit Breaker (Increment 15) ──
  //   - Exact full alphanumeric model code (e.g. HSU-19HFAB === HSU-19HFAB): exempt from spread veto.
  //   - Exact deviceLineKey + identical tierModifiers (e.g. qcy-t13 + anc) on budget items (< Rs. 15,000):
  //     allow up to 1.85x (covers normal Rs. 4,499 vs Rs. 6,999 retail spread on earbuds/gadgets).
  //   - All other cases (>= Rs. 15,000 or non-exact model): strict 1.45x spread.
  const pA = options?.priceA;
  const pB = options?.priceB;
  if (
    !options?.skipPriceOutlier &&
    typeof pA === 'number' &&
    typeof pB === 'number' &&
    pA > 0 &&
    pB > 0
  ) {
    const minP = Math.min(pA, pB);
    const maxP = Math.max(pA, pB);
    const ratio = maxP / minP;
    const sameExactDeviceAndTiers = Boolean(
      a.deviceLineKey &&
      a.deviceLineKey === b.deviceLineKey &&
      a.tierModifiers.join('|') === b.tierModifiers.join('|')
    );
    const maxAllowedRatio = sameExactDeviceAndTiers && minP < 15_000 ? 1.85 : 1.45;
    if (ratio > maxAllowedRatio && !hasExactFullModelCode) {
      vetoes.push('price_outlier_spread');
      details.push(`priceRatio=${ratio.toFixed(2)} > ${maxAllowedRatio.toFixed(2)} (${pA} vs ${pB})`);
    }
  }

  const dedupedVetoes = Array.from(new Set(vetoes));
  if (dedupedVetoes.length > 0) {
    return {
      allowed: false,
      vetoReason: dedupedVetoes[0],
      allVetoReasons: dedupedVetoes,
      details: details.join('; '),
      hasExactFullModelCode,
    };
  }

  return {
    allowed: true,
    allVetoReasons: [],
    hasExactFullModelCode,
  };
}

/**
 * Map a granular category slug into a compatible Cross-Category Family so
 * store-level category drift never blocks genuine matches (Increment 15).
 */
export function resolveCategoryFamily(categorySlug: string | null | undefined, title?: string): string {
  const cat = (categorySlug || '').toLowerCase().trim();
  const low = (title || '').toLowerCase();
  if (cat === 'mobiles' || cat === 'smartphones') return 'mobile';
  if (cat === 'smart-watches' || cat === 'smartwatches' || cat === 'wearables' || cat === 'watches') return 'wearables';
  if (cat === 'headphones-audio' || cat === 'earbuds' || cat === 'speakers' || cat === 'audio' || cat === 'mobile-accessories') {
    return 'audio';
  }
  if (cat === 'laptops' || cat === 'gaming-laptops' || cat === 'tablets' || cat === 'monitors' || cat === 'computer-accessories' || cat === 'desktops') {
    return 'computing';
  }
  if (
    cat === 'refrigerators' ||
    cat === 'air-conditioners' ||
    cat === 'washing-machines' ||
    cat === 'kitchen-appliances' ||
    cat === 'kitchen' ||
    cat === 'microwave-ovens' ||
    cat === 'iron-steamers' ||
    cat === 'vacuum-cleaners' ||
    cat === 'water-dispensers' ||
    cat === 'home-appliances' ||
    cat === 'appliances' ||
    cat === 'tvs'
  ) {
    return 'appliances';
  }
  if (cat === 'electronics' && /\b(?:led\s*tv|qled|oled|smart\s*tv|google\s*tv|uhd\s*tv)\b/.test(low)) {
    return 'appliances';
  }
  if (cat === 'electronics' && /\b(?:earbuds?|earphones?|airbuds?|headphones?|speaker|soundbar)\b/.test(low)) {
    return 'audio';
  }
  return cat || 'other';
}

const OPTIONAL_MOBILE_SUBBRAND_PREFIXES = /^(?:galaxy)-/;

/**
 * Build a deterministic semantic entity blocking key shared by the Cross-Store
 * Recall Linker and unit tests:
 *   - "QCY T13 ANC Wireless Earphones"      -> "qcy|audio|t13-anc"
 *   - "Samsung S26 Ultra"                   -> "samsung|mobiles|s26-ultra"
 *   - "Samsung Galaxy S26 Ultra 12 256GB"   -> "samsung|mobiles|s26-ultra"
 */
export function buildSemanticBlockingKey(
  brandSlug: string,
  categorySlug: string | null | undefined,
  title: string,
  url?: string | null
): string | null {
  const brand = (brandSlug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!brand) return null;
  const sig = extractIdentitySignature(title, url, categorySlug);
  if (sig.isAccessory) return null;
  const family = resolveCategoryFamily(categorySlug, title);
  const blockCategory = family === 'mobile' ? 'mobiles' : family;

  if (sig.deviceLineKey) {
    // Strip redundant brand prefix and optional marketing sub-brand words (e.g. "galaxy-s26" -> "s26", "qcy-t13" -> "t13")
    let coreLine = sig.deviceLineKey.startsWith(`${brand}-`)
      ? sig.deviceLineKey.slice(brand.length + 1)
      : sig.deviceLineKey;
    if (family === 'mobile') {
      coreLine = coreLine.replace(OPTIONAL_MOBILE_SUBBRAND_PREFIXES, '');
    }
    const modSuffix = sig.tierModifiers.filter((m) =>
      ['pro_max', 'pro_plus', 'pro', 'plus', 'ultra', 'lite', 'mini', 'fe', 'se', 'air', 'fold', 'flip', 'duo', 'note', '5g', 'anc', 't_suffix', 'e_suffix', 's_suffix'].includes(m)
    );
    const keyPart = [coreLine, ...modSuffix].join('-');
    return `${brand}|${blockCategory}|${keyPart}`;
  }
  return null;
}

/**
 * Increment 16: Deterministic device-type discriminator used inside the
 * category-agnostic global product graph so a TV never shares a bucket with a
 * Soundbar/Home Theater, and a Galaxy Tab/Watch/Buds never collides with a phone.
 */
export function classifyDeviceType(title: string, url?: string | null): string {
  const combined = `${title || ''} ${extractUrlSlugText(url)}`.toLowerCase();
  if (
    /\b(?:replacement\s+filter|hepa\s+filter)\b|\bpurifier\b.{0,40}\bfilters?\b/.test(
      combined
    )
  ) {
    return 'filter';
  }
  if (/\b(?:soundbar|home\s+theat(?:er|re)|cinema\s+package)\b/.test(combined)) return 'soundbar';
  if (/\b(?:remote\s+control|tv\s+remote|smart\s+remote|voice\s+remote)\b/.test(combined)) return 'remote';
  if (/\b(?:wall\s+mount|tv\s+bracket|wall\s+bracket)\b/.test(combined)) return 'mount';
  if (/\b(?:mouse\s*pad|mousepad)\b/.test(combined)) return 'mousepad';
  if (/\b(?:power\s*adapter|wall\s*charger|charging\s*adapter|gan\s*\d+w\s*charger)\b/.test(combined)) return 'charger';
  if (/\b(?:usb[\s-]*c\s*cable|data\s*cable|charge\s*cable|charging\s*cable|lightning\s*cable)\b/.test(combined)) return 'cable';
  if (/\b(?:power\s*bank|powerbank)\b/.test(combined)) return 'powerbank';
  if (/\b(?:galaxy\s+tab|redmi\s+pad|xiaomi\s+pad|mi\s+pad|matepad|lenovo\s+tab|ipad)\b/.test(combined)) return 'tab';
  if (/\b(?:apple\s+watch|galaxy\s+watch|smart\s*watch|smartwatch|watch\s+ultra|watch\s+series)\b/.test(combined)) return 'watch';
  if (/\b(?:galaxy\s+buds|airpods|earbuds|earphones|headphones|headset|neckband)\b/.test(combined)) return 'buds';
  if (/\b(?:galaxy\s+book|macbook|thinkpad|ideapad|vivobook|zenbook|victus|laptop|notebook)\b/.test(combined)) return 'laptop';
  if (/\b(?:led\s*tv|smart\s*tv|qled|oled|google\s*tv|android\s*tv|uhd\s*tv|mini\s*led\s*tv|television)\b/.test(combined)) return 'tv';
  if (/\b(?:refrigerator|fridge|deep\s*freezer|hrf[\s-]*\d{3})\b/.test(combined)) return 'fridge';
  if (/\b(?:air\s*conditioner|inverter\s*ac|split\s*ac|hsu[\s-]*\d{2})\b/.test(combined)) return 'ac';
  if (/\b(?:washing\s*machine|spin\s*dryer|hwm[\s-]*\d{2,3})\b/.test(combined)) return 'washer';
  if (/\b(?:bluetooth\s+speaker|portable\s+speaker|party\s+speaker|speaker)\b/.test(combined)) return 'speaker';
  if (/\b(?:air\s+purifier)\b/.test(combined)) return 'purifier';
  return 'device';
}

const GLOBAL_MOD_TOKENS = [
  'pro_max', 'pro_plus', 'pro', 'plus', 'ultra', 'lite', 'mini',
  'fe', 'se', 'air', 'fold', 'flip', 'duo', 'note', '5g', 'anc',
  't_suffix', 'e_suffix', 's_suffix',
];

/**
 * Increment 16: Category-Agnostic Global Blocking Key.
 *
 * Completely ignores `category_slug` as a matching boundary so products dumped
 * into catch-all `electronics` / `other` ALWAYS collide with their canonical
 * listing in `mobiles` / `tvs` / `headphones-audio` / etc.:
 *   `${brand}|${isAccessory ? '1' : '0'}|${coreKey}`
 *
 * Examples:
 *   "Vivo V80 Dual Sim With Official Warranty" (electronics) -> "vivo|0|v80"
 *   "Vivo V80" (mobiles)                                      -> "vivo|0|v80"
 *   "Vivo V80 Silicone Case" (electronics)                    -> "vivo|1|v80"
 *   "Samsung S26 Ultra 12 256GB Cobalt Violet Mobile Set"     -> "samsung|0|s26-ultra"
 *   "Samsung Galaxy S26 Ultra"                                -> "samsung|0|s26-ultra"
 *   "Samsung Q70T 75 Inch QLED TV"                            -> "samsung|0|tv|q70t"
 *   "Samsung Q70T 3.1.2 Home Theater Soundbar"                -> "samsung|0|soundbar|q70t"
 */
export function buildGlobalBlockingKey(
  brandSlug: string,
  title: string,
  url?: string | null,
  categorySlug?: string | null
): string | null {
  const brand = (brandSlug || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!brand || brand === 'unknown' || brand === 'generic' || brand === 'unbranded') return null;

  const sig = extractIdentitySignature(title, url, categorySlug);
  const accFlag = sig.isAccessory ? '1' : '0';
  const devType = classifyDeviceType(title, url);
  // Keep non-generic non-phone device types isolated so TV != Soundbar, Purifier != Filter, Watch != Phone
  const typePrefix = devType !== 'device' && devType !== 'buds' ? `${devType}|` : '';

  if (sig.deviceLineKey) {
    let coreLine = sig.deviceLineKey.startsWith(`${brand}-`)
      ? sig.deviceLineKey.slice(brand.length + 1)
      : sig.deviceLineKey;
    coreLine = coreLine.replace(OPTIONAL_MOBILE_SUBBRAND_PREFIXES, '');
    const modSuffix = sig.tierModifiers.filter((m) => GLOBAL_MOD_TOKENS.includes(m));
    const keyPart = [coreLine, ...modSuffix].join('-');
    // For phones (device) / earbuds (buds), omit prefix -> "vivo|0|v80", "samsung|0|s26-ultra", "qcy|0|t13-anc"
    return `${brand}|${accFlag}|${typePrefix}${keyPart}`;
  }

  return null;
}

/**
 * Convenience helper to prevent unused-import drift for prefix checking in auditors.
 */
export function isKnownAppliancePrefix(prefix: string): boolean {
  return KNOWN_APPLIANCE_PREFIXES.has(prefix.toLowerCase());
}
