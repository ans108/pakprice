import { AlertRepository } from '../repositories/alertRepository';
import { supabase } from '../database/supabase';
import { AppError } from '../middleware/errorHandler';

const MAX_ACTIVE_ALERTS_PER_EMAIL = 15;

export class AlertService {
  private repository: AlertRepository;

  constructor() {
    this.repository = new AlertRepository(supabase!);
  }

  async getAlerts(userId: string, email?: string | null, pagination?: { page?: number; limit?: number }) {
    return await this.repository.findByUserIdOrEmail(userId, email, pagination);
  }

  async getAlert(alertId: string) {
    return await this.repository.findById(alertId);
  }

  async createAlert(input: {
    userId?: string | null;
    email?: string | null;
    variantId: string;
    targetPrice: number;
  }) {
    if (!Number.isFinite(input.targetPrice) || input.targetPrice <= 0) {
      throw { statusCode: 400, message: 'Target price must be greater than 0 PKR' } as AppError;
    }

    const roundedTarget = Math.round(input.targetPrice);
    const variant = await this.repository.getVariantInfo(input.variantId);
    if (!variant) {
      throw { statusCode: 404, message: 'Product variant not found' } as AppError;
    }

    if (variant.lowestInStockPrice !== null && roundedTarget >= variant.lowestInStockPrice) {
      throw {
        statusCode: 400,
        message: `Target price must be lower than the current lowest in-stock price (Rs. ${variant.lowestInStockPrice.toLocaleString('en-PK')}).`,
      } as AppError;
    }

    const normalizedEmail = input.email?.trim().toLowerCase() || null;
    if (normalizedEmail) {
      const activeCount = await this.repository.countActiveByEmail(normalizedEmail);
      if (activeCount >= MAX_ACTIVE_ALERTS_PER_EMAIL) {
        throw {
          statusCode: 429,
          message: `Maximum of ${MAX_ACTIVE_ALERTS_PER_EMAIL} active alerts reached for this email.`,
        } as AppError;
      }
    }

    try {
      return await this.repository.upsertAlert({
        userId: input.userId ?? null,
        email: normalizedEmail,
        variantId: variant.id,
        productId: variant.product_id,
        targetPrice: roundedTarget,
      });
    } catch (err: any) {
      if (err?.code === 'MIGRATION_019_MISSING') {
        throw {
          statusCode: 503,
          message: 'Email price alerts are temporarily unavailable until database migration 019 is applied. Please sign in to set an alert.',
        } as AppError;
      }
      if (err?.code === '23505') {
        throw {
          statusCode: 409,
          message: 'An alert already exists for this configuration. Please update it in your account.',
        } as AppError;
      }
      throw err;
    }
  }

  async unsubscribeByToken(token: string): Promise<boolean> {
    return await this.repository.unsubscribeByToken(token);
  }

  async updateAlert(
    alertId: string,
    userId: string,
    email: string | null | undefined,
    targetPrice?: number,
    isActive?: boolean
  ) {
    if (targetPrice !== undefined && targetPrice <= 0) {
      throw { statusCode: 400, message: 'Target price must be greater than 0' } as AppError;
    }

    const updates: {
      target_price?: number;
      is_active?: boolean;
      triggered_at?: string | null;
      notified_at?: string | null;
    } = {};
    if (targetPrice !== undefined) {
      updates.target_price = Math.round(targetPrice);
      updates.triggered_at = null;
      updates.notified_at = null;
    }
    if (isActive !== undefined) {
      updates.is_active = isActive;
      if (isActive) {
        updates.triggered_at = null;
        updates.notified_at = null;
      }
    }

    const updated = await this.repository.update(alertId, userId, email, updates);
    if (!updated) {
      throw { statusCode: 404, message: 'Alert not found or access denied' } as AppError;
    }
    return updated;
  }

  async deleteAlert(alertId: string, userId: string, email?: string | null) {
    const deleted = await this.repository.deleteById(alertId, userId, email);
    if (!deleted) {
      throw { statusCode: 404, message: 'Alert not found or access denied' } as AppError;
    }
  }
}

export const alertService = new AlertService();
