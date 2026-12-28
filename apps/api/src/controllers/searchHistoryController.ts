import { Request, Response, NextFunction } from 'express';
import { SearchHistoryRepository } from '../repositories/searchHistoryRepository';
import { supabase } from '../database/supabase';
import { AppError } from '../middleware/errorHandler';
import { parsePagination, validateUuid } from '../utils/apiHelpers';

const searchHistoryRepo = new SearchHistoryRepository(supabase!);

export const searchHistoryController = {
  getHistory: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { page, limit } = parsePagination(req.query as Record<string, unknown>, 20);
      const result = await searchHistoryRepo.findByUserId(req.user!.id, { page, limit });
      res.json({ success: true, data: result.items, pagination: result.pagination });
    } catch (err) {
      next(err);
    }
  },

  addHistory: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { query, resultCount } = req.body ?? {};
      if (!query || typeof query !== 'string' || !query.trim()) {
        throw { statusCode: 400, message: 'query string is required' } as AppError;
      }

      const normalizedQuery = query.trim().replace(/\s+/g, ' ').slice(0, 200);
      const parsedCount =
        typeof resultCount === 'number' && Number.isFinite(resultCount) && resultCount >= 0
          ? Math.min(Math.floor(resultCount), 1_000_000)
          : undefined;
      const history = await searchHistoryRepo.create(req.user!.id, normalizedQuery, parsedCount);
      res.status(201).json({ success: true, data: history });
    } catch (err) {
      next(err);
    }
  },

  deleteHistoryItem: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const validId = validateUuid(req.params.id);
      if (!validId) {
        throw { statusCode: 400, message: 'Invalid history item id' } as AppError;
      }
      const deleted = await searchHistoryRepo.deleteById(validId, req.user!.id);
      if (!deleted) {
        throw { statusCode: 404, message: 'History item not found or access denied' } as AppError;
      }
      res.json({ success: true, data: { deleted: true } });
    } catch (err) {
      next(err);
    }
  },

  clearAllHistory: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.query;
      if (id !== undefined) {
        const validId = validateUuid(id);
        if (!validId) {
          throw { statusCode: 400, message: 'Invalid history item id' } as AppError;
        }
        const deleted = await searchHistoryRepo.deleteById(validId, req.user!.id);
        if (!deleted) {
          throw { statusCode: 404, message: 'History item not found or access denied' } as AppError;
        }
      } else {
        await searchHistoryRepo.clearUserHistory(req.user!.id);
      }
      res.json({ success: true, data: { deleted: true } });
    } catch (err) {
      next(err);
    }
  }
};
