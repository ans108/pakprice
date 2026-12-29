import assert from 'assert';
import {
  getRedisClient,
  _resetRedisClientForTests,
  buildCacheKey,
  cacheGet,
  cacheSet,
  getRedisHealth,
} from '../lib/redis';
import { cacheResponse } from '../middleware/cache';
import { createSlidingWindowRateLimiter } from '../middleware/rateLimit';

async function runTests() {
  const prevUrl = process.env.UPSTASH_REDIS_REST_URL;
  const prevToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const prevEnabled = process.env.REDIS_CACHE_ENABLED;

  try {
    // 1. Missing env vars -> graceful null/disabled fallback
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.REDIS_CACHE_ENABLED;
    _resetRedisClientForTests();

    assert.strictEqual(getRedisClient(), null, 'getRedisClient should return null when env vars missing');
    assert.strictEqual(await cacheGet('pp:v1:test:missing'), null, 'cacheGet should return null when disabled');
    await cacheSet('pp:v1:test:missing', { ok: true }, 60); // should not throw
    assert.strictEqual(await getRedisHealth(), 'disabled', 'getRedisHealth should return disabled when unset');

    // 2. REDIS_CACHE_ENABLED='false' disables client even when URL/token are set
    process.env.UPSTASH_REDIS_REST_URL = 'https://example.upstash.io';
    process.env.UPSTASH_REDIS_REST_TOKEN = 'dummy-token';
    process.env.REDIS_CACHE_ENABLED = 'false';
    _resetRedisClientForTests();
    assert.strictEqual(getRedisClient(), null, 'REDIS_CACHE_ENABLED=false should disable Redis client');

    // Reset back to unset for fallback tests
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.REDIS_CACHE_ENABLED;
    _resetRedisClientForTests();

    // 3. Deterministic cache key ordering regardless of query param order
    const k1 = buildCacheKey('search', { a: '1', b: '2' });
    const k2 = buildCacheKey('search', { b: '2', a: '1' });
    const k3 = buildCacheKey('search', { b: '2', a: '1', fresh: '1' });
    assert.strictEqual(k1, k2, 'Query param order must produce identical cache key');
    assert.strictEqual(k1, k3, 'fresh param must be ignored in cache key');
    assert.ok(k1.startsWith('pp:v1:search:'), 'Cache key must be namespaced and versioned');

    // 4. cacheResponse middleware sets X-Cache: BYPASS when Redis disabled, auth present, or fresh=1
    const mw = cacheResponse({ ttlSeconds: 60, keyPrefix: 'stores' });
    const runCacheMw = async (reqOverrides: any) => {
      const headers: Record<string, string> = {};
      let nextCalled = false;
      const req: any = { method: 'GET', headers: {}, query: {}, params: {}, ...reqOverrides };
      const res: any = {
        statusCode: 200,
        setHeader(k: string, v: string) {
          headers[k] = v;
        },
        getHeader(k: string) {
          return headers[k];
        },
        json(body: any) {
          return body;
        },
      };
      await mw(req, res, () => {
        nextCalled = true;
      });
      return { headers, nextCalled };
    };

    const rDisabled = await runCacheMw({});
    assert.strictEqual(rDisabled.headers['X-Cache'], 'BYPASS');
    assert.strictEqual(rDisabled.nextCalled, true);

    const rAuth = await runCacheMw({ headers: { authorization: 'Bearer test-token' } });
    assert.strictEqual(rAuth.headers['X-Cache'], 'BYPASS');
    assert.strictEqual(rAuth.nextCalled, true);

    const rFresh = await runCacheMw({ query: { fresh: '1' } });
    assert.strictEqual(rFresh.headers['X-Cache'], 'BYPASS');
    assert.strictEqual(rFresh.nextCalled, true);

    // 5. Rate limiter falls back cleanly to in-memory without throwing
    const limiter = createSlidingWindowRateLimiter({
      name: 'test-fallback',
      windowMs: 60_000,
      windowDuration: '1 m',
      max: 2,
      message: 'Rate limit exceeded',
    });

    const invokeLimiter = async (ip: string) =>
      new Promise<{ status: number; nextCalled: boolean; retryAfter?: string }>((resolve) => {
        const headers: Record<string, string> = {};
        let status = 200;
        const req: any = {
          ip,
          id: 'req-test',
          path: '/api/v1/search',
          headers: { 'x-real-ip': ip },
        };
        const res: any = {
          setHeader(k: string, v: string) {
            headers[k] = String(v);
          },
          getHeader(k: string) {
            return headers[k];
          },
          status(code: number) {
            status = code;
            return res;
          },
          json() {
            resolve({ status, nextCalled: false, retryAfter: headers['Retry-After'] });
            return res;
          },
        };
        limiter(req, res, () => resolve({ status, nextCalled: true }));
      });

    const a1 = await invokeLimiter('198.51.100.1');
    const a2 = await invokeLimiter('198.51.100.1');
    const a3 = await invokeLimiter('198.51.100.1');
    assert.strictEqual(a1.nextCalled, true, '1st request should pass');
    assert.strictEqual(a2.nextCalled, true, '2nd request should pass');
    assert.strictEqual(a3.status, 429, '3rd request should hit 429 in-memory fallback');
    assert.ok(a3.retryAfter, '429 should include Retry-After header');

    console.log('ALL REDIS & CACHE TESTS PASSED (5/5)');
  } finally {
    if (prevUrl !== undefined) process.env.UPSTASH_REDIS_REST_URL = prevUrl;
    else delete process.env.UPSTASH_REDIS_REST_URL;
    if (prevToken !== undefined) process.env.UPSTASH_REDIS_REST_TOKEN = prevToken;
    else delete process.env.UPSTASH_REDIS_REST_TOKEN;
    if (prevEnabled !== undefined) process.env.REDIS_CACHE_ENABLED = prevEnabled;
    else delete process.env.REDIS_CACHE_ENABLED;
    _resetRedisClientForTests();
  }
}

runTests().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
