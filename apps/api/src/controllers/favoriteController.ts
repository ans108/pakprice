import { Request, Response, NextFunction } from 'express';
import { favoriteService } from '../services/favoriteService';
import { AppError } from '../middleware/errorHandler';
import { parsePagination, validateUuid } from '../utils/apiHelpers';

export const favoriteController = {
  getFavorites: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { page, limit } = parsePagination(req.query as Record<string, unknown>, 20);
      const result = await favoriteService.getFavorites(req.user!.id, { page, limit });
      res.json({ success: true, data: result.items, pagination: result.pagination });
    } catch (err) {
      next(err);
    }
  },

  addFavorite: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const validVariantId = validateUuid(req.body?.variantId);
      if (!validVariantId) {
        throw { statusCode: 400, message: 'Valid variantId (UUID) is required' } as AppError;
      }
      const favorite = await favoriteService.addFavorite(req.user!.id, validVariantId);
      res.status(201).json({ success: true, data: favorite });
    } catch (err) {
      next(err);
    }
  },

  removeFavorite: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const validVariantId = validateUuid(req.params.variantId);
      if (!validVariantId) {
        throw { statusCode: 400, message: 'Invalid variantId' } as AppError;
      }
      const removed = await favoriteService.removeFavorite(req.user!.id, validVariantId);

      if (!removed) {
        throw { statusCode: 404, message: 'Favorite not found' } as AppError;
      }

      res.json({ success: true, data: { deleted: true } });
    } catch (err) {
      next(err);
    }
  }
};
