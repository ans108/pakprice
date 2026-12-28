import { Request, Response, NextFunction } from 'express';
import { priceHistoryService } from '../services/priceHistoryService';
import { AppError } from '../middleware/errorHandler';
import { validateSlug, validateUuid } from '../utils/apiHelpers';

export const priceHistoryController = {
  getHistory: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const slug = validateSlug(req.params.slug ?? '');
      if (!slug) {
        throw { statusCode: 404, message: 'Product not found' } as AppError;
      }

      const { range = '30d', variantId, storeId } = req.query;

      if (!['7d', '30d', '90d', '1y', 'all'].includes(String(range))) {
        throw { statusCode: 400, message: 'Invalid range. Use 7d, 30d, 90d, 1y, or all.' } as AppError;
      }

      const rawVariantId = typeof variantId === 'string' && variantId.trim() ? variantId.trim() : undefined;
      const validVariantId = rawVariantId ? validateUuid(rawVariantId) : undefined;
      if (rawVariantId && !validVariantId) {
        throw { statusCode: 400, message: 'Invalid variantId parameter.' } as AppError;
      }

      const rawStoreId = typeof storeId === 'string' && storeId.trim() ? storeId.trim() : undefined;
      const validStoreId = rawStoreId ? validateUuid(rawStoreId) : undefined;
      if (rawStoreId && !validStoreId) {
        throw { statusCode: 400, message: 'Invalid storeId parameter.' } as AppError;
      }

      const history = await priceHistoryService.getPriceHistory(
        slug,
        String(range) as '7d' | '30d' | '90d' | '1y' | 'all',
        validVariantId,
        validStoreId
      );

      res.json({ success: true, data: history });
    } catch (err) {
      next(err);
    }
  }
};
