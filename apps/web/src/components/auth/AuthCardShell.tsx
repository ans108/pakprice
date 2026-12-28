import React from 'react';
import Link from 'next/link';
import { TrendingDown } from 'lucide-react';

interface AuthCardShellProps {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}

export function AuthCardShell({ title, subtitle, children, footer }: AuthCardShellProps) {
  return (
    <div className="min-h-[calc(100svh-64px)] bg-[#FAFAF9] px-4 py-10 sm:py-16 flex items-center justify-center">
      <div className="w-full max-w-[440px]">
        <div className="bg-white rounded-2xl border border-[#E7E5E4] shadow-sm p-7 sm:p-8">
          <div className="flex flex-col items-center text-center mb-7">
            <Link
              href="/"
              className="inline-flex items-center gap-2 mb-5 group"
              aria-label="PakPrice home"
            >
              <span className="font-display text-[22px] font-extrabold tracking-tight text-[#111111]">
                PakPrice
              </span>
              <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/15 group-hover:scale-105 transition-transform">
                <TrendingDown className="w-3.5 h-3.5" aria-hidden="true" />
              </span>
            </Link>
            <h1 className="font-display text-2xl sm:text-[26px] font-extrabold text-[#111111] tracking-tight leading-tight">
              {title}
            </h1>
            <p className="text-sm text-[#57534E] mt-1.5 leading-relaxed max-w-xs">
              {subtitle}
            </p>
          </div>

          {children}
        </div>

        {footer && (
          <div className="mt-5 text-center text-sm text-[#57534E]">{footer}</div>
        )}
      </div>
    </div>
  );
}
