import { Request, Response, NextFunction } from 'express';
import { alertService } from '../services/alertService';
import { AppError } from '../middleware/errorHandler';
import { env } from '../config/env';
import { parsePagination, validateUuid } from '../utils/apiHelpers';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TOKEN_RE = /^[a-f0-9]{32,96}$/i;

export const alertController = {
  getAlerts: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { page, limit } = parsePagination(req.query as Record<string, unknown>, 20);
      const result = await alertService.getAlerts(req.user!.id, req.user?.email, { page, limit });
      res.json({ success: true, data: result.items, pagination: result.pagination });
    } catch (err) {
      next(err);
    }
  },

  createAlert: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body ?? {};
      const validVariantId = validateUuid(body.variantId);
      const rawTarget = body.targetPricePkr ?? body.targetPrice;
      const numericPrice = Number(rawTarget);

      if (!validVariantId || rawTarget === undefined || rawTarget === null || rawTarget === '') {
        throw { statusCode: 400, message: 'Valid variantId (UUID) and targetPricePkr are required' } as AppError;
      }
      if (!Number.isFinite(numericPrice) || numericPrice <= 0 || numericPrice > 100_000_000) {
        throw { statusCode: 400, message: 'Target price must be a positive number up to 100,000,000 PKR' } as AppError;
      }

      const rawEmail =
        typeof body.email === 'string' && body.email.trim()
          ? body.email.trim().toLowerCase()
          : req.user?.email?.trim().toLowerCase() || '';

      if (!rawEmail || rawEmail.length > 254 || !EMAIL_RE.test(rawEmail)) {
        throw { statusCode: 400, message: 'Please enter a valid email address for price alerts.' } as AppError;
      }

      const alert = await alertService.createAlert({
        userId: req.user?.id ?? null,
        email: rawEmail,
        variantId: validVariantId,
        targetPrice: Math.round(numericPrice),
      });

      res.status(201).json({ success: true, data: alert });
    } catch (err) {
      next(err);
    }
  },

  unsubscribeAlert: async (req: Request, res: Response, next: NextFunction) => {
    const siteUrl = (process.env.SITE_URL || env.SITE_URL || 'https://pakprice-lime.vercel.app').replace(/\/+$/, '');
    const wantsJson = req.headers.accept?.includes('application/json') && !req.headers.accept?.includes('text/html');

    try {
      const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
      if (!token || !TOKEN_RE.test(token)) {
        if (wantsJson) {
          res.status(400).json({ success: false, message: 'Invalid unsubscribe token.' });
          return;
        }
        res.redirect(302, `${siteUrl}/alerts/unsubscribed?status=invalid`);
        return;
      }

      const ok = await alertService.unsubscribeByToken(token);
      if (wantsJson) {
        res.json({ success: ok, unsubscribed: ok });
        return;
      }
      res.redirect(302, `${siteUrl}/alerts/unsubscribed?status=${ok ? 'success' : 'invalid'}`);
    } catch (err) {
      if (wantsJson) {
        next(err);
        return;
      }
      res.redirect(302, `${siteUrl}/alerts/unsubscribed?status=invalid`);
    }
  },

  updateAlert: async (req: Request, res: Response, next: NextFunction) => {
    try {
      const validId = validateUuid(req.params.id);
      if (!validId) {
        throw { statusCode: 400, message: 'Invalid alert id' } as AppError;
      }
      const { targetPrice, targetPricePkr, isActive } = req.body ?? {};
      const rawTarget = targetPricePkr ?? targetPrice;
      let parsedPrice: number | undefined;
      if (rawTarget !== undefined) {
        const numericPrice = Number(rawTarget);
        if (!Number.isFinite(numericPrice) || numericPrice <= 0 || numericPrice > 100_000_000) {
          throw { statusCode: 400, message: 'targetPrice must be a positive number up to 100,000,000 PKR' } as AppError;
        }
        parsedPrice = Math.round(numericPrice);
      }

      const alert = await alertService.updateAlert(
        validId,
        req.user!.id,
        req.user?.email,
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
      await alertService.deleteAlert(validId, req.user!.id, req.user?.email);
      res.json({ success: true, data: { deleted: true } });
    } catch (err) {
      next(err);
    }
  },
};
