/**
 * Increment 15 — Semantic Technical Synonym Normalizer & Laptop GPU/CPU Extractor
 *
 * Pure, zero-I/O normalizer applied BEFORE extracting identitySignature,
 * tierModifiers, baseModelKey, and cross-store blocking keys so equivalent
 * Pakistani retailer phrasing ("Active Noise Cancelling" vs "ANC",
 * "Earphones" vs "Earbuds", "Smart Watch" vs "Smartwatch") always resolves
 * identically, while laptop GPU/CPU differences ("RTX 5050" vs "RTX 5060",
 * "i5-13450HX" vs "i7-13650HX") stay strictly isolated.
 */

export interface LaptopHardwareSpecs {
  /** Normalized GPU tier (e.g., 'rtx5050', 'rtx5060', 'rtx4050', 'rtx3050ti', 'rx7600') */
  gpuTier: string | null;
  /** Normalized CPU tier family (e.g., 'i5', 'i7', 'ryzen5', 'ryzen7', 'ultra7', 'm3', 'm4pro') */
  cpuTier: string | null;
  /** Exact CPU SKU/model when present (e.g., 'i5-13450hx', 'i7-13650hx') */
  cpuModel: string | null;
}

const SEMANTIC_SYNONYMS: ReadonlyArray<[RegExp, string]> = [
  // Noise cancellation & wireless audio
  [/\bhybrid\s+anc\b/gi, 'anc'],
  [/\bactive\s+noise\s+cancell?(?:ing|ation)\b/gi, 'anc'],
  [/\benvironmental\s+noise\s+cancell?(?:ing|ation)\b/gi, 'enc'],
  [/\btrue\s+wireless(?:\s+stereo)?\b/gi, 'tws'],
  [/\bin[-\s]ear\s+buds?\b/gi, 'earbuds'],
  [/\b(?:earphones?|airbuds?|earpods?)\b/gi, 'earbuds'],
  [/\bbluetooth\b/gi, 'bt'],
  // Wearables & power
  [/\bsmart\s+watch(?:es)?\b/gi, 'smartwatch'],
  [/\bpower\s+bank\b/gi, 'powerbank'],
  // Displays & resolutions
  [/\bfull\s+hd\b/gi, 'fhd'],
  [/\bultra\s+hd\b/gi, 'uhd'],
  [/\bquad\s+hd\b/gi, 'qhd'],
  // Appliances
  [/\bcubic\s*feet\b|\bcu\.?\s*ft\.?\b/gi, 'cft'],
  [/\bwater\s+dispenser\b/gi, 'dispenser'],
];

/**
 * Normalize equivalent technical phrases while preserving case-insensitive model tokens.
 */
export function normalizeSemanticText(raw: string | null | undefined): string {
  if (!raw) return '';
  let s = String(raw).replace(/\s+/g, ' ').trim();
  for (const [pattern, replacement] of SEMANTIC_SYNONYMS) {
    s = s.replace(pattern, replacement);
  }
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Extract laptop GPU tier, CPU tier, and exact CPU model from a title or URL slug.
 * Safely guards Apple M-series tokens (`m1..m5`) to laptop/tablet/Apple contexts so
 * unrelated screws/sizes ("M4 bolt") are never misread as Apple Silicon.
 */
export function extractLaptopSpecs(raw: string | null | undefined): LaptopHardwareSpecs {
  if (!raw) return { gpuTier: null, cpuTier: null, cpuModel: null };
  const s = String(raw).toLowerCase();

  // GPU: rtx 5050, rtx-5060, rtx5050, gtx 1650 ti, rtx 4070 super, rx 7600
  let gpuTier: string | null = null;
  const gpuMatch = s.match(/\b(rtx|gtx|rx)[\s-]*(\d{3,4})(?:[\s-]*(ti|super|xt))?\b/i);
  if (gpuMatch) {
    gpuTier = `${gpuMatch[1].toLowerCase()}${gpuMatch[2]}${(gpuMatch[3] || '').toLowerCase()}`;
  }

  // CPU exact SKU + tier
  let cpuTier: string | null = null;
  let cpuModel: string | null = null;

  const intelModel = s.match(/\b(i[3579])[\s-]+(\d{4,5}[a-z]{0,2})\b/i);
  if (intelModel) {
    cpuTier = intelModel[1].toLowerCase();
    cpuModel = `${cpuTier}-${intelModel[2].toLowerCase()}`;
  } else {
    const intelTier = s.match(/\bcore[\s-]+(i[3579])\b/i);
    if (intelTier) cpuTier = intelTier[1].toLowerCase();
  }

  if (!cpuTier) {
    const ryzenModel = s.match(/\bryzen[\s-]+([3579])[\s-]+(\d{4}[a-z]{0,2})\b/i);
    if (ryzenModel) {
      cpuTier = `ryzen${ryzenModel[1]}`;
      cpuModel = `ryzen${ryzenModel[1]}-${ryzenModel[2].toLowerCase()}`;
    } else {
      const ryzenTier = s.match(/\bryzen[\s-]+([3579])\b/i);
      if (ryzenTier) cpuTier = `ryzen${ryzenTier[1]}`;
    }
  }

  if (!cpuTier) {
    const ultraModel = s.match(/\bultra[\s-]+([579])[\s-]+(\d{3}[a-z]{0,2})\b/i);
    if (ultraModel) {
      cpuTier = `ultra${ultraModel[1]}`;
      cpuModel = `ultra${ultraModel[1]}-${ultraModel[2].toLowerCase()}`;
    } else {
      const ultraTier = s.match(/\bcore[\s-]+ultra[\s-]+([579])\b/i);
      if (ultraTier) cpuTier = `ultra${ultraTier[1]}`;
    }
  }

  if (!cpuTier && /\b(?:macbook|ipad|imac|mac\s+(?:mini|studio|pro)|apple)\b/i.test(s)) {
    const appleM = s.match(/\b(m[1-5])(?:[\s-]+(pro|max|ultra))?\b/i);
    if (appleM) {
      const suffix = (appleM[2] || '').toLowerCase();
      cpuTier = `${appleM[1].toLowerCase()}${suffix}`;
      cpuModel = cpuTier;
    }
  }

  return { gpuTier, cpuTier, cpuModel };
}
