/**
 * Deterministic TV Series & Screen-Size Normalizer (Parent-Child TV Catalog Model).
 *
 * Maps store-specific TV titles across major Pakistani retailers into:
 *   - Parent identity: (brand, subBrand?, seriesCode) — e.g. ("TCL", null, "S59K")
 *   - Child size variant: screenSizeInches — e.g. 32, 40, 43, 50, 55, 65, 75, 85, 98
 *
 * HARD GUARDRAIL:
 *   Two TV offers with different screenSizeInches MUST NEVER merge into the same variant.
 *   Listings with no detectable screen size (e.g. "Tcl S51K Fhd Google Tv") return
 *   screenSizeInches = null and MUST stay in an isolated unspecified bucket.
 */

export interface TvIdentity {
  /** Standard TV diagonal size in inches (e.g. 24, 32, 40, 43, 50, 55, 65, 75, 85, 98), or null */
  screenSizeInches: number | null;
  /** Normalized series code with leading size digits stripped (e.g. "S51K", "S59K", "C655", "DU7000") */
  seriesCode: string | null;
  /** Canonical full model code when both size and series are known (e.g. "43S51K") */
  canonicalModelCode: string | null;
  /** Sub-brand qualifier when distinct (e.g. "iFFALCON") */
  subBrand: string | null;
  /** Clean panel label for display titles (e.g. "QD-Mini LED", "QLED", "OLED", "LED") */
  panelType: string | null;
  /** True when the listing looks like an accessory (mount, remote, cable, TV box, soundbar) */
  isAccessory: boolean;
  /** Parent grouping key: "<brand>|<subBrand>|<seriesCode>", or null when seriesCode or brand is absent */
  parentGroupKey: string | null;
  /** Clean parent display title (e.g. "TCL S51K QLED Smart TV"), or null */
  parentTitle: string | null;
  /** Deterministic variant key (e.g. "32in", "43in", or "unspecified") */
  variantKey: string;
  /** Clean user-facing pill label (e.g. '32"', '43"', or "Unspecified Size") */
  variantLabel: string;
}

const VALID_TV_SIZES = new Set([
  19, 22, 24, 28, 32, 39, 40, 42, 43, 48, 49, 50, 55, 58, 60, 65, 70, 75, 77, 82, 83, 85, 86, 98, 100, 115,
]);

const KNOWN_TV_BRANDS: ReadonlyArray<{ pattern: RegExp; canonical: string }> = [
  { pattern: /\btcl\b/i, canonical: 'TCL' },
  { pattern: /\bsamsung\b/i, canonical: 'Samsung' },
  { pattern: /\bhaier\b/i, canonical: 'Haier' },
  { pattern: /\blg\b/i, canonical: 'LG' },
  { pattern: /\bsony\b/i, canonical: 'Sony' },
  { pattern: /\bhisense\b/i, canonical: 'Hisense' },
  { pattern: /\bdawlance\b/i, canonical: 'Dawlance' },
  { pattern: /\beco\s*star\b/i, canonical: 'EcoStar' },
  { pattern: /\bchanghong\s*ruba\b|\bch[- ]?ruba\b/i, canonical: 'Changhong Ruba' },
  { pattern: /\bpel\b/i, canonical: 'PEL' },
  { pattern: /\borient\b/i, canonical: 'Orient' },
  { pattern: /\bmultynet\b/i, canonical: 'Multynet' },
  { pattern: /\bphilips\b/i, canonical: 'Philips' },
  { pattern: /\bsharp\b/i, canonical: 'Sharp' },
  { pattern: /\bxiaomi\b|\bmi\s+tv\b/i, canonical: 'Xiaomi' },
  { pattern: /\binfinix\b/i, canonical: 'Infinix' },
];

const SERIES_STOPWORDS = new Set([
  '4K', '8K', '2K', 'FHD', 'UHD', 'QLED', 'OLED', 'LED', 'HDR', 'HDR10', 'HDR10P',
  'TV', 'SMART', 'GOOGLE', 'ANDROID', 'WEBOS', 'TIZEN', 'HVA', 'VA', 'IPS', 'HZ',
  '60HZ', '120HZ', '144HZ', '1080P', '2160P', '1920', '1080', '3840', '2160',
  '2022', '2023', '2024', '2025', '2026', '2027', 'VRR', 'ALLM', 'WIFI', 'HDMI',
  'NITS', 'DOLBY', 'DTS', 'EARC', 'ARC', 'AIPQ', 'TSR', 'PRO', 'MAX', 'MINI',
  'USB', 'LAN', 'BT', 'GEN', 'SERIES', 'INCH', 'INCHES', 'MM', 'CM', 'KG',
]);

// Accessory guard that ignores phrases like "with free wall mount"
const ACCESSORY_ONLY_RE =
  /(?<!with\s)(?<!free\s)(?<!includes?\s)\b(?:wall\s*mount(?:\s*bracket)?|tv\s*bracket|tilting\s*mount|swivel\s*mount|tv\s*stand|trolley\s*stand|remote\s*control|replacement\s*remote|hdmi\s*cable|tv\s*box|android\s*box|streaming\s*stick|tv\s*stick|dongle|screen\s*protector|tv\s*cover|dust\s*cover|backlight\s*strip|tv\s*antenna|soundbar|sound\s*bar|home\s*theat(?:er|re))\b/i;

function isValidTvSize(n: number): boolean {
  return Number.isInteger(n) && VALID_TV_SIZES.has(n);
}

function detectBrand(title: string, explicitBrand?: string | null): string | null {
  const b = (explicitBrand || '').trim();
  if (b && !/^(?:unknown|generic|n\/?a|none|unbranded)$/i.test(b)) {
    for (const entry of KNOWN_TV_BRANDS) {
      if (entry.pattern.test(b)) return entry.canonical;
    }
    return b;
  }
  for (const entry of KNOWN_TV_BRANDS) {
    if (entry.pattern.test(title)) return entry.canonical;
  }
  return null;
}

function detectPanelType(text: string): string | null {
  if (/\b(?:sqd|qd)[\s-]*mini[\s-]*led\b/i.test(text)) return 'QD-Mini LED';
  if (/\bmini[\s-]*q?led\b/i.test(text)) return 'Mini LED';
  if (/\bqned\b/i.test(text)) return 'QNED';
  if (/\boled\b/i.test(text)) return 'OLED';
  if (/\bqled\b/i.test(text)) return 'QLED';
  if (/\buled\b/i.test(text)) return 'ULED';
  if (/\b(?:nano\s*cell|nanocell)\b/i.test(text)) return 'NanoCell';
  if (/\bled\b/i.test(text)) return 'LED';
  return null;
}

function normalizeSeriesToken(raw: string): string | null {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
  if (!clean || clean.length < 2 || clean.length > 10) return null;
  if (SERIES_STOPWORDS.has(clean)) return null;
  if (/^\d+$/.test(clean)) return null;
  if (!/[A-Z]/.test(clean) || !/\d/.test(clean)) return null;
  if (/^\d+(?:HZ|GB|TB|MB|W|V|MM|CM|KG|NITS|K|P)$/.test(clean)) return null;
  return clean;
}

function extractExplicitInches(text: string): number | null {
  const matches = [
    ...text.matchAll(/\b(\d{2,3})\s*(?:-?\s*inch(?:es)?\b|\s*in\b|["″'′]{1,2})/gi),
  ];
  const valid = matches
    .map((m) => parseInt(m[1], 10))
    .filter((n) => isValidTvSize(n));
  if (valid.length === 0) return null;
  return valid[0];
}

function extractModelAndEmbeddedSize(
  text: string,
  brand: string | null
): { size: number | null; series: string | null } {
  const bLow = (brand || '').toLowerCase();

  // 1. Samsung: UA43DU7000, QA55Q60D, UA55U8000FUSMM, UE50CU7000
  if (!bLow || bLow.includes('samsung')) {
    const m = text.match(/\b(?:UA|QA|UE|QE|UN|QN)-?(\d{2,3})([A-Z][A-Z0-9]{2,9})\b/i);
    if (m) {
      const size = parseInt(m[1], 10);
      if (isValidTvSize(size)) {
        // Strip regional trailing suffixes like USMM/UXMM/FUSMM/AK/AR only after 4+ model chars
        const stripped = m[2].toUpperCase().replace(/(?:FUSMM|USMM|UXMM|UMX|FUX|AK|AR)$/, '');
        const series = normalizeSeriesToken(stripped) || normalizeSeriesToken(m[2]);
        if (series) return { size, series };
      }
    }
  }

  // 2. Haier: H32K800FX, H50S800UX, LE43K6600, H65M95EUX
  if (!bLow || bLow.includes('haier')) {
    const m = text.match(/\b(?:H|LE)-?(\d{2,3})([A-Z]\d{2,4}[A-Z0-9]{0,4})\b/i);
    if (m) {
      const size = parseInt(m[1], 10);
      const series = normalizeSeriesToken(m[2]);
      if (isValidTvSize(size) && series) return { size, series };
    }
  }

  // 3. LG: OLED55C4PSA, OLED65C3, 55UT8000, 43UR7500, 50NANO77, 65QNED80, 32LQ630
  if (!bLow || bLow.includes('lg')) {
    const oledM = text.match(/\b(OLED)-?(\d{2,3})([A-Z]\d[A-Z0-9]{0,4})\b/i);
    if (oledM) {
      const size = parseInt(oledM[2], 10);
      const core = oledM[3].toUpperCase().replace(/(?:PSA|6LA|PUA|AUA|PTA|PVA|PCA)$/, '');
      const series = normalizeSeriesToken(`OLED${core}`);
      if (isValidTvSize(size) && series) return { size, series };
    }
    const lgM = text.match(/\b(\d{2,3})((?:QNED|NANO|UQ|UR|UT|UP|UN|UM|LQ|LM|LK|LB|LH|SJ|SM|SK)\d{1,4}[A-Z0-9]{0,4})\b/i);
    if (lgM) {
      const size = parseInt(lgM[1], 10);
      const core = lgM[2].toUpperCase().replace(/(?:PSA|6LA|PUA|AUA|PTA|PVA|PCA)$/, '');
      const series = normalizeSeriesToken(core);
      if (isValidTvSize(size) && series) return { size, series };
    }
  }

  // 4. Sony: KD-55X75K, XR-65X90L, K-65S30, KDL-43W660G
  if (!bLow || bLow.includes('sony')) {
    const m = text.match(/\b(?:KD|XR|KDL|K)-?(\d{2,3})([A-Z]\d{2,4}[A-Z0-9]{0,4})\b/i);
    if (m) {
      const size = parseInt(m[1], 10);
      const series = normalizeSeriesToken(m[2]);
      if (isValidTvSize(size) && series) return { size, series };
    }
  }

  // 5. EcoStar: CX-43U872, CX-32U571, CX-50U870
  if (!bLow || bLow.includes('ecostar') || bLow.includes('eco star')) {
    const m = text.match(/\bCX-?(\d{2,3})([A-Z]\d{2,4}[A-Z0-9]{0,3})\b/i);
    if (m) {
      const size = parseInt(m[1], 10);
      const series = normalizeSeriesToken(m[2]);
      if (isValidTvSize(size) && series) return { size, series };
    }
  }

  // 6. Changhong Ruba: L43G7, U55H7, L32H7
  if (!bLow || bLow.includes('changhong') || bLow.includes('ruba')) {
    const m = text.match(/\b[LU]-?(\d{2,3})([A-Z]\d[A-Z0-9]{0,4})\b/i);
    if (m) {
      const size = parseInt(m[1], 10);
      const series = normalizeSeriesToken(m[2]);
      if (isValidTvSize(size) && series) return { size, series };
    }
  }

  // 7. TCL / Hisense / Dawlance / Multynet / general embedded size prefix (e.g. 43S59K, 32S51K, 55C655, 65P755, L49S6500, 55A6N, 65U7N, 43E3A, 65QA9)
  const generalMatches = [
    ...text.matchAll(/\bL?(\d{2,3})([A-Z]{1,2}\d{1,4}[A-Z0-9]{0,3})\b/gi),
  ];
  for (const gm of generalMatches) {
    const size = parseInt(gm[1], 10);
    if (!isValidTvSize(size)) continue;
    const rawSuffix = gm[2].toUpperCase();
    // Skip unit tokens like 43INCH, 55CM, 65KG, 50HZ, 100W, 32GB, 55LED, 65QLED
    if (/^(?:IN|INCH|INCHES|CM|MM|KG|HZ|W|GB|TB|MB|LED|QLED|OLED|UHD|FHD|HD|TV|K|P|NITS|FPS|DB|MS)$/.test(rawSuffix)) {
      continue;
    }
    const series = normalizeSeriesToken(rawSuffix);
    if (series) return { size, series };
  }

  // 8. Standalone series code with no embedded size (e.g. "(S59K)", "(S5K)", "Tcl S51K Fhd Google Tv", "Samsung Q70T 75 Inch", "P615", "C725")
  const parenMatches = [...text.matchAll(/\(([A-Z]{1,4}\d{1,4}[A-Z0-9]{0,3})\)/gi)];
  for (const pm of parenMatches) {
    const series = normalizeSeriesToken(pm[1]);
    if (series) return { size: null, series };
  }

  // Standalone model tokens in title (strictly letter+digit+optional alphanumeric, e.g., S51K, S59K, DU7000, C655, P755, X915, A6N, U7K, E3A, Q70T)
  const standaloneTokens = text.split(/[\s,;|/()[\]]+/).filter(Boolean);
  for (const tok of standaloneTokens) {
    if (!/^(?:[A-Z]{1,2}\d[A-Z0-9]{1,5}|(?:DU|CU|TU|AU|BU|RU|NU|MU|QN|Q|S|C|P|T|A|X|W|U|E|K|G|H|D)\d{1,4}[A-Z]{0,3})$/i.test(tok)) {
      continue;
    }
    // Skip bare resolution/year/marketing tokens
    if (/^(?:4K|8K|2K|3D|H264|H265|S90|VRR|A53|A55|A73|G52|G57)$/i.test(tok)) continue;
    const series = normalizeSeriesToken(tok);
    if (series) return { size: null, series };
  }

  return { size: null, series: null };
}

/**
 * Parses a TV listing title (and optional brand / URL) into a deterministic
 * Parent Series + Screen Size Variant identity.
 */
export function parseTvIdentity(
  title: string,
  brand?: string | null,
  url?: string | null
): TvIdentity {
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim();
  const cleanUrlSlug = (() => {
    if (!url) return '';
    try {
      const u = new URL(url);
      return decodeURIComponent(u.pathname).replace(/[-_/]+/g, ' ');
    } catch {
      return String(url).replace(/[-_/]+/g, ' ');
    }
  })();

  const combinedForCheck = `${cleanTitle} ${cleanUrlSlug}`.trim();
  const detectedBrand = detectBrand(combinedForCheck, brand);
  const subBrand = /\biffalcon\b/i.test(combinedForCheck) ? 'iFFALCON' : null;
  const panelType = detectPanelType(cleanTitle) || detectPanelType(cleanUrlSlug);

  // Detect pure accessory listings (wall mounts, remotes, HDMI cables, streaming boxes, soundbars)
  const isAccessory = ACCESSORY_ONLY_RE.test(cleanTitle);
  if (isAccessory && !/\b(?:smart\s*tv|led\s*tv|qled\s*tv|oled\s*tv|google\s*tv|android\s*tv|4k\s*tv|uhd\s*tv|television)\b/i.test(cleanTitle)) {
    return {
      screenSizeInches: null,
      seriesCode: null,
      canonicalModelCode: null,
      subBrand,
      panelType,
      isAccessory: true,
      parentGroupKey: null,
      parentTitle: null,
      variantKey: 'unspecified',
      variantLabel: 'Unspecified Size',
    };
  }

  const explicitTitleSize = extractExplicitInches(cleanTitle);
  const fromTitleModel = extractModelAndEmbeddedSize(cleanTitle, detectedBrand);
  const fromUrlModel =
    fromTitleModel.series === null || fromTitleModel.size === null
      ? extractModelAndEmbeddedSize(cleanUrlSlug, detectedBrand)
      : { size: null, series: null };

  const seriesCode = fromTitleModel.series || fromUrlModel.series || null;
  const embeddedSize = fromTitleModel.size ?? fromUrlModel.size ?? null;
  const explicitSize = explicitTitleSize ?? extractExplicitInches(cleanUrlSlug);

  // HARD GUARDRAIL: Never pick between conflicting embedded vs explicit screen sizes.
  let screenSizeInches: number | null = null;
  if (explicitSize !== null && embeddedSize !== null && explicitSize !== embeddedSize) {
    screenSizeInches = null;
  } else {
    screenSizeInches = explicitSize ?? embeddedSize ?? null;
  }

  const canonicalModelCode =
    screenSizeInches !== null && seriesCode !== null
      ? `${screenSizeInches}${seriesCode}`
      : seriesCode;

  const brandKey = detectedBrand ? detectedBrand.toLowerCase().replace(/[^a-z0-9]+/g, '') : null;
  const subKey = subBrand ? subBrand.toLowerCase() : '';
  const parentGroupKey =
    brandKey && seriesCode ? `${brandKey}|${subKey}|${seriesCode.toLowerCase()}` : null;

  const parentTitle =
    detectedBrand && seriesCode
      ? [detectedBrand, subBrand, seriesCode, panelType, 'Smart TV']
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
      : null;

  const variantKey = screenSizeInches !== null ? `${screenSizeInches}in` : 'unspecified';
  const variantLabel = screenSizeInches !== null ? `${screenSizeInches}"` : 'Unspecified Size';

  return {
    screenSizeInches,
    seriesCode,
    canonicalModelCode,
    subBrand,
    panelType,
    isAccessory: false,
    parentGroupKey,
    parentTitle,
    variantKey,
    variantLabel,
  };
}

/**
 * Extracts integer screen size in inches from a variant label/model_number
 * (used by PDP VariantSelector to sort TV size pills ascending).
 */
export function extractTvSizeInchesFromVariant(variant: {
  name?: string | null;
  model_number?: string | null;
  normalized_name?: string | null;
}): number | null {
  const name = String(variant.name || '').trim();
  const explicit = extractExplicitInches(name);
  if (explicit !== null) return explicit;

  const model = String(variant.model_number || '').trim();
  if (model) {
    const parsed = parseTvIdentity(model);
    if (parsed.screenSizeInches !== null) return parsed.screenSizeInches;
  }

  const norm = String(variant.normalized_name || '').trim();
  if (norm) {
    const normM = norm.match(/\b(\d{2,3})(?:-?in(?:ch)?)\b/i);
    if (normM) {
      const n = parseInt(normM[1], 10);
      if (isValidTvSize(n)) return n;
    }
  }

  return null;
}
