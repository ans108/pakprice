'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { AlertCircle, ArrowLeft, Loader2, MailCheck } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { AuthCardShell } from '@/components/auth/AuthCardShell';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    setLoading(true);
    setError(null);

    const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
      redirectTo: `${window.location.origin}/reset-password`,
    });

    if (resetError && resetError.message.toLowerCase().includes('rate limit')) {
      setError('Too many requests. Please wait a few minutes before trying again.');
      setLoading(false);
      return;
    }

    // Neutral response prevents revealing whether an account exists for this email
    setSubmitted(true);
    setLoading(false);
  };

  if (submitted) {
    return (
      <AuthCardShell
        title="Check your inbox"
        subtitle="If an account exists for that email, we've sent a password reset link."
      >
        <div className="text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-[#F0FDF4] border border-[#BBF7D0] text-[#16A34A] flex items-center justify-center mx-auto">
            <MailCheck className="w-6 h-6" aria-hidden="true" />
          </div>
          <p className="text-sm text-[#57534E] leading-relaxed">
            Follow the link sent to <strong className="text-[#111111]">{email.trim().toLowerCase()}</strong>.
            If it doesn&apos;t arrive within a few minutes, check your spam folder.
          </p>
          <Button
            asChild
            variant="outline"
            className="w-full h-11 rounded-xl border-[#D6D3D1] font-semibold text-sm"
          >
            <Link href="/login">Back to Sign In</Link>
          </Button>
        </div>
      </AuthCardShell>
    );
  }

  return (
    <AuthCardShell
      title="Forgot password?"
      subtitle="Enter your email address and we'll send you a secure reset link."
      footer={
        <Link
          href="/login"
          className="inline-flex items-center gap-1.5 text-[#57534E] hover:text-[#111111] font-medium transition-colors"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          Back to Sign In
        </Link>
      }
    >
      {error && (
        <div
          role="alert"
          className="mb-5 p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#DC2626] flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleReset} className="space-y-4" noValidate>
        <div>
          <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="forgot-email">
            Email Address
          </label>
          <input
            id="forgot-email"
            type="email"
            inputMode="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full h-11 px-3.5 bg-white border border-[#D6D3D1] rounded-xl text-base sm:text-sm text-[#111111] placeholder:text-[#A8A29E] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10 transition-all"
            placeholder="you@example.com"
          />
        </div>

        <Button
          type="submit"
          className="w-full h-11 rounded-xl bg-[#111111] text-white hover:bg-[#27272A] font-semibold text-sm"
          disabled={loading}
        >
          {loading ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              Sending link...
            </span>
          ) : (
            'Send Reset Link'
          )}
        </Button>
      </form>
    </AuthCardShell>
  );
}
