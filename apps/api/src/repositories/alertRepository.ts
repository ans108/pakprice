import crypto from 'crypto';
import { SupabaseClient } from '@supabase/supabase-js';

export interface CreatePriceAlertInput {
  userId?: string | null;
  email?: string | null;
  variantId: string;
  productId?: string | null;
  targetPrice: number;
}

export class AlertRepository {
  constructor(private readonly db: SupabaseClient) {}

  async findByUserIdOrEmail(
    userId: string,
    email?: string | null,
    pagination?: { page?: number; limit?: number }
  ) {
    const page = Math.max(1, pagination?.page ?? 1);
    const limit = Math.min(Math.max(1, pagination?.limit ?? 20), 50);
    const offset = (page - 1) * limit;
    const normalizedEmail = email?.trim().toLowerCase() || null;

    const runQuery = (withExtendedCols: boolean) => {
      const cols = withExtendedCols
        ? `id, user_id, email, product_id, variant_id, target_price, is_active, triggered_at, notified_at, last_notified_price_pkr, created_at,
           variant:product_variants (
             id, product_id, name, image_url,
             product:products ( id, name, slug, image_url ),
             prices ( price, in_stock )
           )`
        : `id, user_id, variant_id, target_price, is_active, triggered_at, created_at,
           variant:product_variants (
             id, product_id, name, image_url,
             product:products ( id, name, slug, image_url ),
             prices ( price, in_stock )
           )`;

      let q = this.db.from('price_alerts').select(cols);
      if (withExtendedCols && normalizedEmail) {
        q = q.or(`user_id.eq.${userId},email.eq.${normalizedEmail}`);
      } else {
        q = q.eq('user_id', userId);
      }

      return q
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + limit);
    };

    let res = await runQuery(true);
    if (res.error && /column .* does not exist/i.test(res.error.message || '')) {
      res = await runQuery(false);
    }
    if (res.error) throw res.error;

    const rawRows = res.data ?? [];
    const hasMore = rawRows.length > limit;
    const items = hasMore ? rawRows.slice(0, limit) : rawRows;

    return {
      items,
      pagination: {
        page,
        limit,
        hasMore,
      },
    };
  }

  async findById(alertId: string) {
    const { data, error } = await this.db
      .from('price_alerts')
      .select('*')
      .eq('id', alertId)
      .maybeSingle();
    if (error) throw error;
    return data;
  }

  async countActiveByEmail(email: string): Promise<number> {
    const { count, error } = await this.db
      .from('price_alerts')
      .select('id', { count: 'exact', head: true })
      .eq('email', email.toLowerCase())
      .eq('is_active', true);
    if (error) {
      if (/column .* does not exist/i.test(error.message || '')) return 0;
      throw error;
    }
    return count ?? 0;
  }

  async getVariantInfo(variantId: string): Promise<{
    id: string;
    product_id: string;
    name: string;
    lowestInStockPrice: number | null;
  } | null> {
    const { data, error } = await this.db
      .from('product_variants')
      .select('id, product_id, name, prices(price, in_stock)')
      .eq('id', variantId)
      .eq('is_active', true)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;

    const prices: Array<{ price: number; in_stock: boolean }> = Array.isArray((data as any).prices)
      ? (data as any).prices
      : [];
    const inStockPrices = prices
      .filter((p) => p?.in_stock && typeof p.price === 'number' && p.price > 0)
      .map((p) => Number(p.price));

    return {
      id: data.id,
      product_id: data.product_id,
      name: data.name,
      lowestInStockPrice: inStockPrices.length > 0 ? Math.min(...inStockPrices) : null,
    };
  }

  async upsertAlert(input: CreatePriceAlertInput) {
    const normalizedEmail = input.email ? input.email.trim().toLowerCase() : null;
    const unsubscribeToken = crypto.randomBytes(24).toString('hex');

    // Check existing alert for this user or email + variant
    if (input.userId) {
      const { data: existingByUser } = await this.db
        .from('price_alerts')
        .select('id')
        .eq('user_id', input.userId)
        .eq('variant_id', input.variantId)
        .maybeSingle();

      if (existingByUser?.id) {
        const updatePayload: Record<string, any> = {
          target_price: input.targetPrice,
          is_active: true,
          triggered_at: null,
          notified_at: null,
          last_notified_price_pkr: null,
          unsubscribe_token: unsubscribeToken,
        };
        if (normalizedEmail) updatePayload.email = normalizedEmail;
        if (input.productId) updatePayload.product_id = input.productId;

        const { data, error } = await this.db
          .from('price_alerts')
          .update(updatePayload)
          .eq('id', existingByUser.id)
          .select('id, user_id, email, product_id, variant_id, target_price, is_active, triggered_at, notified_at, created_at')
          .single();

        if (!error) return data;
        // Fallback when migration 019 hasn't run yet
        if (/column .* does not exist/i.test(error.message || '')) {
          const { data: fbData, error: fbErr } = await this.db
            .from('price_alerts')
            .update({ target_price: input.targetPrice, is_active: true, triggered_at: null })
            .eq('id', existingByUser.id)
            .select('id, user_id, variant_id, target_price, is_active, triggered_at, created_at')
            .single();
          if (fbErr) throw fbErr;
          return fbData;
        }
        throw error;
      }
    } else if (normalizedEmail) {
      const { data: existingByEmail, error: findErr } = await this.db
        .from('price_alerts')
        .select('id')
        .eq('email', normalizedEmail)
        .eq('variant_id', input.variantId)
        .eq('is_active', true)
        .maybeSingle();

      if (findErr && /column .* does not exist/i.test(findErr.message || '')) {
        const err: any = new Error('Guest email alerts require database migration 019 to be applied.');
        err.code = 'MIGRATION_019_MISSING';
        throw err;
      }

      if (existingByEmail?.id) {
        const { data, error } = await this.db
          .from('price_alerts')
          .update({
            target_price: input.targetPrice,
            is_active: true,
            triggered_at: null,
            notified_at: null,
            last_notified_price_pkr: null,
            unsubscribe_token: unsubscribeToken,
            product_id: input.productId ?? null,
          })
          .eq('id', existingByEmail.id)
          .select('id, user_id, email, product_id, variant_id, target_price, is_active, triggered_at, notified_at, created_at')
          .single();
        if (error) throw error;
        return data;
      }
    }

    const insertPayload: Record<string, any> = {
      user_id: input.userId ?? null,
      email: normalizedEmail,
      product_id: input.productId ?? null,
      variant_id: input.variantId,
      target_price: input.targetPrice,
      unsubscribe_token: unsubscribeToken,
      is_active: true,
      triggered_at: null,
    };

    const { data, error } = await this.db
      .from('price_alerts')
      .insert(insertPayload)
      .select('id, user_id, email, product_id, variant_id, target_price, is_active, triggered_at, notified_at, created_at')
      .single();

    if (!error) return data;

    // Fallback for logged-in users before migration 019 is applied
    if (input.userId && /column .* does not exist/i.test(error.message || '')) {
      const { data: fbData, error: fbErr } = await this.db
        .from('price_alerts')
        .insert({
          user_id: input.userId,
          variant_id: input.variantId,
          target_price: input.targetPrice,
        })
        .select('id, user_id, variant_id, target_price, is_active, triggered_at, created_at')
        .single();
      if (fbErr) throw fbErr;
      return fbData;
    }

    if (!input.userId && /column .* does not exist|null value in column "user_id"/i.test(error.message || '')) {
      const err: any = new Error('Guest email alerts require database migration 019 to be applied.');
      err.code = 'MIGRATION_019_MISSING';
      throw err;
    }

    throw error;
  }

  async unsubscribeByToken(token: string): Promise<boolean> {
    const { data, error } = await this.db
      .from('price_alerts')
      .update({ is_active: false })
      .eq('unsubscribe_token', token)
      .select('id')
      .maybeSingle();
    if (error) throw error;
    return Boolean(data?.id);
  }

  async update(
    alertId: string,
    userId: string,
    email: string | null | undefined,
    updates: { target_price?: number; is_active?: boolean; triggered_at?: string | null; notified_at?: string | null }
  ) {
    const normalizedEmail = email?.trim().toLowerCase() || null;
    let q = this.db.from('price_alerts').update(updates).eq('id', alertId);
    if (normalizedEmail) {
      q = q.or(`user_id.eq.${userId},email.eq.${normalizedEmail}`);
    } else {
      q = q.eq('user_id', userId);
    }

    const { data, error } = await q
      .select('id, user_id, variant_id, target_price, is_active, triggered_at, created_at')
      .maybeSingle();
    if (error && /column .* does not exist/i.test(error.message || '')) {
      const cleanUpdates = {
        ...(updates.target_price !== undefined ? { target_price: updates.target_price } : {}),
        ...(updates.is_active !== undefined ? { is_active: updates.is_active } : {}),
        ...(updates.triggered_at !== undefined ? { triggered_at: updates.triggered_at } : {}),
      };
      const fb = await this.db
        .from('price_alerts')
        .update(cleanUpdates)
        .eq('id', alertId)
        .eq('user_id', userId)
        .select('id, user_id, variant_id, target_price, is_active, triggered_at, created_at')
        .maybeSingle();
      if (fb.error) throw fb.error;
      return fb.data;
    }
    if (error) throw error;
    return data;
  }

  async deleteById(alertId: string, userId: string, email?: string | null) {
    const normalizedEmail = email?.trim().toLowerCase() || null;
    let q = this.db.from('price_alerts').delete({ count: 'exact' }).eq('id', alertId);
    if (normalizedEmail) {
      q = q.or(`user_id.eq.${userId},email.eq.${normalizedEmail}`);
    } else {
      q = q.eq('user_id', userId);
    }

    const { error, count } = await q;
    if (error && /column .* does not exist/i.test(error.message || '')) {
      const fb = await this.db
        .from('price_alerts')
        .delete({ count: 'exact' })
        .eq('id', alertId)
        .eq('user_id', userId);
      if (fb.error) throw fb.error;
      return (fb.count ?? 0) > 0;
    }
    if (error) throw error;
    return (count ?? 0) > 0;
  }

  /** Find all active, untriggered alerts */
  async findActiveAlerts() {
    const { data, error } = await this.db
      .from('price_alerts')
      .select('id, user_id, email, variant_id, target_price, triggered_at, unsubscribe_token')
      .eq('is_active', true)
      .is('triggered_at', null);
    if (error) throw error;
    return data ?? [];
  }

  async claimAndTriggerAlert(alertId: string): Promise<any | null> {
    const { data, error } = await this.db
      .from('price_alerts')
      .update({
        is_active: false,
        triggered_at: new Date().toISOString(),
      })
      .eq('id', alertId)
      .eq('is_active', true)
      .is('triggered_at', null)
      .select('id, user_id, variant_id, target_price, is_active, triggered_at')
      .maybeSingle();

    if (error) throw error;
    return data;
  }

  async claimAndTriggerMatchingAlerts(variantId: string, currentPrice: number): Promise<any[]> {
    const { data, error } = await this.db
      .from('price_alerts')
      .update({
        is_active: false,
        triggered_at: new Date().toISOString(),
      })
      .eq('variant_id', variantId)
      .gte('target_price', currentPrice)
      .eq('is_active', true)
      .is('triggered_at', null)
      .select('id, user_id, variant_id, target_price, is_active, triggered_at');

    if (error) throw error;
    return data ?? [];
  }

  async setTriggered(alertId: string) {
    const { error } = await this.db
      .from('price_alerts')
      .update({
        is_active: false,
        triggered_at: new Date().toISOString(),
      })
      .eq('id', alertId);
    if (error) throw error;
  }
}
