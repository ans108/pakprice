/**
 * Increment 12 — Layer 2: Deterministic Canonical Variant Key
 *
 * Hashes every product variant to ONE stable canonical key per category so
 * identical configurations from different retailers (e.g., Telemart's
 * `sku="TM-IPHONEDUO256"` + PriceOye's `256GB` with `sku=null`) ALWAYS
 * resolve to the same `product_variants` row and NEVER create duplicate pills.
 */

import { extractRamFromTitle, extractStorageFromTitle, extractPackAndSizeSpec } from './normalize';
import { PtaStatus } from './canonicalTitle';
import { extractTvSizeInchesFromVariant } from './tvIdentity';

export interface VariantKeyInput {
  name?: string | null;
  ram_gb?: number | null;
  storage_gb?: number | null;
  color?: string | null;
  model_number?: string | null;
  sku?: string | null;
  pta_status?: PtaStatus;
}

export interface CanonicalVariantKeyResult {
  /** Stable lowercase deduplication key (e.g. "256gb", "8gb-256gb", "256gb-non-pta", "epba") */
  key: string;
  /** Clean user-facing pill label (e.g. "256GB", "8GB / 256GB", "256GB (Non-PTA)", "EPBA - Black") */
  displayLabel: string;
  ramGb: number | null;
  storageGb: number | null;
  ptaStatus: PtaStatus;
}

function formatStorageToken(storageGb: number): { keyTok: string; labelTok: string } {
  if (storageGb >= 1024 && storageGb % 1024 === 0) {
    const tb = storageGb / 1024;
    return { keyTok: `${tb}tb`, labelTok: `${tb}TB` };
  }
  return { keyTok: `${storageGb}gb`, labelTok: `${storageGb}GB` };
}

function detectPtaVariantStatus(input: VariantKeyInput): PtaStatus {
  if (input.pta_status) return input.pta_status;
  const name = (input.name || '').toLowerCase();
  if (/\bnon[\s-]*pta\b/i.test(name)) return 'non-pta';
  if (/\bcpid(?:\s*approved)?\b/i.test(name)) return 'cpid';
  if (/\bjv\b/i.test(name)) return 'jv';
  return null;
}

function extractCpuTier(name: string): string | null {
  const s = name.toLowerCase();
  const m =
    s.match(/\b(i[3579])\b/) ||
    s.match(/\b(m[1-5](?:\s*(?:pro|max|ultra))?)\b/) ||
    s.match(/\b(ryzen\s*[3579])\b/) ||
    s.match(/\b(ultra\s*[579])\b/);
  if (!m) return null;
  return m[1].replace(/\s+/g, '');
}

const APPLIANCE_CATEGORIES = new Set([
  'refrigerators',
  'air-conditioners',
  'washing-machines',
  'water-dispensers',
  'home-appliances',
  'microwave-ovens',
]);

const MOBILE_TABLET_CATEGORIES = new Set(['mobiles', 'tablets']);
const LAPTOP_CATEGORIES = new Set(['laptops', 'gaming-laptops']);

/**
 * Build deterministic canonical variant key + clean display label.
 *
 * Guarantees:
 * - Ignores store SKUs (`TM-IPHONEDUO256`), warranty spam, and colors for mobile/tablet storage tiers.
 * - Keeps PTA/unmarked compatible (`1tb` === `1tb` for PTA Approved vs unmarked official),
 *   while isolating Non-PTA / JV / CPID (`1tb-non-pta`, `1tb-jv`, `1tb-cpid`).
 * - Normalizes appliance finish codes (`EPBA - Black` -> `epba`, `EBS/EBD` -> `ebs-ebd`).
 */
export function buildCanonicalVariantKey(
  variant: VariantKeyInput,
  categorySlug?: string | null
): CanonicalVariantKeyResult {
  const cat = (categorySlug || '').toLowerCase().trim();
  const rawName = (variant.name || '').replace(/\s+/g, ' ').trim();
  const nameIsDefault = !rawName || /^(?:default|standard|base)$/i.test(rawName);

  const ramGb =
    variant.ram_gb !== null && variant.ram_gb !== undefined && variant.ram_gb > 0
      ? Math.round(variant.ram_gb)
      : !nameIsDefault
        ? extractRamFromTitle(rawName)
        : null;

  const storageGb =
    variant.storage_gb !== null && variant.storage_gb !== undefined && variant.storage_gb > 0
      ? Math.round(variant.storage_gb)
      : !nameIsDefault
        ? extractStorageFromTitle(rawName)
        : null;

  const ptaStatus = detectPtaVariantStatus(variant);

  // ── 1. Mobiles & Tablets (ignore store SKUs, colors, warranty spam) ──
  if (MOBILE_TABLET_CATEGORIES.has(cat) || (!LAPTOP_CATEGORIES.has(cat) && !APPLIANCE_CATEGORIES.has(cat) && (storageGb !== null || ramGb !== null))) {
    if (ramGb !== null || storageGb !== null) {
      const keyParts: string[] = [];
      const labelParts: string[] = [];

      if (ramGb !== null && storageGb !== null) {
        const sto = formatStorageToken(storageGb);
        keyParts.push(`${ramGb}gb`, sto.keyTok);
        labelParts.push(`${ramGb}GB / ${sto.labelTok}`);
      } else if (storageGb !== null) {
        const sto = formatStorageToken(storageGb);
        keyParts.push(sto.keyTok);
        labelParts.push(sto.labelTok);
      } else if (ramGb !== null) {
        keyParts.push(`${ramGb}gb-ram`);
        labelParts.push(`${ramGb}GB RAM`);
      }

      if (ptaStatus === 'non-pta') {
        keyParts.push('non-pta');
        return {
          key: keyParts.join('-'),
          displayLabel: `${labelParts.join(' / ')} (Non-PTA)`,
          ramGb,
          storageGb,
          ptaStatus,
        };
      }
      if (ptaStatus === 'jv') {
        keyParts.push('jv');
        return {
          key: keyParts.join('-'),
          displayLabel: `${labelParts.join(' / ')} (JV)`,
          ramGb,
          storageGb,
          ptaStatus,
        };
      }
      if (ptaStatus === 'cpid') {
        keyParts.push('cpid');
        return {
          key: keyParts.join('-'),
          displayLabel: `${labelParts.join(' / ')} (CPID)`,
          ramGb,
          storageGb,
          ptaStatus,
        };
      }

      return {
        key: keyParts.join('-'),
        displayLabel: labelParts.join(' / '),
        ramGb,
        storageGb,
        ptaStatus,
      };
    }
  }

  // ── 2. Laptops ───────────────────────────────────────────────────────
  if (LAPTOP_CATEGORIES.has(cat) && (ramGb !== null || storageGb !== null)) {
    const cpu = extractCpuTier(rawName);
    const keyParts: string[] = [];
    const labelParts: string[] = [];
    if (cpu) {
      keyParts.push(cpu);
      labelParts.push(cpu.toUpperCase());
    }
    if (ramGb !== null) {
      keyParts.push(`${ramGb}gb`);
      labelParts.push(`${ramGb}GB`);
    }
    if (storageGb !== null) {
      const sto = formatStorageToken(storageGb);
      keyParts.push(sto.keyTok);
      labelParts.push(sto.labelTok);
    }
    if (variant.sku && /^tx-/i.test(variant.sku.trim())) {
      keyParts.push(variant.sku.trim().toLowerCase());
    }
    return {
      key: keyParts.join('-'),
      displayLabel: labelParts.join(' / '),
      ramGb,
      storageGb,
      ptaStatus: null,
    };
  }

  // ── 2B. TVs (strict screen size variant key: 32in, 40in, 43in, 50in...) ──
  if (cat === 'tvs') {
    const inches = extractTvSizeInchesFromVariant({
      name: rawName,
      model_number: variant.model_number,
      normalized_name: rawName,
    });
    if (inches !== null) {
      return {
        key: `${inches}in`,
        displayLabel: `${inches}"`,
        ramGb: null,
        storageGb: null,
        ptaStatus: null,
      };
    }
    return {
      key: 'unspecified',
      displayLabel: nameIsDefault ? 'Unspecified Size' : rawName,
      ramGb: null,
      storageGb: null,
      ptaStatus: null,
    };
  }

  // ── 3. Appliances (normalized finish / sub-model token) ──────────────
  if (APPLIANCE_CATEGORIES.has(cat)) {
    if (nameIsDefault) {
      return { key: 'default', displayLabel: 'Standard', ramGb: null, storageGb: null, ptaStatus: null };
    }
    // Strip trailing color labels: "EPBA - Black" -> "epba", "EPB-R (Red)" -> "epb-r", "IARA+ (Red)" -> "iara"
    const beforeDash = rawName
      .split(/\s+[-–—]\s+/)[0]
      .replace(/\s*\([^)]*\)\s*$/, '')
      .replace(/\++$/, '')
      .trim();
    const cleanTok = beforeDash
      .toLowerCase()
      .replace(/\s*\/\s*/g, '-')
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    return {
      key: cleanTok || 'default',
      displayLabel: rawName,
      ramGb: null,
      storageGb: null,
      ptaStatus: null,
    };
  }

  // ── 4. Other categories (pack-size / volume / weight / normalized name)
  if (!nameIsDefault) {
    const pack = extractPackAndSizeSpec(rawName);
    const packParts: string[] = [];
    if (pack.volumeMl !== null) packParts.push(`${pack.volumeMl}ml`);
    if (pack.weightG !== null) packParts.push(`${pack.weightG}g`);
    if (pack.oz !== null) packParts.push(`${pack.oz}oz`);
    if (pack.packCount !== null && pack.packCount > 1) packParts.push(`pack-${pack.packCount}`);
    if (packParts.length > 0 && rawName.length <= 32) {
      return {
        key: packParts.join('-'),
        displayLabel: rawName,
        ramGb,
        storageGb,
        ptaStatus,
      };
    }

    const norm = rawName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    return {
      key: norm || 'default',
      displayLabel: rawName,
      ramGb,
      storageGb,
      ptaStatus,
    };
  }

  return {
    key: 'default',
    displayLabel: 'Standard',
    ramGb,
    storageGb,
    ptaStatus,
  };
}
