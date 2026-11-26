import { Request, Response, NextFunction } from 'express';

/**
 * Sets Vercel CDN / HTTP edge caching headers for public read-only GET endpoints.
 * Falls back to `no-store` for non-GET/HEAD requests or error responses (>= 400).
 */
export function publicEdgeCache(sMaxAgeSec = 300, swrSec = 600) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Cache-Control', 'no-store');
      next();
      return;
    }

    const headerValue = `public, s-maxage=${sMaxAgeSec}, stale-while-revalidate=${swrSec}`;
    res.setHeader('Cache-Control', headerValue);

    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = function (statusCode: number, ...args: any[]) {
      if (statusCode >= 400) {
        res.setHeader('Cache-Control', 'no-store');
      }
      return (origWriteHead as any)(statusCode, ...args);
    } as typeof res.writeHead;

    next();
  };
}

/**
 * Prevents edge or browser caching on authenticated, user-specific, health, or mutating routes.
 */
export function noStoreCache() {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  };
}
