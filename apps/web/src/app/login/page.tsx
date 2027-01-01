'use client';

import React, { Suspense, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { AuthCardShell } from '@/components/auth/AuthCardShell';
import { Skeleton } from '@/components/skeletons';
import { PasswordField } from '@/components/auth/PasswordField';

function safeRedirectPath(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/account';
  return raw;
}

function LoginForm() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();

  const redirectUrl = safeRedirectPath(searchParams.get('redirect'));
  const resetSuccess = searchParams.get('reset') === 'success';
  const verified = searchParams.get('verified') === 'true';
  const infoMessage = searchParams.get('message');
  const statusBanner = resetSuccess
    ? 'Your password has been updated. Sign in with your new password.'
    : verified
      ? 'Email verified! You can now sign in to your account.'
      : infoMessage
        ? infoMessage.slice(0, 140)
        : null;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError('Please enter your email address.');
      return;
    }

    setLoading(true);
    setError(null);

    const { error: signInError } = await supabase.auth.signInWithPassword({
      email: cleanEmail,
      password,
    });

    if (signInError) {
      const msg = signInError.message.toLowerCase();
      if (msg.includes('invalid login credentials') || msg.includes('invalid credentials')) {
        setError('Invalid email or password. Please check your credentials and try again.');
      } else if (msg.includes('email not confirmed')) {
        setError('Please verify your email address before signing in. Check your inbox for the verification link.');
      } else if (msg.includes('rate limit')) {
        setError('Too many sign-in attempts. Please wait a few moments and try again.');
      } else {
        setError(signInError.message || 'Sign in failed. Please try again.');
      }
      setLoading(false);
      return;
    }

    router.push(redirectUrl);
  };

  return (
    <AuthCardShell
      title="Welcome back"
      subtitle="Track PKR prices across 5 Pakistani stores and get instant drop alerts."
      footer={
        <>
          Don&apos;t have an account?{' '}
          <Link
            href={`/signup?redirect=${encodeURIComponent(redirectUrl)}`}
            className="text-[#111111] font-semibold hover:underline"
          >
            Create account
          </Link>
        </>
      }
    >
      {statusBanner && (
        <div
          role="status"
          className="mb-5 p-3.5 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] text-sm text-[#15803D] flex items-start gap-2.5"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#16A34A]" aria-hidden="true" />
          <span>{statusBanner}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mb-5 p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#DC2626] flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleLogin} className="space-y-4" noValidate>
        <div>
          <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="login-email">
            Email Address
          </label>
          <input
            id="login-email"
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
          <div className="flex items-center justify-between mb-1.5">
            <label className="block text-sm font-medium text-[#111111]" htmlFor="login-password">
              Password
            </label>
            <Link
              href="/forgot-password"
              className="text-xs font-medium text-[#57534E] hover:text-[#111111] hover:underline"
            >
              Forgot password?
            </Link>
          </div>
          <PasswordField
            id="login-password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            placeholder="Enter your password"
          />
        </div>

        <Button
          type="submit"
          className="w-full h-11 rounded-xl bg-[#111111] text-white hover:bg-[#27272A] font-semibold text-sm mt-2"
          disabled={loading}
        >
          {loading ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              Signing in...
            </span>
          ) : (
            'Sign In'
          )}
        </Button>
      </form>
    </AuthCardShell>
  );
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div
          className="min-h-[calc(100svh-64px)] bg-[#FAFAF9] flex items-center justify-center px-4 py-10"
          role="status"
          aria-busy="true"
          aria-label="Loading sign in"
        >
          <div className="w-full max-w-[440px] rounded-2xl border border-[#E7E5E4] bg-white p-7 sm:p-8 space-y-5">
            <div className="space-y-2 flex flex-col items-center">
              <Skeleton className="h-6 w-28 rounded" />
              <Skeleton className="h-7 w-44 rounded-lg" />
              <Skeleton className="h-4 w-64 rounded" />
            </div>
            <div className="space-y-3.5">
              <Skeleton className="h-11 w-full rounded-xl" />
              <Skeleton className="h-11 w-full rounded-xl" />
              <Skeleton className="h-11 w-full rounded-xl" />
            </div>
          </div>
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  );
}
