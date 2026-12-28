import { Request, Response, NextFunction } from 'express';
import { alertService } from '../services/alertService';
import { AppError } from '../middleware/errorHandler';
import { parsePagination, validateUuid } from '../utils/apiHelpers';

export const alertController = {
  getAlerts: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { page, limit } = parsePagination(req.query as Record<string, unknown>, 20);
      const result = await alertService.getAlerts(req.user!.id, { page, limit });
      res.json({ success: true, data: result.items, pagination: result.pagination });
    } catch (err) {
      next(err);
    }
  },

  createAlert: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { variantId, targetPrice } = req.body ?? {};
      const validVariantId = validateUuid(variantId);
      const numericPrice = Number(targetPrice);
      if (!validVariantId || targetPrice === undefined) {
        throw { statusCode: 400, message: 'Valid variantId (UUID) and targetPrice are required' } as AppError;
      }
      if (!Number.isFinite(numericPrice) || numericPrice <= 0 || numericPrice > 100_000_000) {
        throw { statusCode: 400, message: 'targetPrice must be a positive number up to 100,000,000 PKR' } as AppError;
      }

      const alert = await alertService.createAlert(req.user!.id, validVariantId, Math.round(numericPrice));
      res.status(201).json({ success: true, data: alert });
    } catch (err) {
      next(err);
    }
  },

  updateAlert: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const validId = validateUuid(req.params.id);
      if (!validId) {
        throw { statusCode: 400, message: 'Invalid alert id' } as AppError;
      }
      const { targetPrice, isActive } = req.body ?? {};
      let parsedPrice: number | undefined;
      if (targetPrice !== undefined) {
        const numericPrice = Number(targetPrice);
        if (!Number.isFinite(numericPrice) || numericPrice <= 0 || numericPrice > 100_000_000) {
          throw { statusCode: 400, message: 'targetPrice must be a positive number up to 100,000,000 PKR' } as AppError;
        }
        parsedPrice = Math.round(numericPrice);
      }

      const alert = await alertService.updateAlert(
        validId,
        req.user!.id,
        parsedPrice,
        isActive !== undefined ? Boolean(isActive) : undefined
      );

      res.json({ success: true, data: alert });
    } catch (err) {
      next(err);
    }
  },

  deleteAlert: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const validId = validateUuid(req.params.id);
      if (!validId) {
        throw { statusCode: 400, message: 'Invalid alert id' } as AppError;
      }
      await alertService.deleteAlert(validId, req.user!.id);
      res.json({ success: true, data: { deleted: true } });
    } catch (err) {
      next(err);
    }
  }
};
