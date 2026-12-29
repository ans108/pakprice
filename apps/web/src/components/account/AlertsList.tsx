'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import apiClient from '@/lib/axios';
import { Loader2, Trash2, Bell } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface AlertsListProps {
  onActiveCountChange?: (activeCount: number) => void;
}

export function AlertsList({ onActiveCountChange }: AlertsListProps) {
  const [alerts, setAlerts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    void fetchAlerts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const syncAlerts = (next: any[]) => {
    setAlerts(next);
    onActiveCountChange?.(next.filter((a) => Boolean(a?.is_active)).length);
  };

  const fetchAlerts = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get('/api/v1/alerts/my');
      syncAlerts(res.data.data ?? []);
    } catch {
      syncAlerts([]);
    } finally {
      setLoading(false);
    }
  };

  const removeAlert = async (alertId: string) => {
    try {
      await apiClient.delete(`/api/v1/price-alerts/${alertId}`);
      syncAlerts(alerts.filter((a) => a.id !== alertId));
    } catch (err) {
      console.error(err);
    }
  };

  const toggleAlertActive = async (alert: any) => {
    try {
      const res = await apiClient.patch(`/api/v1/price-alerts/${alert.id}`, {
        isActive: !alert.is_active,
      });
      syncAlerts(alerts.map((a) => (a.id === alert.id ? { ...a, ...res.data.data } : a)));
    } catch (err) {
      console.error(err);
    }
  };

  if (loading) {
    return (
      <div className="bg-white border border-[#E7E5E4] rounded-2xl p-12 flex justify-center">
        <Loader2 className="w-6 h-6 animate-spin text-[#111111]" />
      </div>
    );
  }

  if (alerts.length === 0) {
    return (
      <div className="bg-white border border-[#E7E5E4] rounded-2xl px-6 py-14 flex flex-col items-center justify-center text-center">
        <div className="w-14 h-14 rounded-2xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center mb-4">
          <Bell className="w-6 h-6 text-[#57534E]" aria-hidden="true" />
        </div>
        <h2 className="font-display text-lg font-bold text-[#111111]">No price alerts yet</h2>
        <p className="text-sm text-[#57534E] mt-1.5 mb-6 max-w-sm">
          Set a target PKR price on any product page and we&apos;ll email you when it drops.
        </p>
        <Button
          asChild
          className="h-10 px-6 rounded-full bg-[#111111] text-white hover:bg-[#27272A] text-sm font-semibold"
        >
          <Link href="/search">Explore Products</Link>
        </Button>
      </div>
    );
  }

  const activeCount = alerts.filter((a) => Boolean(a?.is_active)).length;

  return (
    <div className="bg-white border border-[#E7E5E4] rounded-2xl overflow-hidden">
      <div className="px-6 py-4 border-b border-[#F5F5F4] flex items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-base font-bold text-[#111111]">Price Alerts</h2>
          <p className="text-xs text-[#78716C] mt-0.5">
            Automatic email notifications when live offers hit your target.
          </p>
        </div>
        <span className="text-xs font-medium text-[#78716C] font-price tabular-nums shrink-0">
          {activeCount} active
        </span>
      </div>

      <div className="divide-y divide-[#F5F5F4]">
        {alerts.map((alert) => {
          const product = alert.variant?.product;
          if (!product) return null;

          const prices = alert.variant?.prices || [];
          const currentLowest = prices.reduce(
            (min: number | null, p: any) =>
              p.price != null && p.in_stock
                ? min === null || p.price < min
                  ? p.price
                  : min
                : min,
            null
          );

          const isTriggered =
            !alert.is_active && (alert.triggered_at != null || alert.notified_at != null);

          return (
            <div
              key={alert.id}
              className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#FAFAFA] transition-colors"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-14 h-14 bg-[#F5F5F4] rounded-xl border border-[#E7E5E4] shrink-0 flex items-center justify-center overflow-hidden p-1.5">
                  {product.image_url ? (
                    <img
                      src={product.image_url}
                      alt={product.name}
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                      className="object-contain w-full h-full mix-blend-multiply"
                    />
                  ) : (
                    <div className="w-full h-full bg-[#F5F5F4]" />
                  )}
                </div>
                <div className="min-w-0">
                  <Link
                    href={`/products/${product.slug}`}
                    className="font-semibold text-sm text-[#111111] hover:underline transition-colors line-clamp-1"
                  >
                    {product.name}
                  </Link>
                  <div className="text-xs text-[#78716C] mt-0.5">
                    Variant:{' '}
                    <span className="font-medium text-[#57534E]">
                      {alert.variant?.name || 'Standard'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[#78716C] mt-1 font-price tabular-nums">
                    <span>
                      Target:{' '}
                      <strong className="text-[#111111]">
                        Rs. {Number(alert.target_price).toLocaleString('en-PK')}
                      </strong>
                    </span>
                    <span>&middot;</span>
                    <span>
                      Current:{' '}
                      <strong className="text-[#111111]">
                        {currentLowest
                          ? `Rs. ${Number(currentLowest).toLocaleString('en-PK')}`
                          : 'Unavailable'}
                      </strong>
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2.5 self-end sm:self-auto shrink-0">
                {isTriggered ? (
                  <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[#F0FDF4] text-[#15803D] border border-[#BBF7D0]">
                    Triggered
                  </span>
                ) : alert.is_active ? (
                  <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[#F5F5F4] text-[#111111] border border-[#E7E5E4]">
                    Active
                  </span>
                ) : (
                  <span className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-[#F5F5F4] text-[#78716C] border border-[#E7E5E4]">
                    Paused
                  </span>
                )}

                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs rounded-full border-[#E7E5E4]"
                  onClick={() => toggleAlertActive(alert)}
                >
                  {isTriggered ? 'Re-activate' : alert.is_active ? 'Pause' : 'Resume'}
                </Button>

                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-[#78716C] hover:text-[#DC2626] hover:bg-[#FEF2F2] rounded-full"
                  onClick={() => removeAlert(alert.id)}
                  aria-label="Delete alert"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
