/**
 * Pure Tiered Priority Queue Scorer for New-Product Discovery.
 *
 * Ensures high-value electronics & major appliances (Tier 1 = 100) are NEVER starved
 * behind low-value accessories, groceries, or cosmetics (Tier 3 = 10) when slicing
 * unseen candidates to `maxPerStore`.
 *
 * Ordering rule: `tierScore DESC, lastmodMs DESC`.
 */

export type DiscoveryTier = 1 | 2 | 3;

export interface DiscoveryScore {
  tier: DiscoveryTier;
  score: 100 | 50 | 10;
  reason: string;
  lastmodMs: number;
}

const ACCESSORY_DEMOTION_RE =
  /\b(?:covers?|back\s+covers?|flip\s+covers?|cases?|pouches?|pouch|sleeves?|bumpers?|protectors?|screen\s+protectors?|screen\s+guards?|hydrogel|tempered\s+glass|protective\s+glass|camera\s+glass|screen\s+glass|glass(?!\s+(?:door|top|shelf|kettle|burner|hob|cooktop|blender|jar))|cables?|data\s+cables?|charging\s+cables?|usb\s+cables?|hdmi\s+cables?|aux\s+cables?|adapters?|connectors?|converters?|dongles?|remotes?|remote\s+controls?|wall\s+mounts?|tv\s+mounts?|mounts?|brackets?|tv\s+stands?|stands?|trolleys?|holders?|tripods?|grips?|watch\s+straps?|watch\s+bands?|straps?|bags?|backpacks?|stickers?|decals?|keychains?|lanyards?|extension\s+cords?|power\s+strips?|power\s+sockets?|surge\s+protectors?|card\s+readers?|docks?|replacements?|spare\s+parts?|dust\s+covers?|ear\s+tips?|ear\s+cushions?|stylus\s+tips?|presenter|laser\s+pen|projector\s+screen|lenses?\s+ring)\b/i;

const PHARMACY_TABLET_GUARD_RE =
  /\b(?:panadol|paracetamol|vitamin|multivitamin|supplement|calcium|capsule|medicine|tablet\s+strip|mg\b|spf|serum|shampoo|soap|lotion|biscuit|chocolate|chips|rice|flour|cooking\s+oil)\b/i;

const CHARGER_CATEGORY_RE =
  /\b(?:mobile\s+car\s+chargers?|car\s+chargers?|mobile\s+chargers?|wall\s+chargers?|wireless\s+chargers?|travel\s+chargers?|gan\s+chargers?|fm\s+transmitters?|chargers?)\b/i;

const TIER1_MOBILE_RE =
  /\b(?:iphone|samsung\s+galaxy|galaxy\s+[aszmfe]\d|xiaomi|redmi|poco|tecno|infinix|oppo|vivo|realme|oneplus|google\s+pixel|pixel|mobiles?|smartphones?|mobile\s+phones?|handsets?)\b/i;

const TIER1_TV_RE =
  /\b(?:qled|oled|uhd|mini\s*led|smart\s+tvs?|google\s+tvs?|led\s+tvs?|android\s+tvs?|inch\s+tvs?|tvs?|televisions?)\b/i;

const TIER1_LAPTOP_TABLET_RE =
  /\b(?:laptops?|macbooks?|thinkpad|ideapad|zenbook|vivobook|probook|elitebook|inspiron|latitude|chromebook|ipads?|tablets?)\b/i;

const TIER1_APPLIANCE_RE =
  /\b(?:air\s+conditioners?|inverter\s+ac|split\s+ac|window\s+ac|floor\s+standing\s+ac|\d(?:\s+\d)?\s+ton\b|\bton\b|refrigerators?|fridges?|deep\s+freezers?|chest\s+freezers?|freezers?|washing\s+machines?|washer\s+dryer|dishwashers?)\b/i;

const TIER1_WEARABLE_AUDIO_GAMING_RE =
  /\b(?:smart\s*watch(?:es)?|apple\s+watch|galaxy\s+watch|earbuds?|airpods?|buds|headphones?|headsets?|playstation|ps[45]|xbox|nintendo\s+switch|monitors?)\b/i;

const TIER2_SMALL_APPLIANCE_TECH_RE =
  /\b(?:microwaves?|air\s+fryers?|water\s+dispensers?|ups\b|inverters?|voltage\s+stabilizers?|stabilizers?|blenders?|juicers?|choppers?|food\s+processors?|toasters?|kettles?|coffee\s+makers?|espresso|steam\s+irons?|irons?|vacuum\s+cleaners?|room\s+heaters?|heaters?|geysers?|ceiling\s+fans?|pedestal\s+fans?|air\s+coolers?|air\s+purifiers?|printers?|scanners?|routers?|mesh\s+wifi|modems?|power\s+banks?|cameras?|dslr|mirrorless|gopro|ssds?|nvme|hard\s+drives?|hdd|ram\b|ddr[45]|motherboards?|gpus?|graphics\s+cards?|cpus?|processors?|speakers?|soundbars?|projectors?|trimmers?|shavers?|hair\s+dryers?|hair\s+straighteners?|chargers?)\b/i;

function normalizeCandidateText(url: string, extraText?: string): string {
  let pathText = String(url || '');
  try {
    const parsed = new URL(pathText);
    pathText = `${parsed.pathname} ${parsed.searchParams.get('q') || ''}`;
  } catch {
    // Allow relative paths or bare slugs in unit tests
  }
  try {
    pathText = decodeURIComponent(pathText);
  } catch {
    // Ignore malformed percent-encoding
  }
  return `${pathText} ${extraText || ''}`
    .toLowerCase()
    .replace(/[-_/.,?&=+]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseLastmodMs(lastmod?: string | number | Date | null): number {
  if (lastmod === null || lastmod === undefined || lastmod === '') return 0;
  if (typeof lastmod === 'number') return Number.isFinite(lastmod) ? lastmod : 0;
  if (lastmod instanceof Date) {
    const t = lastmod.getTime();
    return Number.isFinite(t) ? t : 0;
  }
  const t = Date.parse(String(lastmod));
  return Number.isFinite(t) ? t : 0;
}

/**
 * Scores a candidate discovery URL into Tier 1 (100), Tier 2 (50), or Tier 3 (10).
 * Explicitly demotes accessories (covers, cases, protectors, glass, cables, remotes, stands, brackets)
 * to Tier 3 even when they contain Tier 1 keywords like `iphone` or `tv`.
 */
export function scoreDiscoveryCandidate(
  url: string,
  lastmod?: string | number | Date | null,
  extraText?: string
): DiscoveryScore {
  const text = normalizeCandidateText(url, extraText);
  const lastmodMs = parseLastmodMs(lastmod);

  // Strip benign earbuds phrase ("with ... charging case") before checking accessory demotion
  const textForAccessoryCheck = text.replace(/\bwith\b.{0,30}\bcharging\s+case\b/gi, ' ');
  if (ACCESSORY_DEMOTION_RE.test(textForAccessoryCheck)) {
    return { tier: 3, score: 10, reason: 'accessory_demoted', lastmodMs };
  }

  // Route charger listings (e.g. /mobile-car-chargers/..., /mobile-chargers/...) to Tier 2
  // so the word "mobile" does NOT falsely promote chargers into Tier 1 smartphones.
  if (
    CHARGER_CATEGORY_RE.test(text) &&
    !/\b(?:iphone|samsung\s+galaxy|galaxy\s+[aszmfe]\d|xiaomi|redmi|poco|tecno|infinix|oppo|vivo|realme|oneplus|pixel|laptops?|macbooks?|ipads?|smartphones?)\b/i.test(text)
  ) {
    return { tier: 2, score: 50, reason: 'tier2_small_appliance_tech', lastmodMs };
  }

  // Also explicitly guard standalone "charging case" replacement listings
  if (/\bcharging\s+case\b/i.test(textForAccessoryCheck)) {
    return { tier: 3, score: 10, reason: 'accessory_demoted', lastmodMs };
  }

  // Pharmacy / grocery guard so medical "tablets" never promote into Tier 1 electronics
  const isPharmacyOrGrocery = PHARMACY_TABLET_GUARD_RE.test(text);

  if (TIER1_MOBILE_RE.test(text)) {
    return { tier: 1, score: 100, reason: 'tier1_mobile', lastmodMs };
  }
  if (TIER1_TV_RE.test(text)) {
    return { tier: 1, score: 100, reason: 'tier1_tv', lastmodMs };
  }
  if (!isPharmacyOrGrocery && TIER1_LAPTOP_TABLET_RE.test(text)) {
    return { tier: 1, score: 100, reason: 'tier1_laptop_tablet', lastmodMs };
  }
  if (TIER1_APPLIANCE_RE.test(text)) {
    return { tier: 1, score: 100, reason: 'tier1_major_appliance', lastmodMs };
  }
  if (TIER1_WEARABLE_AUDIO_GAMING_RE.test(text)) {
    return { tier: 1, score: 100, reason: 'tier1_wearable_audio_gaming', lastmodMs };
  }

  if (TIER2_SMALL_APPLIANCE_TECH_RE.test(text)) {
    return { tier: 2, score: 50, reason: 'tier2_small_appliance_tech', lastmodMs };
  }

  return { tier: 3, score: 10, reason: 'tier3_long_tail', lastmodMs };
}

export interface DiscoveryQueueItem {
  url: string;
  lastmodMs?: number;
  extraText?: string;
}

/**
 * Returns a new array sorted strictly by `tierScore DESC, lastmodMs DESC`.
 */
export function sortDiscoveryCandidates<T extends DiscoveryQueueItem>(
  items: T[]
): Array<T & { tier: DiscoveryTier; tierScore: 100 | 50 | 10; tierReason: string }> {
  const scored = items.map((item, idx) => {
    const sc = scoreDiscoveryCandidate(item.url, item.lastmodMs ?? 0, item.extraText);
    return {
      ...item,
      lastmodMs: item.lastmodMs ?? sc.lastmodMs,
      tier: sc.tier,
      tierScore: sc.score,
      tierReason: sc.reason,
      _origIdx: idx,
    };
  });

  scored.sort(
    (a, b) =>
      b.tierScore - a.tierScore ||
      (b.lastmodMs || 0) - (a.lastmodMs || 0) ||
      a._origIdx - b._origIdx
  );

  return scored.map(({ _origIdx, ...rest }) => rest as unknown as T & {
    tier: DiscoveryTier;
    tierScore: 100 | 50 | 10;
    tierReason: string;
  });
}

export function summarizeDiscoveryTiers(
  items: Array<{ tier: DiscoveryTier }>
): { tier1: number; tier2: number; tier3: number } {
  let tier1 = 0;
  let tier2 = 0;
  let tier3 = 0;
  for (const item of items) {
    if (item.tier === 1) tier1++;
    else if (item.tier === 2) tier2++;
    else tier3++;
  }
  return { tier1, tier2, tier3 };
}
