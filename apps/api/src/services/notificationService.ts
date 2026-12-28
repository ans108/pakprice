import logger from '../utils/logger';
import { supabase } from '../database/supabase';
import { buildPriceDropEmail } from '@pakprice/shared';
import type { PriceAlert } from '@pakprice/shared';

export interface NotificationProvider {
  notifyPriceAlert(
    email: string,
    alert: PriceAlert,
    currentPrice: number,
    productName: string,
    productUrl?: string,
    options?: { variantLabel?: string | null; storeName?: string | null; unsubscribeUrl?: string | null }
  ): Promise<void>;
}

export class ConsoleNotificationProvider implements NotificationProvider {
  async notifyPriceAlert(
    email: string,
    alert: PriceAlert,
    currentPrice: number,
    productName: string,
    productUrl?: string
  ): Promise<void> {
    logger.info(
      {
        email,
        alertId: alert.id,
        targetPrice: alert.target_price,
        currentPrice,
        productName,
        productUrl,
      },
      'Price Alert Triggered (console fallback)'
    );
  }
}

export class ResendEmailNotificationProvider implements NotificationProvider {
  private apiKey: string;
  private fromAddress: string;
  private fallbackConsole: ConsoleNotificationProvider;

  constructor(
    apiKey: string,
    fromAddress = 'PakPrice Alerts <alerts@pakprice.me>'
  ) {
    this.apiKey = apiKey;
    this.fromAddress = fromAddress;
    this.fallbackConsole = new ConsoleNotificationProvider();
  }

  async notifyPriceAlert(
    email: string,
    alert: PriceAlert,
    currentPrice: number,
    productName: string,
    productUrl?: string,
    options?: { variantLabel?: string | null; storeName?: string | null; unsubscribeUrl?: string | null }
  ): Promise<void> {
    const siteUrl = (process.env.SITE_URL || 'https://pakprice-lime.vercel.app').replace(/\/+$/, '');
    const emailContent = buildPriceDropEmail({
      productName,
      variantLabel: options?.variantLabel,
      storeName: options?.storeName,
      currentPricePkr: currentPrice,
      targetPricePkr: alert.target_price,
      productUrl: productUrl || `${siteUrl}/search`,
      unsubscribeUrl: options?.unsubscribeUrl,
    });

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        signal: AbortSignal.timeout(8000),
        body: JSON.stringify({
          from: this.fromAddress,
          to: [email],
          subject: emailContent.subject,
          html: emailContent.html,
          text: emailContent.text,
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        logger.warn(
          { status: response.status, errorText },
          'Resend API returned non-OK response. Falling back to console log.'
        );
        await this.fallbackConsole.notifyPriceAlert(email, alert, currentPrice, productName, productUrl);
        return;
      }

      logger.info({ email, productName, currentPrice }, 'Dispatched live price alert email via Resend API');
    } catch (err: any) {
      logger.error({ err: err?.message }, 'Resend API request failed. Falling back to console log.');
      await this.fallbackConsole.notifyPriceAlert(email, alert, currentPrice, productName, productUrl);
    }
  }
}

export class NotificationService {
  private provider: NotificationProvider;

  constructor(provider: NotificationProvider) {
    this.provider = provider;
  }

  async sendPriceAlert(alertId: string, userId: string | null, currentPrice: number, productUrl?: string): Promise<void> {
    if (!supabase) return;

    const { data: alert, error: alertError } = await supabase
      .from('price_alerts')
      .select(`
        *,
        variant:product_variants(name, product:products(name, slug))
      `)
      .eq('id', alertId)
      .maybeSingle();

    if (alertError || !alert) {
      logger.error({ alertError, alertId }, 'Failed to fetch alert details for notification');
      return;
    }

    let email: string | null = (alert as any).email || null;
    if (!email && userId) {
      const { data: userResponse, error: userError } = await supabase.auth.admin.getUserById(userId);
      if (userError) {
        logger.error({ userError, userId }, 'Failed to fetch user email for notification');
        return;
      }
      email = userResponse?.user?.email || null;
    }

    if (!email) {
      logger.warn({ alertId }, 'No recipient email available for price alert notification');
      return;
    }

    const siteUrl = (process.env.SITE_URL || 'https://pakprice-lime.vercel.app').replace(/\/+$/, '');
    const apiBase = (process.env.API_BASE_URL || 'https://pakprice-api.vercel.app').replace(/\/+$/, '');
    const prod = (alert as any).variant?.product;
    const variantName = (alert as any).variant?.name || null;
    const productName = prod?.name || 'Product';
    const link = productUrl || (prod?.slug ? `${siteUrl}/products/${prod.slug}` : `${siteUrl}/search`);
    const unsubToken = (alert as any).unsubscribe_token;
    const unsubscribeUrl = unsubToken
      ? `${apiBase}/api/v1/alerts/unsubscribe?token=${encodeURIComponent(unsubToken)}`
      : null;

    await this.provider.notifyPriceAlert(
      email,
      alert as unknown as PriceAlert,
      currentPrice,
      productName,
      link,
      { variantLabel: variantName, unsubscribeUrl }
    );
  }
}

const activeProvider: NotificationProvider = process.env.RESEND_API_KEY
  ? new ResendEmailNotificationProvider(
      process.env.RESEND_API_KEY,
      process.env.ALERT_FROM_EMAIL || process.env.EMAIL_FROM || 'PakPrice Alerts <alerts@pakprice.me>'
    )
  : new ConsoleNotificationProvider();

export const notificationService = new NotificationService(activeProvider);
