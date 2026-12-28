'use client';

import React from 'react';
import { Check } from 'lucide-react';
import { cn } from '@/utils/cn';

export function evaluatePasswordStrength(password: string) {
  const hasMinLen = password.length >= 8;
  const hasLetter = /[A-Za-z]/.test(password);
  const hasNumber = /\d/.test(password);
  const hasMixedOrSymbol =
    (/[a-z]/.test(password) && /[A-Z]/.test(password)) || /[^A-Za-z0-9]/.test(password);
  const hasExtraLen = password.length >= 12;

  let score = 0;
  if (password.length > 0) {
    if (hasMinLen) score++;
    if (hasLetter && hasNumber) score++;
    if (hasMixedOrSymbol) score++;
    if (hasExtraLen && hasMinLen && hasLetter && hasNumber) score++;
    if (score === 0) score = 1;
  }

  const label =
    score === 0 ? '' : score === 1 ? 'Weak' : score === 2 ? 'Fair' : score === 3 ? 'Good' : 'Strong';

  const isValid = hasMinLen && hasLetter && hasNumber;

  return { score, label, hasMinLen, hasLetterAndNumber: hasLetter && hasNumber, isValid };
}

interface PasswordStrengthMeterProps {
  password: string;
}

export function PasswordStrengthMeter({ password }: PasswordStrengthMeterProps) {
  const { score, label, hasMinLen, hasLetterAndNumber } = evaluatePasswordStrength(password);

  const segmentColor = (idx: number) => {
    if (idx >= score) return 'bg-[#E7E5E4]';
    if (score <= 1) return 'bg-[#DC2626]';
    if (score === 2) return 'bg-[#D97706]';
    return 'bg-[#16A34A]';
  };

  return (
    <div className="mt-2 space-y-2">
      {password.length > 0 && (
        <div className="flex items-center gap-2">
          <div className="grid grid-cols-4 gap-1.5 flex-1" aria-hidden="true">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className={cn('h-1 rounded-full transition-colors duration-200', segmentColor(idx))}
              />
            ))}
          </div>
          <span
            className={cn(
              'text-[11px] font-semibold min-w-[44px] text-right',
              score <= 1 ? 'text-[#DC2626]' : score === 2 ? 'text-[#D97706]' : 'text-[#16A34A]'
            )}
          >
            {label}
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span
          className={cn(
            'inline-flex items-center gap-1 transition-colors',
            hasMinLen ? 'text-[#16A34A] font-medium' : 'text-[#78716C]'
          )}
        >
          <Check className={cn('w-3.5 h-3.5', hasMinLen ? 'opacity-100' : 'opacity-40')} aria-hidden="true" />
          8+ characters
        </span>
        <span
          className={cn(
            'inline-flex items-center gap-1 transition-colors',
            hasLetterAndNumber ? 'text-[#16A34A] font-medium' : 'text-[#78716C]'
          )}
        >
          <Check
            className={cn('w-3.5 h-3.5', hasLetterAndNumber ? 'opacity-100' : 'opacity-40')}
            aria-hidden="true"
          />
          Letter &amp; number
        </span>
      </div>
    </div>
  );
}
