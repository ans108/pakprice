import { Request, Response, NextFunction, RequestHandler } from 'express';
import { buildCacheKey, cacheGet, cacheSet, getRedisClient } from '../lib/redis';

export interface CacheResponseOptions {
  ttlSeconds: number;
  keyPrefix: string;
  /** Optional predicate to skip caching for specific requests (e.g. short queries, deep pages) */
  shouldCache?: (req: Request) => boolean;
  /** Optional custom key params extractor; defaults to req.params + req.query */
  keyParams?: (req: Request) => Record<string, unknown> | string;
}

/**
 * Budget-aware read-through Upstash Redis caching middleware for public GET routes.
 * - Only caches GET requests without an Authorization header and without `?fresh=1`.
 * - Adds `X-Cache: HIT | MISS | BYPASS` header for live verification.
 * - Writes only HTTP 200 JSON responses asynchronously (fail-open).
 */
export function cacheResponse(options: CacheResponseOptions): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const hasAuthHeader = Boolean(req.headers.authorization);
    const wantsFresh = req.query.fresh === '1' || req.query.fresh === 'true';

    if (
      req.method !== 'GET' ||
      hasAuthHeader ||
      wantsFresh ||
      !getRedisClient() ||
      (options.shouldCache && !options.shouldCache(req))
    ) {
      res.setHeader('X-Cache', 'BYPASS');
      next();
      return;
    }

    const params: Record<string, unknown> | string = options.keyParams
      ? options.keyParams(req)
      : { ...req.params, ...req.query };
    const cacheKey = buildCacheKey(options.keyPrefix, params);

    const cached = await cacheGet<unknown>(cacheKey);
    if (cached !== null) {
      res.setHeader('X-Cache', 'HIT');
      res.status(200).json(cached);
      return;
    }

    res.setHeader('X-Cache', 'MISS');

    const origJson = res.json.bind(res);
    res.json = ((body: unknown) => {
      if (res.statusCode === 200 && body !== undefined && body !== null) {
        void cacheSet(cacheKey, body, options.ttlSeconds);
      }
      return origJson(body);
    }) as typeof res.json;

    next();
  };
}
