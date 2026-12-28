'use client';

import React, { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { cn } from '@/utils/cn';

interface PasswordFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoComplete?: string;
  required?: boolean;
  minLength?: number;
  disabled?: boolean;
  hasError?: boolean;
  ariaDescribedBy?: string;
}

export function PasswordField({
  id,
  value,
  onChange,
  placeholder = '••••••••',
  autoComplete = 'current-password',
  required = true,
  minLength,
  disabled = false,
  hasError = false,
  ariaDescribedBy,
}: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);

  return (
    <div className="relative">
      <input
        id={id}
        type={visible ? 'text' : 'password'}
        required={required}
        minLength={minLength}
        disabled={disabled}
        autoComplete={autoComplete}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={hasError || undefined}
        aria-describedby={ariaDescribedBy}
        className={cn(
          'w-full h-11 pl-3.5 pr-11 bg-white border rounded-xl text-base sm:text-sm text-[#111111] placeholder:text-[#A8A29E] transition-all',
          'focus:outline-none focus:ring-2',
          hasError
            ? 'border-[#DC2626] focus:border-[#DC2626] focus:ring-[#DC2626]/15'
            : 'border-[#D6D3D1] focus:border-[#111111] focus:ring-[#111111]/10',
          disabled && 'opacity-60 cursor-not-allowed'
        )}
      />
      <button
        type="button"
        onClick={() => setVisible((prev) => !prev)}
        aria-label={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        tabIndex={0}
        className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-[#78716C] hover:text-[#111111] hover:bg-[#F5F5F4] transition-colors cursor-pointer"
      >
        {visible ? (
          <EyeOff className="w-4 h-4" aria-hidden="true" />
        ) : (
          <Eye className="w-4 h-4" aria-hidden="true" />
        )}
      </button>
    </div>
  );
}
