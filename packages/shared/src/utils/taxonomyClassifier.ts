/**
 * Increment 16 — Deterministic Catch-All Taxonomy Classifier
 *
 * Promotes products dumped by retailers into generic catch-all categories
 * (`electronics`, `other`, `uncategorized`, `general`, `appliances`) to their
 * unambiguous specific PakPrice category slug — NEVER promoting accessories
 * (cases, covers, chargers, cables, filters, mounts, remotes, straps) into
 * main device categories.
 */

import { isAccessoryTitle } from './canonicalTitle';

export const CATCH_ALL_CATEGORIES = new Set([
  'electronics',
  'other',
  'uncategorized',
  'general',
  'appliances',
]);

/**
 * True when a category slug is empty or one of the generic catch-all buckets.
 */
export function isCatchAllCategory(slug: string | null | undefined): boolean {
  const s = (slug || '').toLowerCase().trim();
  return !s || CATCH_ALL_CATEGORIES.has(s);
}

const HARD_NON_DEVICE_ACCESSORY_RE =
  /\b(?:cases?|covers?|back\s*covers?|flip\s*covers?|pouches?|pouch|bumpers?|protectors?|tempered\s*glass|screen\s*guards?|lens\s*guards?|skins?|straps?|watch\s*bands?|stands?|holders?|mounts?|cables?|data\s*cables?|charging\s*cords?|adapters?|chargers?|power\s*banks?|remotes?|stabilizers?|backpacks?|sleeves?|tripods?|gimbals?|stylus|pen\s*tips?|replacement\s*filters?|purifier\s*filters?|air\s*purifier\s*filters?|mouse\s*pads?|mousepads?|ear\s*pads?|ear\s*tips?|brackets?|wall\s*brackets?|cleaning\s*kits?|docking\s*stations?|usb\s*hubs?)\b/i;

const KNOWN_PHONE_PATTERNS: ReadonlyArray<RegExp> = [
  /\biphone\s*(?:\d{1,2}[es]?|duo|fold|flip|air|se)\b/i,
  /\bsamsung\s+(?:galaxy\s+)?[asmfz]\d{1,2}\w*\b/i,
  /\bgalaxy\s+[asmfz]\d{1,2}\w*\b/i,
  /\bvivo\s+[vyxt]\d{1,3}[a-z]?\b/i,
  /\b(?:xiaomi\s+)?redmi\s+(?:note\s+)?\d{1,2}[a-z]?\b/i,
  /\b(?:xiaomi\s+)?redmi\s+[ac]\d{1,2}\b/i,
  /\bpoco\s+[xmfc]\d{1,2}\b/i,
  /\binfinix\s+(?:hot|note|smart|zero|gt)\s*\d{1,2}\w*\b/i,
  /\btecno\s+(?:spark|camon|pova|pop|phantom)\s*\d{1,2}\w*\b/i,
  /\boppo\s+(?:reno|find|a|f|k)\s*\d{1,3}[a-z]?\b/i,
  /\brealme\s+(?:c|gt|note|narzo)?\s*\d{1,3}[a-z]?\b/i,
  /\bhonor\s+(?:x\d{1,2}|magic\s*\d|\d{2,3})\b/i,
  /\boneplus\s+(?:nord\s*\w*|\d{1,2}[rt]?)\b/i,
  /\bgoogle\s+pixel\s+\d{1,2}\w*\b/i,
  /\bnothing\s+phone\s*\(?\d/i,
  /\bitel\s+(?:super\s+)?[asvp]\d{1,3}\w*\b/i,
  /\bsparx\s+(?:neo|edge|ultra|note|s)\s*\d/i,
  /\bdcode\s+(?:cygnal|bold|glow|x)\b/i,
  /\bzte\s+(?:nubia\s+|blade\s+)[va]\d{1,3}/i,
  /\bnokia\s+(?:g|c|xr|\d{3,4})\b/i,
  /\bmotorola\s+(?:edge|moto\s*[ge]|razr)\b/i,
];

const MOBILE_RAM_STORAGE_RE =
  /\b(?:4|6|8|12|16)\s*gb\s*[\/+, ]\s*(?:64|128|256|512)\s*gb\b|\b(?:8|12|16)\s*gb\s*[\/+, ]\s*[12]\s*tb\b/i;

/**
 * Deterministically classify a catch-all product into its true specific PakPrice
 * category slug when unambiguous. Returns `null` when unsure or already specific.
 */
export function classifySpecificCategory(
  title: string,
  url?: string | null,
  currentCategorySlug?: string | null,
  options?: { force?: boolean }
): string | null {
  if (!title || !title.trim()) return null;
  if (!options?.force && !isCatchAllCategory(currentCategorySlug)) {
    return null;
  }

  const text = title.replace(/\s+/g, ' ').trim();
  const low = text.toLowerCase();
  const urlLow = (url || '').toLowerCase();
  const isAcc = isAccessoryTitle(text) || HARD_NON_DEVICE_ACCESSORY_RE.test(text);

  // Exclude explicit purifier filters, home theater packages, watch straps, chargers, cases, etc.
  if (/\b(?:replacement\s+filter|hepa\s+filter)\b|\bpurifier\b.{0,40}\bfilters?\b/i.test(text)) {
    return 'home-appliances';
  }
  if (/\b(?:power\s*bank|wall\s*charger|charging\s*adapter|power\s*adapter|data\s*cable|charging\s*cable|usb[\s-]*c\s*(?:to\s*usb[\s-]*c\s*)?cable|usb\s*hub|docking\s*station|mouse\s*pad|mousepad)\b/i.test(text)) {
    return 'computer-accessories';
  }

  // ── 1. Headphones & Audio (non-accessory; earbuds/headphones/soundbar/speaker) ──
  if (
    !/\b(?:case|cover|pouch|skin|ear\s*tips?|ear\s*pads?|replacement|stand|mount|holder|bracket)\b/i.test(text) &&
    (/\b(?:wireless\s*earbuds?|earbuds?|earphones?|airbuds?|airpods?|headphones?|headsets?|neckbands?|handsfree|tws|soundbars?|bluetooth\s+speakers?|portable\s+speakers?|party\s+speakers?|bookshelf\s+speakers?|subwoofers?)\b/i.test(
      text
    ) ||
      /\/(?:wireless-earbuds|earbuds|headphones|bluetooth-speakers)\b/i.test(urlLow))
  ) {
    // Keep standalone PC gaming headsets distinct? No, audio maps cleanly to headphones-audio unless explicitly gaming accessory
    return 'headphones-audio';
  }

  // ── 2. Smart Watches (strictly exclude straps, bands, cases, chargers) ──
  if (
    !isAcc &&
    !/\b(?:strap|band\s+for|watch\s+band|watch\s+charger|screen\s+guard|glass\s+for|belt)\b/i.test(text) &&
    (/\b(?:smart\s*watch(?:es)?|fitness\s+bands?|apple\s+watch|galaxy\s+watch|watch\s+ultra|watch\s+series|amazfit\s+(?:gtr|gts|bip|t-rex|balance|active|cheetah)|huawei\s+watch|mi\s+band|smart\s+band)\b/i.test(
      text
    ) ||
      /\/smart-watches\b/i.test(urlLow))
  ) {
    return 'smart-watches';
  }

  // ── 3. Tablets (must run before mobiles so "Galaxy Tab S10" doesn't hit phone patterns!) ──
  if (
    !isAcc &&
    (/\b(?:ipad|galaxy\s+tab|redmi\s+pad|xiaomi\s+pad|mi\s+pad|matepad|lenovo\s+tab|fire\s+hd\s+tablet|android\s+tablet|wi-?fi\s+tablet|\btablet\s+pc\b)\b/i.test(
      text
    ) ||
      /\/tablets?\b/i.test(urlLow))
  ) {
    return 'tablets';
  }

  // ── 4. Gaming Laptops & Laptops (strictly exclude PC components like PSU / Motherboard / GPU / Case!) ──
  if (
    !isAcc &&
    !/\b(?:power\s+supply|psu|motherboard|mainboard|graphics\s+card|video\s+card|gpu|cooler|aio|liquid\s+cooler|chassis|heatsink|bag|backpack|sleeve|cooling\s*pad|stand|charger|battery|keyboard|mouse|skin|screen\s*guard|ram\s+module|ssd\s+drive|monitor|headset|router|controller|gamepad|mousepad|mouse\s*pad|modular)\b/i.test(
      text
    )
  ) {
    const hasLaptopIndicator = /\b(?:laptop|notebook|core\s+(?:i[3579]|ultra)|i[3579][\s-]\d{4,5}|ryzen\s*[3579]|1[3-8](?:\.\d)?\s*(?:inch|"|in\b)|ssd)\b/i.test(
      text
    );
    if (
      /\bgaming\s+laptop\b/i.test(text) ||
      (hasLaptopIndicator &&
        /\b(?:rog\s+strix|rog\s+zephyrus|legion\s+(?:pro|slim|\d)|predator\s+helios|omen\s+\d|nitro\s+(?:v\s*\d|\d)|tuf\s+gaming|katana\s+\d|victus|loq\s+(?:essential|\d))\b/i.test(
          text
        ))
    ) {
      return 'gaming-laptops';
    }
    if (
      /\b(?:macbook|laptop|notebook|thinkpad|ideapad|thinkbook|chromebook|elitebook|probook|latitude|vostro|inspiron|zenbook|vivobook|spectre|envy|pavilion|omnibook|surface\s+laptop)\b/i.test(
        text
      ) ||
      /\/laptops?\b/i.test(urlLow)
    ) {
      return 'laptops';
    }
  }

  // ── 5. Mobiles (strictly non-accessory, non-tab/watch/laptop/tv/soundbar) ──
  if (
    !isAcc &&
    !/\b(?:tab|tablet|ipad|watch|buds|earbuds?|headphones?|speaker|soundbar|laptop|macbook|monitor|tv|qled|oled|television|refrigerator|fridge|air\s*conditioner|washing\s*machine)\b/i.test(
      text
    )
  ) {
    const isPriceOyeMobile = /priceoye\.pk\/mobiles(?:\/|$)/i.test(urlLow);
    const isShophiveMobile = /shophive\.com\/mobile-phones(?:\/|$)/i.test(urlLow);
    const matchesPhoneModel = KNOWN_PHONE_PATTERNS.some((re) => re.test(text));
    const matchesDualSimSpecs = /\bdual[\s-]*sim\b/i.test(text) && MOBILE_RAM_STORAGE_RE.test(text);
    const matchesPhoneDescriptor =
      /\b(?:smart\s*phone|mobile\s*phone|mobile\s*set|pta\s*approved|non[\s-]*pta)\b/i.test(text) &&
      (matchesPhoneModel || MOBILE_RAM_STORAGE_RE.test(text));

    if (matchesPhoneModel || matchesDualSimSpecs || matchesPhoneDescriptor || isPriceOyeMobile || isShophiveMobile) {
      return 'mobiles';
    }
  }

  // ── 6. TVs (require explicit TV display noun, exclude soundbar/home theater/remote/mount) ──
  if (
    !isAcc &&
    !/\b(?:soundbar|home\s+theat(?:er|re)|cinema\s+package|remote|mount|bracket|wall\s+stand|tv\s+box|android\s+box|stick)\b/i.test(
      text
    ) &&
    /\b(?:led\s*tv|smart\s*tv|qled\s*(?:\w+\s*)?tv|oled\s*(?:\w+\s*)?tv|google\s*tv|android\s*tv|uhd\s*tv|4k\s*(?:uhd\s*|hdr\s*|smart\s*)*tv|mini\s*led\s*tv|television)\b/i.test(
      text
    )
  ) {
    return 'tvs';
  }

  // ── 7. Monitors ──
  if (
    !isAcc &&
    !/\b(?:baby\s*monitor|blood\s*pressure|bp\s*monitor|glucose\s*monitor|heart\s*rate|studio\s*monitor|arm|mount|stand)\b/i.test(
      text
    ) &&
    /\b(?:gaming\s+monitor|curved\s+(?:led\s+)?(?:gaming\s+)?monitor|\d{2}(?:\.\d)?\s*(?:inch|"|in)\b.*\bmonitor\b)\b/i.test(
      text
    )
  ) {
    return 'monitors';
  }

  // ── 8. Major Appliances ──
  if (!isAcc && /\b(?:air\s*conditioner|inverter\s*ac|split\s*ac|floor\s*standing\s*ac|\b\d(?:\.\d)?\s*ton\b.*\bac\b)\b/i.test(text)) {
    return 'air-conditioners';
  }
  if (!isAcc && !/\b(?:food\s+storage|lunch\s+box|fridge\s+bottle|magnet|organizer)\b/i.test(low) && /\b(?:refrigerator|deep\s*freezer|top\s*mount\s*fridge|double\s*door\s*fridge|\bhrf[\s-]*\d{3})\b/i.test(text)) {
    return 'refrigerators';
  }
  if (!isAcc && /\b(?:washing\s*machine|top\s*load\s*washer|front\s*load\s*washer|spin\s*dryer|twin\s*tub\s*washer|\bhwm[\s-]*\d{2,3})\b/i.test(text)) {
    return 'washing-machines';
  }
  if (!isAcc && !/\b(?:bottle|soap|sanitizer|tape)\b/i.test(low) && /\bwater\s+dispenser\b/i.test(text)) {
    return 'water-dispensers';
  }
  if (!isAcc && /\b(?:microwave\s*oven|air\s*fryer|convection\s*oven|otg\s*oven|electric\s*oven|toaster\s*oven)\b/i.test(text)) {
    return 'microwave-ovens';
  }
  if (!isAcc && /\b(?:steam\s*iron|dry\s*iron|garment\s*steamer)\b/i.test(text)) {
    return 'iron-steamers';
  }
  if (!isAcc && /\b(?:vacuum\s*cleaner|robot\s*vacuum|cordless\s*vacuum|wet\s*(?:&|and)\s*dry\s*vacuum)\b/i.test(text)) {
    return 'vacuum-cleaners';
  }

  return null;
}
