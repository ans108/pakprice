import { Request, Response, NextFunction } from 'express';
import { bankOfferService } from '../services/bankOfferService';
import { parsePagination, validateUuid } from '../utils/apiHelpers';

export const bankOfferController = {
  getOffers: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawStoreId = typeof req.query.storeId === 'string' && req.query.storeId.trim() ? req.query.storeId.trim() : undefined;
      if (rawStoreId && !validateUuid(rawStoreId)) {
        res.json({ success: true, data: [], pagination: { page: 1, limit: 50, hasMore: false } });
        return;
      }
      const bankName = typeof req.query.bankName === 'string' ? req.query.bankName.trim().slice(0, 60) || undefined : undefined;
      const cardType = typeof req.query.cardType === 'string' ? req.query.cardType.trim().slice(0, 40) || undefined : undefined;
      const { page, limit } = parsePagination(req.query as Record<string, unknown>, 50);
      const result = await bankOfferService.getActiveOffers(
        {
          storeId: rawStoreId ? validateUuid(rawStoreId) : undefined,
          bankName,
          cardType,
        },
        { page, limit }
      );
      res.json({ success: true, data: result.items, pagination: result.pagination });
    } catch (err) {
      next(err);
    }
  }
};
