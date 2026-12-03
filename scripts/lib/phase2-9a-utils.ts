import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { fetchWithBackoff, enforceDbStorageGuardrail } from '../../apps/scraper/src/scripts/crawl-checkpoint';
import { USER_AGENT } from './ingest-helpers';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });

export const DB_HARD_ABORT_MB = 435;

export interface Store9aBackfillReport {
  generatedAt: string;
  storeSlug: string;
  discoveredSitemapOrApi: number;
  dbBefore: number;
  missingGapTested: number;
  ingestedNewOrRestored: number;
  dbAfter: number;
  exclusions: Record<string, number>;
  dbSizeMb: number;
  pctOfQuota: number;
}

export function createSupabaseAdmin(): SupabaseClient {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }
  return createClient(supabaseUrl, supabaseKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export async function getActiveStore(supabase: SupabaseClient, slug: string) {
  const { data: store, error } = await supabase
    .from('stores')
    .select('id, name, slug')
    .eq('slug', slug)
    .single();
  if (error || !store) throw new Error(`Store '${slug}' not found in DB`);
  return store;
}

export function extractXmlLocs(xml: string): string[] {
  const locs: string[] = [];
  const re = /<loc>\s*(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const val = m[1].trim();
    if (val) locs.push(val);
  }
  return locs;
}

export async function fetchXmlLocsWithRetry(url: string, timeoutMs = 25000): Promise<string[]> {
  const res = await fetchWithBackoff<string>(url, {
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/xml,text/xml,text/html,*/*;q=0.8',
    },
    timeout: timeoutMs,
    maxRetries: 4,
    baseBackoffMs: 2000,
  });
  return extractXmlLocs(String(res.data || ''));
}

export function savePhase2Report(filename: string, report: Store9aBackfillReport): string {
  const reportPath = path.resolve(process.cwd(), 'apps/scraper/.crawl-state', filename);
  fs.mkdirSync(path.dirname(reportPath), { recursive: true });
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  return reportPath;
}

export async function enforce9aStorageGuardrail(supabase: SupabaseClient, label: string) {
  return enforceDbStorageGuardrail(supabase, label, DB_HARD_ABORT_MB);
}
