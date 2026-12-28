'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import apiClient from '@/lib/axios';
import { Loader2, Trash2, BellOff, Edit2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

export function AlertsList() {
  const [alerts, setAlerts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchAlerts();
  }, []);

  const fetchAlerts = async () => {
    setLoading(true);
    try {
      const res = await apiClient.get('/api/v1/alerts/my');
      setAlerts(res.data.data ?? []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const removeAlert = async (alertId: string) => {
    try {
      await apiClient.delete(`/api/v1/price-alerts/${alertId}`);
      setAlerts(alerts.filter(a => a.id !== alertId));
    } catch (err) {
      console.error(err);
    }
  };

  const toggleAlertActive = async (alert: any) => {
    try {
      const res = await apiClient.patch(`/api/v1/price-alerts/${alert.id}`, { isActive: !alert.is_active });
      setAlerts(alerts.map(a => a.id === alert.id ? res.data.data : a));
    } catch (err) {
      console.error(err);
    }
  };

  if (loading) return <div className="flex justify-center p-8"><Loader2 className="w-6 h-6 animate-spin text-primary" /></div>;

  if (alerts.length === 0) {
    return (
      <div className="bg-white border border-[#E7E5E4] rounded-2xl p-12 flex flex-col items-center justify-center text-center">
        <BellOff className="w-11 h-11 text-[#78716C] mb-4" />
        <h2 className="font-display text-xl font-bold text-[#111111] mb-2">No price alerts yet</h2>
        <p className="text-sm text-[#57534E] mb-6">
          Set up price alerts on products to get notified when prices drop.
        </p>
        <Button asChild className="rounded-full px-6">
          <Link href="/search">Browse Products</Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="bg-white border border-[#E7E5E4] rounded-2xl p-6">
      <h2 className="font-display text-xl font-bold text-[#111111] mb-6">Price Alerts</h2>

      <div className="divide-y divide-[#E7E5E4]">
        {alerts.map((alert) => {
          const product = alert.variant?.product;
          if (!product) return null;

          const prices = alert.variant?.prices || [];
          const currentLowest = prices.reduce((min: number | null, p: any) => 
            p.price != null && p.in_stock ? (min === null || p.price < min ? p.price : min) : min, null);

          const isTriggered = !alert.is_active && (alert.triggered_at != null || alert.notified_at != null);

          return (
            <div key={alert.id} className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-4 min-w-0">
                <div className="w-14 h-14 bg-[#F5F5F4] rounded-xl border border-[#E7E5E4] shrink-0 flex items-center justify-center overflow-hidden p-1.5">
                  {product.image_url ? (
                    <img src={product.image_url} alt={product.name} className="object-contain w-full h-full mix-blend-multiply" />
                  ) : (
                    <div className="w-full h-full bg-[#F5F5F4]" />
                  )}
                </div>
                <div className="min-w-0">
                  <Link href={`/products/${product.slug}`} className="font-semibold text-sm text-[#111111] hover:underline transition-colors line-clamp-1">
                    {product.name}
                  </Link>
                  <div className="text-xs text-[#78716C] mt-0.5">
                    Variant: <span className="font-medium text-[#111111]">{alert.variant?.name || 'Standard'}</span>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-[#78716C] mt-1 font-price tabular-nums">
                    <span>
                      Target: <strong className="text-[#111111]">Rs. {alert.target_price.toLocaleString('en-PK')}</strong>
                    </span>
                    <span>&middot;</span>
                    <span>
                      Current: <strong className="text-[#111111]">{currentLowest ? `Rs. ${currentLowest.toLocaleString('en-PK')}` : 'Unavailable'}</strong>
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-3 self-end sm:self-auto shrink-0">
                {isTriggered ? (
                  <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/20">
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
                  className="h-8 text-xs rounded-full"
                  onClick={() => toggleAlertActive(alert)}
                >
                  {isTriggered ? 'Re-activate' : alert.is_active ? 'Pause' : 'Resume'}
                </Button>
                
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-[#78716C] hover:text-rose-600 hover:bg-rose-50 rounded-full"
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
