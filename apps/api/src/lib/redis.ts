import crypto from 'crypto';
import { Redis } from '@upstash/redis';
import logger from '../utils/logger';

const REDIS_OP_TIMEOUT_MS = 1500;
const KEY_VERSION = 'pp:v1';

let singletonClient: Redis | null | undefined = undefined;
let cachedConfigKey = '';

function readRedisConfig(): { url: string; token: string; enabled: boolean } {
  const url = (process.env.UPSTASH_REDIS_REST_URL || '').trim();
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  const cacheFlag = (process.env.REDIS_CACHE_ENABLED ?? '').trim().toLowerCase();
  const enabled = cacheFlag !== 'false';
  return { url, token, enabled };
}

/**
 * Lazily initialized singleton Upstash Redis HTTP/REST client.
 * Returns null if UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are unset
 * or REDIS_CACHE_ENABLED === 'false'. Never throws on missing config.
 */
export function getRedisClient(): Redis | null {
  const { url, token, enabled } = readRedisConfig();
  if (!enabled || !url || !token) {
    return null;
  }

  const nextConfigKey = `${url}|${token.slice(0, 6)}`;
  if (singletonClient !== undefined && cachedConfigKey === nextConfigKey) {
    return singletonClient;
  }

  try {
    singletonClient = new Redis({ url, token });
    cachedConfigKey = nextConfigKey;
    return singletonClient;
  } catch (err: any) {
    logger.warn({ err: err?.message }, 'Failed to initialize Upstash Redis client; falling back to memory');
    singletonClient = null;
    cachedConfigKey = nextConfigKey;
    return null;
  }
}

/** Test-only helper to clear the singleton when mutating env vars in unit tests */
export function _resetRedisClientForTests(): void {
  singletonClient = undefined;
  cachedConfigKey = '';
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs = REDIS_OP_TIMEOUT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Redis timeout')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Canonicalizes query parameters in sorted key order so `?a=1&b=2` and `?b=2&a=1`
 * always map to the exact same versioned Redis key (`pp:v1:<route>:<hash>`).
 */
export function buildCacheKey(prefix: string, params?: Record<string, unknown> | string): string {
  const cleanPrefix = prefix.trim().toLowerCase().replace(/^:+|:+$/g, '');
  if (!params) {
    return `${KEY_VERSION}:${cleanPrefix}:default`;
  }

  let canonical: string;
  if (typeof params === 'string') {
    canonical = params.trim().toLowerCase();
  } else {
    const entries = Object.entries(params)
      .filter(([k, v]) => k !== 'fresh' && v !== undefined && v !== null && String(v).trim() !== '')
      .map(([k, v]) => {
        const key = k.trim().toLowerCase();
        const val = Array.isArray(v)
          ? v.map((item) => String(item).trim().toLowerCase()).sort().join(',')
          : String(v).trim().toLowerCase();
        return [key, val] as const;
      })
      .sort(([a], [b]) => a.localeCompare(b));

    if (entries.length === 0) {
      return `${KEY_VERSION}:${cleanPrefix}:default`;
    }
    canonical = entries.map(([k, v]) => `${k}=${v}`).join('&');
  }

  const hash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
  return `${KEY_VERSION}:${cleanPrefix}:${hash}`;
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  const client = getRedisClient();
  if (!client) return null;
  try {
    const val = await withTimeout(client.get<T>(key));
    return val ?? null;
  } catch (err: any) {
    logger.warn({ key, err: err?.message }, 'Redis cacheGet failed (fail-open)');
    return null;
  }
}

export async function cacheSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  const client = getRedisClient();
  if (!client || ttlSeconds <= 0) return;
  try {
    await withTimeout(client.set(key, value, { ex: Math.floor(ttlSeconds) }));
  } catch (err: any) {
    logger.warn({ key, err: err?.message }, 'Redis cacheSet failed (fail-open)');
  }
}

/**
 * Deletes keys matching a prefix using bounded SCAN (never blocking KEYS *).
 */
export async function cacheDelByPrefix(prefix: string): Promise<void> {
  const client = getRedisClient();
  if (!client) return;
  const pattern = prefix.endsWith('*') ? prefix : `${prefix}*`;
  try {
    let cursor = '0';
    for (let i = 0; i < 10; i++) {
      const scanRes = await withTimeout(
        client.scan(cursor, { match: pattern, count: 100 })
      );
      const nextCursor = String(scanRes[0] ?? '0');
      const keys = Array.isArray(scanRes[1]) ? scanRes[1] : [];
      if (keys.length > 0) {
        await withTimeout(client.del(...keys));
      }
      if (nextCursor === '0') break;
      cursor = nextCursor;
    }
  } catch (err: any) {
    logger.warn({ pattern, err: err?.message }, 'Redis cacheDelByPrefix failed (fail-open)');
  }
}

export async function getRedisHealth(): Promise<'up' | 'disabled' | 'error'> {
  const client = getRedisClient();
  if (!client) return 'disabled';
  try {
    const pong = await withTimeout(client.ping());
    return String(pong).toUpperCase() === 'PONG' ? 'up' : 'error';
  } catch {
    return 'error';
  }
}
