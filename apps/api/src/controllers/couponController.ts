import { Request, Response, NextFunction } from 'express';
import { couponService } from '../services/couponService';
import { parsePagination, validateUuid } from '../utils/apiHelpers';

export const couponController = {
  getCoupons: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawStoreId = typeof req.query.storeId === 'string' && req.query.storeId.trim() ? req.query.storeId.trim() : undefined;
      if (rawStoreId && !validateUuid(rawStoreId)) {
        res.json({ success: true, data: [], pagination: { page: 1, limit: 50, hasMore: false } });
        return;
      }
      const { page, limit } = parsePagination(req.query as Record<string, unknown>, 50);
      const result = await couponService.getActiveCoupons(rawStoreId ? validateUuid(rawStoreId) : undefined, { page, limit });
      res.json({ success: true, data: result.items, pagination: result.pagination });
    } catch (err) {
      next(err);
    }
  }
};
