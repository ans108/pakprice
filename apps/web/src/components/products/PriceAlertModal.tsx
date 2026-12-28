'use client';

import React, { useState, useEffect } from 'react';
import { Bell, X, Check, Loader2, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/AuthContext';
import apiClient from '@/lib/axios';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface PriceAlertModalProps {
  isOpen: boolean;
  onClose: () => void;
  variantId: string;
  variantName: string;
  productName: string;
  currentPrice: number | null;
}

export function PriceAlertModal({
  isOpen,
  onClose,
  variantId,
  variantName,
  productName,
  currentPrice,
}: PriceAlertModalProps) {
  const { user } = useAuth();
  const [email, setEmail] = useState<string>('');
  const [targetPrice, setTargetPrice] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedTarget, setSavedTarget] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    setSavedTarget(null);
    setTargetPrice(currentPrice && currentPrice > 0 ? Math.round(currentPrice * 0.95).toString() : '');
    setEmail(user?.email ?? '');
  }, [isOpen, variantId, currentPrice, user?.email]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    const parsedPrice = Math.round(Number(targetPrice));
    if (!Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      setError('Please enter a valid target price greater than 0.');
      return;
    }

    if (currentPrice && parsedPrice >= currentPrice) {
      setError(
        `Target price must be lower than the current lowest price (Rs. ${currentPrice.toLocaleString('en-PK')}).`
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.post('/api/v1/alerts', {
        email: cleanEmail,
        variantId,
        targetPricePkr: parsedPrice,
      });

      if (res.data?.success) {
        setSavedTarget(parsedPrice);
      }
    } catch (err: any) {
      const msg =
        err.response?.data?.message ||
        err.response?.data?.error?.message ||
        err.message ||
        'Failed to create price alert.';
      setError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const applyPreset = (discountPct: number) => {
    if (!currentPrice || currentPrice <= 0) return;
    const discounted = Math.round(currentPrice * (1 - discountPct / 100));
    setTargetPrice(discounted.toString());
    setError(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/35 backdrop-blur-[2px] animate-in fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="price-alert-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="relative w-full max-w-md p-6 bg-white border border-[#E7E5E4] rounded-2xl shadow-xl">
        <button
          type="button"
          onClick={onClose}
          className="absolute top-4 right-4 p-1.5 rounded-full text-[#78716C] hover:text-[#111111] hover:bg-[#F5F5F4] transition-colors cursor-pointer"
          aria-label="Close dialog"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="flex items-center gap-3 mb-5 pr-8">
          <div className="w-10 h-10 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] text-[#111111] flex items-center justify-center shrink-0">
            <Bell className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h3 id="price-alert-modal-title" className="font-display text-lg font-bold text-[#111111]">
              Set Price Alert
            </h3>
            <p className="text-xs text-[#78716C] truncate">
              {productName}
              {variantName && variantName !== 'Default' ? ` · ${variantName}` : ''}
            </p>
          </div>
        </div>

        {savedTarget !== null ? (
          <div className="py-6 text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-[#F0FDF4] border border-[#BBF7D0] text-[#16A34A] flex items-center justify-center mx-auto">
              <Check className="w-6 h-6" aria-hidden="true" />
            </div>
            <div>
              <h4 className="font-display text-base font-bold text-[#111111]">Alert set!</h4>
              <p className="text-sm text-[#57534E] mt-1 font-price tabular-nums leading-relaxed">
                We&apos;ll email <strong className="font-sans text-[#111111]">{email.trim().toLowerCase()}</strong> when this drops to{' '}
                <strong className="text-[#16A34A]">Rs. {savedTarget.toLocaleString('en-PK')}</strong> or below.
              </p>
            </div>
            <Button
              type="button"
              onClick={onClose}
              className="w-full h-11 rounded-xl bg-[#111111] text-white hover:bg-[#27272A] font-semibold text-sm"
            >
              Done
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            <div className="p-3.5 bg-[#F5F5F4]/80 rounded-xl border border-[#E7E5E4] flex items-center justify-between gap-3 text-xs">
              <span className="text-[#57534E]">Current lowest:</span>
              <span className="font-price font-bold text-[#111111] text-sm tabular-nums whitespace-nowrap">
                {currentPrice ? `Rs. ${currentPrice.toLocaleString('en-PK')}` : 'Out of stock'}
              </span>
            </div>

            <div>
              <label htmlFor="alert-target-price" className="block text-xs font-semibold text-[#111111] mb-1.5">
                Target Price (PKR)
              </label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-[#78716C]">
                  Rs.
                </span>
                <input
                  id="alert-target-price"
                  type="number"
                  inputMode="numeric"
                  required
                  min={1}
                  value={targetPrice}
                  onChange={(e) => {
                    setTargetPrice(e.target.value);
                    setError(null);
                  }}
                  placeholder="e.g. 145000"
                  className="w-full h-11 pl-10 pr-4 bg-white border border-[#D6D3D1] rounded-xl text-base sm:text-sm font-price font-medium text-[#111111] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10 transition-all tabular-nums"
                />
              </div>
            </div>

            {currentPrice && currentPrice > 0 && (
              <div className="grid grid-cols-3 gap-2">
                {[5, 10, 15].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => applyPreset(pct)}
                    className="py-2 px-2 text-xs font-semibold rounded-xl border border-[#E7E5E4] bg-white text-[#111111] hover:border-[#111111] hover:bg-[#F5F5F4] transition-colors font-price tabular-nums cursor-pointer"
                  >
                    -{pct}%
                  </button>
                ))}
              </div>
            )}

            <div>
              <label htmlFor="alert-email" className="block text-xs font-semibold text-[#111111] mb-1.5">
                Email Address
              </label>
              <input
                id="alert-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError(null);
                }}
                placeholder="you@example.com"
                className="w-full h-11 px-3.5 bg-white border border-[#D6D3D1] rounded-xl text-base sm:text-sm text-[#111111] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10 transition-all"
              />
            </div>

            <p className="text-[11px] text-[#78716C] leading-relaxed">
              We&apos;ll send one email when a live in-stock offer drops to your target price, with a 1-click unsubscribe link.
            </p>

            {error && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-xs flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex gap-2.5 pt-1">
              <Button
                type="button"
                variant="outline"
                className="w-1/3 h-11 rounded-xl border-[#D6D3D1]"
                onClick={onClose}
                disabled={submitting}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                className="w-2/3 h-11 rounded-xl bg-[#111111] text-white hover:bg-[#27272A] font-semibold text-sm"
                disabled={submitting || !targetPrice || !email}
              >
                {submitting ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                    Saving...
                  </span>
                ) : (
                  'Create Price Alert'
                )}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
