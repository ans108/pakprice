/**
 * Deterministic TV Series & Screen-Size Normalizer (Parent-Child TV Catalog Model).
 *
 * Maps store-specific TV titles across major Pakistani retailers into:
 *   - Parent identity: (brand, subBrand?, seriesCode) — e.g. ("TCL", null, "S59K"), ("Haier", null, "S80E")
 *   - Child size variant: screenSizeInches — e.g. 32, 40, 43, 50, 55, 65, 75, 85, 98
 *
 * Normalization guarantees:
 *   - Strips resolution-only panel suffixes on Haier TVs (FX/FUX/FFX/UX) so FHD 32" and 4K 43"-75"
 *     group under ONE parent series:
 *       H32S80EFX + H43S80EUX + H50S80EUX + H75S80EUX -> S80E
 *       K85FX + K85FUX + K85FFX -> K85
 *   - Strictly isolates distinct generations/tiers:
 *       S80E != S80G (S80GFX) != S800 (S800UX) != S800 PRO (H50S800UX PRO)
 *   - Provides pickMajorityPanelType() so a single store typo ("OLED" on a QLED series)
 *     cannot hijack the canonical parent product title.
 *
 * HARD GUARDRAIL:
 *   Two TV offers with different screenSizeInches MUST NEVER merge into the same variant.
 *   Listings with no detectable screen size (e.g. "Tcl S51K Fhd Google Tv") return
 *   screenSizeInches = null and MUST stay in an isolated unspecified bucket.
 */

export interface TvIdentity {
  /** Standard TV diagonal size in inches (e.g. 24, 32, 40, 43, 50, 55, 65, 75, 85, 98), or null */
  screenSizeInches: number | null;
  /** Normalized series code with leading size digits and resolution-only suffixes stripped (e.g. "S51K", "S80E", "K85", "S800 PRO") */
  seriesCode: string | null;
  /** Canonical full model code when both size and series are known (e.g. "43S51K", "75S80E") */
  canonicalModelCode: string | null;
  /** Sub-brand qualifier when distinct (e.g. "iFFALCON") */
  subBrand: string | null;
  /** Tier qualifier (e.g. "PRO", "PLUS", "MAX", "ULTRA") kept strictly separate from non-tier siblings */
  tier: string | null;
  /** Generation/mark qualifier (e.g. "M2", "M3" for M2 / Mark 2 / II) kept strictly separate from base series */
  generation?: string | null;
  /** Clean panel label for display titles (e.g. "QD-Mini LED", "QLED", "OLED", "LED") */
  panelType: string | null;
  /** True when the listing looks like an accessory (mount, remote, cable, TV box, soundbar) */
  isAccessory: boolean;
  /** Parent grouping key: "<brand>|<subBrand>|<seriesCode>", or null when seriesCode or brand is absent */
  parentGroupKey: string | null;
  /** Clean parent display title (e.g. "Haier S80E QLED Smart TV"), or null */
  parentTitle: string | null;
  /** Deterministic variant key (e.g. "32in", "43in", or "unspecified") */
  variantKey: string;
  /** Clean user-facing pill label (e.g. '32"', '43"', or "Unspecified Size") */
  variantLabel: string;
}

export const VALID_TV_SIZES = new Set([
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

const PANEL_TIE_PRIORITY: Record<string, number> = {
  'QD-Mini LED': 9,
  'Mini LED': 8,
  QLED: 7,
  QNED: 6,
  NanoCell: 5,
  ULED: 4,
  OLED: 3, // Lower tie priority than QLED so a 1-vs-1 typo never renames QLED -> OLED
  DLED: 2,
  UHD: 1,
  LED: 0,
};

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

export function detectTvPanelType(text: string): string | null {
  if (/\b(?:sqd|qd)[\s-]*mini[\s-]*led\b/i.test(text)) return 'QD-Mini LED';
  if (/\bmini[\s-]*q?led\b/i.test(text)) return 'Mini LED';
  if (/\bqned\b/i.test(text)) return 'QNED';
  if (/\bqled\b/i.test(text)) return 'QLED';
  if (/\buled\b/i.test(text)) return 'ULED';
  if (/\b(?:nano\s*cell|nanocell)\b/i.test(text)) return 'NanoCell';
  if (/\boled\b/i.test(text)) return 'OLED';
  if (/\bdled\b/i.test(text)) return 'DLED';
  if (/\bled\b/i.test(text)) return 'LED';
  return null;
}

/**
 * Selects the canonical panel type for a TV series via majority vote across all child
 * titles/offers. Prevents a single store typo (e.g., "OLED" on a QLED line) from renaming
 * the parent series.
 */
export function pickMajorityPanelType(votes: Array<string | null | undefined>): string | null {
  const counts = new Map<string, number>();
  for (const raw of votes) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    counts.set(trimmed, (counts.get(trimmed) || 0) + 1);
  }
  if (counts.size === 0) return null;

  const ranked = Array.from(counts.entries()).sort(([panelA, countA], [panelB, countB]) => {
    // Prefer specific panel technologies over generic "LED" if non-LED has meaningful support (>= 2 votes or >= 40%)
    if (countA !== countB) return countB - countA;
    return (PANEL_TIE_PRIORITY[panelB] ?? 0) - (PANEL_TIE_PRIORITY[panelA] ?? 0);
  });

  // If generic "LED" narrowly beat "QLED" (e.g. generic "LED TV" titles vs explicit "QLED" titles),
  // prefer the specific panel when it has at least 2 votes and >= 30% of total votes.
  const totalVotes = Array.from(counts.values()).reduce((a, b) => a + b, 0);
  if (ranked[0][0] === 'LED' && ranked.length > 1) {
    const bestSpecific = ranked.find(
      ([p, c]) => p !== 'LED' && p !== 'OLED' && p !== 'DLED' && (c >= 2 || c / totalVotes >= 0.3)
    );
    if (bestSpecific) return bestSpecific[0];
  }

  return ranked[0][0];
}

/**
 * Normalizes Haier TV resolution-only suffixes (FX / FUX / FFX / UX) so smaller FHD panels
 * and larger 4K UHD panels of the same series group cleanly while preserving distinct tiers/generations:
 *   S80EFX -> S80E, S80EUX -> S80E
 *   S80GFX -> S80G (stays distinct from S80E!)
 *   K85FX  -> K85,  K85FUX -> K85, K85FFX -> K85
 *   S800UX -> S800 (stays distinct from S80E and S80G!)
 *   S8000UG -> S8000UG (untouched)
 */
export function normalizeHaierSeriesResolutionSuffix(series: string): string {
  const upper = series.toUpperCase().trim();
  // Match longer resolution suffixes first (FFX/FUX) via non-greedy [A-Z]?? so K85FUX/K85FFX -> K85 (not K85F),
  // while S80EFX/S80EUX -> S80E, S80GFX -> S80G, and S800UX -> S800.
  const m = upper.match(/^([A-Z]\d{2,3}[A-Z]??)(?:FFX|FUX|FX|UX)$/);
  if (m && m[1]) {
    return m[1];
  }
  return upper;
}

/**
 * Extracts an explicit generation/mark suffix (e.g. M2, Mark 2, Mark II, Mk 2, II -> "M2";
 * M3, Mark 3, III -> "M3") so newer-generation models like Sony K55XR80M2 (Bravia 8 II)
 * are NEVER merged into the base series (e.g. XR80 / K55XR80E51).
 *
 * Carefully ignores 2+ digit series codes like Haier M80/M95 and non-generation Roman numerals.
 */
export function extractTvGenerationSuffix(text: string): string | null {
  if (!text) return null;

  // 1. Embedded suffix right after a digit inside a model code (e.g. K55XR80M2, XR80M2, XR80MK2)
  const embedded = text.match(/\b[A-Z]{0,4}\d{2,4}[A-Z]{0,4}\d*(M|MK)([2-9])\b/i);
  if (embedded?.[2]) {
    return `M${embedded[2]}`;
  }

  // 2. Explicit Mark / Mk phrase (e.g. "Mark 2", "Mark II", "Mk-2", "Mk III")
  const mark = text.match(/\b(?:mark|mk)[\s-]*(III|II|[2-9])\b/i);
  if (mark?.[1]) {
    const token = mark[1].toUpperCase();
    if (token === 'II') return 'M2';
    if (token === 'III') return 'M3';
    return `M${token}`;
  }

  // 3. Standalone M2..M9 token (e.g. "XR80 M2") — exclude lowercase/measurement contexts
  const standaloneM = text.match(/(?:^|[\s\-_/(])(M[2-9])(?=$|[\s\-_/):.,])/);
  if (standaloneM?.[1]) {
    return standaloneM[1];
  }

  // 4. Case-sensitive standalone Roman numeral II / III (e.g. "Bravia 8 II", "Sony XR80 II")
  const roman = text.match(/(?<!\b(?:class|type|level|tier|part|phase|hdmi|usb|dolby|hdr)\s)\b(III|II)\b/);
  if (roman?.[1]) {
    return roman[1] === 'II' ? 'M2' : 'M3';
  }

  return null;
}

/**
 * Extracts an explicit model-level tier suffix (PRO / PLUS / MAX / ULTRA) appearing right
 * after a TV model code, ignoring processor/marketing terms like "AiPQ Pro" or "Pro NXTVISION".
 */
function extractModelTier(text: string): string | null {
  const m = text.match(
    /\b(?:[A-Z]{1,3}-?\d{2,3}[A-Z]\d{1,4}[A-Z0-9]{0,4}|[A-Z]\d{2,4}[A-Z0-9]{0,4})[\s\-_]+(PRO|PLUS|MAX|ULTRA)\b/i
  );
  if (!m?.[1]) return null;
  const before = text.slice(0, m.index ?? 0);
  // Ignore processor descriptors like "AiPQ Pro"
  if (/\b(?:aipq|tsr|dolby|hdr|audio)\s*$/i.test(before)) return null;
  return m[1].toUpperCase();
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
): { size: number | null; series: string | null; isHaierPattern?: boolean } {
  const bLow = (brand || '').toLowerCase();

  // 1. Samsung: UA43DU7000, QA55Q60D, UA55U8000FUSMM, UE50CU7000
  if (!bLow || bLow.includes('samsung')) {
    const m = text.match(/\b(?:UA|QA|UE|QE|UN|QN)-?(\d{2,3})([A-Z][A-Z0-9]{2,9})\b/i);
    if (m) {
      const size = parseInt(m[1], 10);
      if (isValidTvSize(size)) {
        const stripped = m[2].toUpperCase().replace(/(?:FUSMM|USMM|UXMM|UMX|FUX|AK|AR)$/, '');
        const series = normalizeSeriesToken(stripped) || normalizeSeriesToken(m[2]);
        if (series) return { size, series };
      }
    }
  }

  // 2. Haier: H32S80EFX, H43S80EUX, H75S80EUX, H40K85FFX, H50S800UX, LE43K6600, H65M95EUX
  if (!bLow || bLow.includes('haier')) {
    const m = text.match(/\b(?:H|LE)-?(\d{2,3})([A-Z]\d{2,4}[A-Z0-9]{0,4})\b/i);
    if (m) {
      const size = parseInt(m[1], 10);
      const rawSeries = normalizeSeriesToken(m[2]);
      if (isValidTvSize(size) && rawSeries) {
        return { size, series: normalizeHaierSeriesResolutionSuffix(rawSeries), isHaierPattern: true };
      }
    }
    // Haier standalone model code without embedded size (e.g. "S80EFX", "S80EUX", "K85FX", "K85FUX", "S800UX")
    const hm = text.match(/\b([SKM]\d{2,3}[A-Z]?(?:FFX|FUX|FX|UX))\b/i);
    if (hm) {
      const rawSeries = normalizeSeriesToken(hm[1]);
      if (rawSeries) {
        return { size: null, series: normalizeHaierSeriesResolutionSuffix(rawSeries), isHaierPattern: true };
      }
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

  // 4. Sony: KD-55X75K, XR-65X90L, K-65S30, KDL-43W660G, K55XR80E51, K55XR80M2, K75XR50
  if (!bLow || bLow.includes('sony')) {
    const m = text.match(/\b(?:KD|XR|KDL|K)-?(\d{2,3})([A-Z]{1,2}\d{2,4}[A-Z0-9]{0,4})\b/i);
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
    if (/^(?:IN|INCH|INCHES|CM|MM|KG|HZ|W|GB|TB|MB|LED|QLED|OLED|UHD|FHD|HD|TV|K|P|NITS|FPS|DB|MS)$/.test(rawSuffix)) {
      continue;
    }
    const rawSeries = normalizeSeriesToken(rawSuffix);
    if (rawSeries) {
      const series = bLow.includes('haier') ? normalizeHaierSeriesResolutionSuffix(rawSeries) : rawSeries;
      return { size, series };
    }
  }

  // 8. Standalone series code with no embedded size (e.g. "(S59K)", "(S5K)", "Tcl S51K Fhd Google Tv", "Samsung Q70T 75 Inch")
  const parenMatches = [...text.matchAll(/\(([A-Z]{1,4}\d{1,4}[A-Z0-9]{0,3})\)/gi)];
  for (const pm of parenMatches) {
    const rawSeries = normalizeSeriesToken(pm[1]);
    if (rawSeries) {
      const series = bLow.includes('haier') ? normalizeHaierSeriesResolutionSuffix(rawSeries) : rawSeries;
      return { size: null, series };
    }
  }

  const standaloneTokens = text.split(/[\s,;|/()[\]]+/).filter(Boolean);
  for (const tok of standaloneTokens) {
    if (!/^(?:[A-Z]{1,2}\d[A-Z0-9]{1,5}|(?:DU|CU|TU|AU|BU|RU|NU|MU|QN|Q|S|C|P|T|A|X|W|U|E|K|G|H|D)\d{1,4}[A-Z]{0,3})$/i.test(tok)) {
      continue;
    }
    if (/^(?:4K|8K|2K|3D|H264|H265|S90|VRR|A53|A55|A73|G52|G57)$/i.test(tok)) continue;
    const rawSeries = normalizeSeriesToken(tok);
    if (rawSeries) {
      const series = bLow.includes('haier') ? normalizeHaierSeriesResolutionSuffix(rawSeries) : rawSeries;
      return { size: null, series };
    }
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
  const panelType = detectTvPanelType(cleanTitle) || detectTvPanelType(cleanUrlSlug);

  // Detect pure accessory listings (wall mounts, remotes, HDMI cables, streaming boxes, soundbars)
  const isAccessory = ACCESSORY_ONLY_RE.test(cleanTitle);
  if (isAccessory && !/\b(?:smart\s*tv|led\s*tv|qled\s*tv|oled\s*tv|google\s*tv|android\s*tv|4k\s*tv|uhd\s*tv|television)\b/i.test(cleanTitle)) {
    return {
      screenSizeInches: null,
      seriesCode: null,
      canonicalModelCode: null,
      subBrand,
      tier: null,
      generation: null,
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

  const baseSeriesCode = fromTitleModel.series || fromUrlModel.series || null;
  const embeddedSize = fromTitleModel.size ?? fromUrlModel.size ?? null;
  const explicitSize = explicitTitleSize ?? extractExplicitInches(cleanUrlSlug);

  // Strict tier & generation isolation:
  //   - PRO / PLUS / MAX / ULTRA (e.g. H50S800UX PRO stays separate from S800UX)
  //   - M2 / Mark 2 / II (e.g. Bravia 8 II / XR80 Mark 2 stays separate from XR80)
  const tier = baseSeriesCode ? extractModelTier(cleanTitle) || extractModelTier(cleanUrlSlug) : null;
  const generation = baseSeriesCode
    ? extractTvGenerationSuffix(cleanTitle) || extractTvGenerationSuffix(cleanUrlSlug)
    : null;
  let seriesCode = baseSeriesCode;
  if (seriesCode && generation) {
    const genInBase = extractTvGenerationSuffix(seriesCode);
    if (!genInBase) {
      seriesCode = `${seriesCode} ${generation}`;
    }
  }
  if (seriesCode && tier && !seriesCode.toUpperCase().endsWith(tier)) {
    seriesCode = `${seriesCode} ${tier}`;
  }

  // HARD GUARDRAIL: Never pick between conflicting embedded vs explicit screen sizes.
  let screenSizeInches: number | null = null;
  if (explicitSize !== null && embeddedSize !== null && explicitSize !== embeddedSize) {
    screenSizeInches = null;
  } else {
    screenSizeInches = explicitSize ?? embeddedSize ?? null;
  }

  const canonicalModelCode =
    screenSizeInches !== null && baseSeriesCode !== null
      ? `${screenSizeInches}${baseSeriesCode}${tier ? `-${tier}` : ''}`
      : seriesCode;

  const brandKey = detectedBrand ? detectedBrand.toLowerCase().replace(/[^a-z0-9]+/g, '') : null;
  const subKey = subBrand ? subBrand.toLowerCase() : '';
  const seriesKey = seriesCode ? seriesCode.toLowerCase().replace(/\s+/g, '-') : null;
  const parentGroupKey =
    brandKey && seriesKey ? `${brandKey}|${subKey}|${seriesKey}` : null;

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
    tier,
    generation,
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
