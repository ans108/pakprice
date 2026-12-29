import { Request, Response, NextFunction, RequestHandler } from 'express';
import rateLimit from 'express-rate-limit';
import { Ratelimit, type Duration } from '@upstash/ratelimit';
import { env } from '../config/env';
import { getRedisClient } from '../lib/redis';
import logger from '../utils/logger';

export function getClientIp(req: Request): string {
  const realIp = req.headers['x-real-ip'];
  if (typeof realIp === 'string' && realIp.trim()) {
    return realIp.trim();
  }
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.ip || 'unknown';
}

function isHealthPath(req: Request): boolean {
  const p = (req.path || req.originalUrl || '').split('?')[0];
  return p === '/health' || p.startsWith('/health/') || p === '/api/v1/health' || p.startsWith('/api/v1/health/');
}

function send429(req: Request, res: Response, message: string, retryAfterSeconds: number): void {
  const requestId = req.id || 'unknown';
  res.setHeader('Retry-After', String(Math.max(1, Math.ceil(retryAfterSeconds))));
  res.status(429).json({
    success: false,
    error: 'Too many requests. Please try again later.',
    message,
    statusCode: 429,
    requestId,
  });
}

function buildFallbackResponse(message: string) {
  return (req: Request, res: Response) => {
    const retryAfterHeader = res.getHeader('Retry-After');
    const retrySec = retryAfterHeader ? Number(retryAfterHeader) || 60 : 60;
    send429(req, res, message, retrySec);
  };
}

export interface SlidingWindowOptions {
  name: string;
  windowMs: number;
  windowDuration: Duration;
  max: number;
  message: string;
  skipHealth?: boolean;
}

/**
 * Distributed sliding-window rate limiter backed by Upstash Redis HTTP/REST.
 * Automatically falls back to in-memory `express-rate-limit` when Upstash env vars
 * are unset or if Redis is unreachable (never crashes or returns 500 due to Redis).
 */
export function createSlidingWindowRateLimiter(options: SlidingWindowOptions): RequestHandler {
  const memoryFallback = rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => Boolean(options.skipHealth && isHealthPath(req)),
    keyGenerator: (req) => getClientIp(req),
    handler: buildFallbackResponse(options.message),
  });

  let cachedLimiter: Ratelimit | null = null;
  let cachedRedisRef: unknown = null;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (options.skipHealth && isHealthPath(req)) {
      next();
      return;
    }

    const redis = getRedisClient();
    if (!redis) {
      memoryFallback(req, res, next);
      return;
    }

    try {
      if (!cachedLimiter || cachedRedisRef !== redis) {
        cachedLimiter = new Ratelimit({
          redis,
          limiter: Ratelimit.slidingWindow(options.max, options.windowDuration),
          prefix: `pp:v1:rl:${options.name}`,
          analytics: false,
        });
        cachedRedisRef = redis;
      }

      const identifier = getClientIp(req);
      const result = await cachedLimiter.limit(identifier);
      const resetEpochSec = Math.ceil(result.reset / 1000);

      res.setHeader('X-RateLimit-Limit', String(result.limit));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, result.remaining)));
      res.setHeader('X-RateLimit-Reset', String(resetEpochSec));

      if (!result.success) {
        const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));
        send429(req, res, options.message, retryAfter);
        return;
      }

      next();
    } catch (err: any) {
      logger.warn(
        { limiter: options.name, err: err?.message },
        'Upstash rate limiter error — falling back to in-memory limiter'
      );
      memoryFallback(req, res, next);
    }
  };
}

/** Global default rate limiter for baseline API traffic (skips /health probes) */
export const rateLimitMiddleware = createSlidingWindowRateLimiter({
  name: 'global',
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  windowDuration: `${Math.max(1, Math.round(env.RATE_LIMIT_WINDOW_MS / 1000))} s` as Duration,
  max: env.RATE_LIMIT_MAX_REQUESTS,
  message: 'You have exceeded the rate limit. Please try again later.',
  skipHealth: true,
});

/** Specific limiter for search queries & autocomplete (60 req / 1 m per IP) */
export const searchRateLimitMiddleware = createSlidingWindowRateLimiter({
  name: 'search',
  windowMs: 60 * 1000,
  windowDuration: '1 m',
  max: 60,
  message: 'Search rate limit exceeded. Please wait a minute.',
});

/** Specific limiter for product comparisons (30 req / 1 m per IP) */
export const compareRateLimitMiddleware = createSlidingWindowRateLimiter({
  name: 'compare',
  windowMs: 60 * 1000,
  windowDuration: '1 m',
  max: 30,
  message: 'Compare rate limit exceeded. Please wait a minute.',
});

/** Specific limiter for price history queries (60 req / 1 m per IP) */
export const priceHistoryRateLimitMiddleware = createSlidingWindowRateLimiter({
  name: 'price-history',
  windowMs: 60 * 1000,
  windowDuration: '1 m',
  max: 60,
  message: 'Price history rate limit exceeded. Please wait a minute.',
});

/** Strict limiter for authentication-sensitive endpoints (20 req / 15 m per IP) */
export const authRateLimitMiddleware = createSlidingWindowRateLimiter({
  name: 'auth',
  windowMs: 15 * 60 * 1000,
  windowDuration: '15 m',
  max: 20,
  message: 'Authentication attempt limit exceeded. Please try again later.',
});

/** Strict limiter for public contact form submissions (5 req / 15 m per IP) */
export const contactRateLimitMiddleware = createSlidingWindowRateLimiter({
  name: 'contact',
  windowMs: 15 * 60 * 1000,
  windowDuration: '15 m',
  max: 5,
  message: 'Too many contact submissions. Please wait 15 minutes and try again.',
});

/** Rate limiter for non-blocking on-demand product stale-offer refreshes (10 req / 1 m per IP) */
export const onDemandRefreshRateLimitMiddleware = createSlidingWindowRateLimiter({
  name: 'pdp-refresh',
  windowMs: 60 * 1000,
  windowDuration: '1 m',
  max: 10,
  message: 'Too many refresh requests. Please wait a minute.',
});

/** Strict rate limiter for creating price drop alerts (10 req / 1 h per IP) */
export const alertCreateRateLimitMiddleware = createSlidingWindowRateLimiter({
  name: 'alerts-create',
  windowMs: 60 * 60 * 1000,
  windowDuration: '1 h',
  max: 10,
  message: 'Too many price alerts created. Please wait an hour and try again.',
});
