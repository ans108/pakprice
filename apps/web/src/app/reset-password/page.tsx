'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, Check, CheckCircle2, Loader2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';
import { AuthCardShell } from '@/components/auth/AuthCardShell';
import { PasswordField } from '@/components/auth/PasswordField';
import {
  PasswordStrengthMeter,
  evaluatePasswordStrength,
} from '@/components/auth/PasswordStrengthMeter';
import { Skeleton } from '@/components/skeletons';

export default function ResetPasswordPage() {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [sessionReady, setSessionReady] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const router = useRouter();

  useEffect(() => {
    let active = true;

    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      if ((event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN') && session) {
        setSessionReady(true);
        setError(null);
        setCheckingSession(false);
      }
    });

    async function initRecovery() {
      try {
        const params = new URLSearchParams(window.location.search);
        const code = params.get('code');
        if (code) {
          const { error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
          if (!active) return;
          if (!exchangeErr) {
            setSessionReady(true);
            setCheckingSession(false);
            return;
          }
        }

        const { data: { session } } = await supabase.auth.getSession();
        if (!active) return;
        if (session) {
          setSessionReady(true);
        } else {
          setError('This reset link is invalid or has expired. Please request a new one.');
        }
      } catch {
        if (active) {
          setError('This reset link is invalid or has expired. Please request a new one.');
        }
      } finally {
        if (active) setCheckingSession(false);
      }
    }

    initRecovery();
    return () => {
      active = false;
      authSub.subscription.unsubscribe();
    };
  }, []);

  const strength = evaluatePasswordStrength(password);
  const hasConfirmInput = confirmPassword.length > 0;
  const passwordsMatch = hasConfirmInput && password === confirmPassword;
  const passwordsMismatch = hasConfirmInput && password !== confirmPassword;

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!strength.isValid) {
      setError('Password must be at least 8 characters and include both a letter and a number.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    const { error: updateError } = await supabase.auth.updateUser({ password });

    if (updateError) {
      const msg = updateError.message.toLowerCase();
      if (msg.includes('least') || msg.includes('weak') || msg.includes('short')) {
        setError('Password is too weak. Use at least 8 characters with letters and numbers.');
      } else if (msg.includes('same')) {
        setError('New password must be different from your previous password.');
      } else {
        setError('This reset link is invalid or has expired. Please request a new one.');
      }
      setLoading(false);
      return;
    }

    setDone(true);
    setLoading(false);
    setTimeout(() => {
      router.push('/login?reset=success');
    }, 1200);
  };

  if (done) {
    return (
      <AuthCardShell
        title="Password updated"
        subtitle="Redirecting you to sign in with your new password."
      >
        <div className="text-center space-y-5">
          <div className="w-12 h-12 rounded-2xl bg-[#F0FDF4] border border-[#BBF7D0] text-[#16A34A] flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
          </div>
          <Button asChild className="w-full h-11 rounded-xl bg-[#111111] text-white hover:bg-[#27272A] font-semibold text-sm">
            <Link href="/login?reset=success">Go to Sign In</Link>
          </Button>
        </div>
      </AuthCardShell>
    );
  }

  return (
    <AuthCardShell
      title="Set a new password"
      subtitle="Choose a strong password to secure your PakPrice account."
      footer={
        <Link href="/forgot-password" className="text-[#57534E] hover:text-[#111111] hover:underline font-medium">
          Request a new reset link
        </Link>
      }
    >
      {checkingSession ? (
        <div
          className="space-y-4 py-1"
          role="status"
          aria-busy="true"
          aria-label="Verifying reset link"
        >
          <span className="sr-only">Verifying reset link...</span>
          <div className="space-y-1.5">
            <Skeleton className="h-3.5 w-24 rounded" />
            <Skeleton className="h-11 w-full rounded-xl" />
          </div>
          <div className="space-y-1.5">
            <Skeleton className="h-3.5 w-32 rounded" />
            <Skeleton className="h-11 w-full rounded-xl" />
          </div>
          <Skeleton className="h-11 w-full rounded-xl mt-2" />
        </div>
      ) : (
        <>
          {error && (
            <div
              role="alert"
              className="mb-5 p-3.5 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-sm text-[#DC2626] flex items-start gap-2.5"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleUpdate} className="space-y-4" noValidate>
            <div>
              <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="reset-password">
                New Password
              </label>
              <PasswordField
                id="reset-password"
                value={password}
                onChange={setPassword}
                autoComplete="new-password"
                minLength={8}
                placeholder="Create a strong password"
                disabled={!sessionReady}
              />
              <PasswordStrengthMeter password={password} />
            </div>

            <div>
              <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="reset-confirm">
                Confirm Password
              </label>
              <PasswordField
                id="reset-confirm"
                value={confirmPassword}
                onChange={setConfirmPassword}
                autoComplete="new-password"
                minLength={8}
                placeholder="Re-enter your new password"
                disabled={!sessionReady}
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
              disabled={loading || !sessionReady || passwordsMismatch}
            >
              {loading ? (
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                  Updating password...
                </span>
              ) : (
                'Update Password'
              )}
            </Button>
          </form>
        </>
      )}
    </AuthCardShell>
  );
}
