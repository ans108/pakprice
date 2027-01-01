'use client';

import React, { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertCircle, Check, Loader2, MailCheck } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { AuthCardShell } from '@/components/auth/AuthCardShell';
import { Skeleton } from '@/components/skeletons';
import { PasswordField } from '@/components/auth/PasswordField';
import {
  PasswordStrengthMeter,
  evaluatePasswordStrength,
} from '@/components/auth/PasswordStrengthMeter';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function safeRedirectPath(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/account';
  return raw;
}

function SignupForm() {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [touchedName, setTouchedName] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectUrl = safeRedirectPath(searchParams.get('redirect'));

  const trimmedName = fullName.trim();
  const nameError =
    touchedName && trimmedName.length < 2
      ? 'Full name must be at least 2 characters.'
      : trimmedName.length > 80
        ? 'Full name must be 80 characters or fewer.'
        : null;

  const strength = evaluatePasswordStrength(password);
  const hasConfirmInput = confirmPassword.length > 0;
  const passwordsMatch = hasConfirmInput && password === confirmPassword;
  const passwordsMismatch = hasConfirmInput && password !== confirmPassword;

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setTouchedName(true);
    setError(null);

    if (trimmedName.length < 2 || trimmedName.length > 80) {
      setError('Please enter your full name (2–80 characters).');
      return;
    }

    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      setError('Please enter a valid email address.');
      return;
    }

    if (!strength.isValid) {
      setError('Password must be at least 8 characters and include both a letter and a number.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);

    const { data, error: signUpError } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        emailRedirectTo: `${window.location.origin}/login?verified=true`,
        data: {
          display_name: trimmedName,
          full_name: trimmedName,
          name: trimmedName,
        },
      },
    });

    if (signUpError) {
      const msg = signUpError.message.toLowerCase();
      if (msg.includes('user already registered') || msg.includes('already exists') || msg.includes('already registered')) {
        setError('An account with this email already exists. Please sign in instead.');
      } else if (msg.includes('password') && (msg.includes('least') || msg.includes('weak'))) {
        setError('Password is too weak. Use at least 8 characters with letters and numbers.');
      } else if (msg.includes('valid email')) {
        setError('Please enter a valid email address.');
      } else if (msg.includes('rate limit')) {
        setError('Too many signup attempts. Please wait a few moments and try again.');
      } else {
        setError(signUpError.message || 'Unable to create account. Please try again.');
      }
      setLoading(false);
      return;
    }

    if (data.session) {
      router.push(redirectUrl);
    } else {
      setSuccess(true);
      setLoading(false);
    }
  };

  if (success) {
    return (
      <AuthCardShell
        title="Check your inbox"
        subtitle="We sent a verification link to confirm your email address."
      >
        <div className="text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-[#F0FDF4] border border-[#BBF7D0] text-[#16A34A] flex items-center justify-center mx-auto">
            <MailCheck className="w-6 h-6" aria-hidden="true" />
          </div>
          <p className="text-sm text-[#57534E] leading-relaxed">
            Open the link sent to <strong className="text-[#111111]">{email.trim().toLowerCase()}</strong>.
            If you don&apos;t see it within a minute, check your spam or promotions folder.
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
      title="Create your account"
      subtitle="Track PKR prices across 5 Pakistani stores and get instant drop alerts."
      footer={
        <>
          Already have an account?{' '}
          <Link
            href={`/login?redirect=${encodeURIComponent(redirectUrl)}`}
            className="text-[#111111] font-semibold hover:underline"
          >
            Sign in
          </Link>
        </>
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

      <form onSubmit={handleSignup} className="space-y-4" noValidate>
        <div>
          <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="signup-name">
            Full Name
          </label>
          <input
            id="signup-name"
            type="text"
            autoComplete="name"
            required
            minLength={2}
            maxLength={80}
            value={fullName}
            onBlur={() => setTouchedName(true)}
            onChange={(e) => setFullName(e.target.value)}
            aria-invalid={Boolean(nameError) || undefined}
            className={`w-full h-11 px-3.5 bg-white border rounded-xl text-base sm:text-sm text-[#111111] placeholder:text-[#A8A29E] focus:outline-none focus:ring-2 transition-all ${
              nameError
                ? 'border-[#DC2626] focus:border-[#DC2626] focus:ring-[#DC2626]/15'
                : 'border-[#D6D3D1] focus:border-[#111111] focus:ring-[#111111]/10'
            }`}
            placeholder="Ali Ahmed"
          />
          {nameError && (
            <p className="mt-1.5 text-xs text-[#DC2626]">{nameError}</p>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="signup-email">
            Email Address
          </label>
          <input
            id="signup-email"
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

        <div>
          <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="signup-password">
            Password
          </label>
          <PasswordField
            id="signup-password"
            value={password}
            onChange={setPassword}
            autoComplete="new-password"
            minLength={8}
            placeholder="Create a strong password"
          />
          <PasswordStrengthMeter password={password} />
        </div>

        <div>
          <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="signup-confirm">
            Confirm Password
          </label>
          <PasswordField
            id="signup-confirm"
            value={confirmPassword}
            onChange={setConfirmPassword}
            autoComplete="new-password"
            minLength={8}
            placeholder="Re-enter your password"
            hasError={passwordsMismatch}
          />
          {passwordsMatch && (
            <p className="mt-1.5 text-xs font-medium text-[#16A34A] inline-flex items-center gap-1">
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              Passwords match
            </p>
          )}
          {passwordsMismatch && (
            <p className="mt-1.5 text-xs text-[#DC2626]">
              Passwords do not match
            </p>
          )}
        </div>

        <Button
          type="submit"
          className="w-full h-11 rounded-xl bg-[#111111] text-white hover:bg-[#27272A] font-semibold text-sm mt-2"
          disabled={loading || passwordsMismatch}
        >
          {loading ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              Creating account...
            </span>
          ) : (
            'Create Account'
          )}
        </Button>
      </form>
    </AuthCardShell>
  );
}

export default function SignupPage() {
  return (
    <Suspense
      fallback={
        <div
          className="min-h-[calc(100svh-64px)] bg-[#FAFAF9] flex items-center justify-center px-4 py-10"
          role="status"
          aria-busy="true"
          aria-label="Loading sign up"
        >
          <div className="w-full max-w-[440px] rounded-2xl border border-[#E7E5E4] bg-white p-7 sm:p-8 space-y-5">
            <div className="space-y-2 flex flex-col items-center">
              <Skeleton className="h-6 w-28 rounded" />
              <Skeleton className="h-7 w-48 rounded-lg" />
              <Skeleton className="h-4 w-64 rounded" />
            </div>
            <div className="space-y-3.5">
              <Skeleton className="h-11 w-full rounded-xl" />
              <Skeleton className="h-11 w-full rounded-xl" />
              <Skeleton className="h-11 w-full rounded-xl" />
              <Skeleton className="h-11 w-full rounded-xl" />
              <Skeleton className="h-11 w-full rounded-xl" />
            </div>
          </div>
        </div>
      }
    >
      <SignupForm />
    </Suspense>
  );
}
