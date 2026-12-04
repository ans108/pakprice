'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectUrl = searchParams.get('redirect') || '/account';

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const { error: signInError } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (signInError) {
      const msg = signInError.message.toLowerCase();
      if (msg.includes('invalid login credentials') || msg.includes('invalid credentials')) {
        setError('Invalid email or password. Please verify your credentials and try again.');
      } else if (msg.includes('email not confirmed')) {
        setError('Please verify your email address before signing in. Check your inbox for the link.');
      } else if (msg.includes('rate limit')) {
        setError('Too many sign-in attempts. Please wait a few moments and try again.');
      } else {
        setError(signInError.message || 'Sign in failed. Please try again.');
      }
      setLoading(false);
    } else {
      router.push(redirectUrl);
    }
  };

  return (
    <div className="container-section py-20 flex items-center justify-center min-h-[70vh]">
      <div className="w-full max-w-md bg-white p-8 rounded-2xl border border-[#E7E5E4]">
        <h1 className="font-display text-2xl font-extrabold text-[#111111] mb-2">Welcome Back</h1>
        <p className="text-sm text-[#57534E] mb-6">Sign in to your PakPrice account</p>

        {error && (
          <div className="p-3 mb-4 text-sm text-rose-600 bg-rose-50 rounded-xl border border-rose-200">
            {error}
          </div>
        )}

        <form onSubmit={handleLogin} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="email">
              Email Address
            </label>
            <input
              id="email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-white border border-[#E7E5E4] rounded-xl text-sm text-[#111111] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10 transition-all"
              placeholder="you@example.com"
            />
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-sm font-medium text-[#111111]" htmlFor="password">
                Password
              </label>
              <Link href="/forgot-password" className="text-xs font-medium text-[#57534E] hover:text-[#111111] hover:underline">
                Forgot password?
              </Link>
            </div>
            <input
              id="password"
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-white border border-[#E7E5E4] rounded-xl text-sm text-[#111111] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10 transition-all"
            />
          </div>

          <Button type="submit" className="w-full rounded-full" disabled={loading}>
            {loading ? 'Signing in...' : 'Sign In'}
          </Button>
        </form>

        <div className="mt-6 text-center text-sm text-[#57534E]">
          Don&apos;t have an account?{' '}
          <Link href={`/signup?redirect=${encodeURIComponent(redirectUrl)}`} className="text-[#111111] hover:underline font-semibold">
            Sign up
          </Link>
        </div>
      </div>
    </div>
  );
}
