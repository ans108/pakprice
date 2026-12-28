import type { Metadata } from 'next';
import Link from 'next/link';
import { BellOff, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';

export const metadata: Metadata = {
  title: 'Price Alert Unsubscribed',
  robots: { index: false, follow: false },
};

export default async function AlertUnsubscribedPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  const isSuccess = status !== 'invalid';

  return (
    <div className="min-h-[calc(100svh-64px)] bg-[#FAFAF9] px-4 py-16 flex items-center justify-center">
      <div className="w-full max-w-[440px] bg-white rounded-2xl border border-[#E7E5E4] shadow-sm p-8 text-center">
        <div
          className={`w-12 h-12 rounded-2xl flex items-center justify-center mx-auto mb-5 border ${
            isSuccess
              ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#16A34A]'
              : 'bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]'
          }`}
        >
          {isSuccess ? (
            <BellOff className="w-6 h-6" aria-hidden="true" />
          ) : (
            <AlertCircle className="w-6 h-6" aria-hidden="true" />
          )}
        </div>

        <h1 className="font-display text-2xl font-extrabold text-[#111111] tracking-tight">
          {isSuccess ? 'Alert unsubscribed' : 'Invalid unsubscribe link'}
        </h1>
        <p className="text-sm text-[#57534E] mt-2 mb-7 leading-relaxed">
          {isSuccess
            ? 'You will no longer receive price drop emails for this product alert.'
            : 'This unsubscribe link is invalid or has already been removed. Manage alerts anytime from your PakPrice account.'}
        </p>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <Button
            asChild
            className="flex-1 h-11 rounded-xl bg-[#111111] text-white hover:bg-[#27272A] font-semibold text-sm"
          >
            <Link href="/search">Browse Products</Link>
          </Button>
          <Button
            asChild
            variant="outline"
            className="flex-1 h-11 rounded-xl border-[#D6D3D1] font-semibold text-sm"
          >
            <Link href="/account#alerts">My Alerts</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
