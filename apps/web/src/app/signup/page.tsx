'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { Button } from '@/components/ui/button';

export default function SignupPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectUrl = searchParams.get('redirect') || '/account';

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    const { data, error: signUpError } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: {
          display_name: displayName,
        }
      }
    });

    if (signUpError) {
      const msg = signUpError.message.toLowerCase();
      if (msg.includes('user already registered') || msg.includes('already exists') || msg.includes('already registered')) {
        setError('An account with this email address already exists. Please sign in instead.');
      } else if (msg.includes('password') && msg.includes('least')) {
        setError('Password is too weak. It must be at least 6 characters long.');
      } else if (msg.includes('valid email')) {
        setError('Please enter a valid email address.');
      } else {
        setError(signUpError.message || 'Unable to create account. Please try again.');
      }
      setLoading(false);
    } else {
      if (data.session) {
        // Automatically signed in
        router.push(redirectUrl);
      } else {
        // Email verification required
        setSuccess(true);
        setLoading(false);
      }
    }
  };

  if (success) {
    return (
      <div className="container-section py-20 flex items-center justify-center min-h-[70vh]">
        <div className="w-full max-w-md bg-white p-8 rounded-2xl border border-[#E7E5E4] text-center">
          <h1 className="font-display text-2xl font-extrabold text-[#111111] mb-4">Check your email</h1>
          <p className="text-sm text-[#57534E] mb-6">
            We sent a verification link to <span className="font-medium text-[#111111]">{email}</span>. Please verify your email to continue.
          </p>
          <Button onClick={() => router.push('/login')} className="w-full rounded-full" variant="outline">
            Return to Login
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="container-section py-20 flex items-center justify-center min-h-[70vh]">
      <div className="w-full max-w-md bg-white p-8 rounded-2xl border border-[#E7E5E4]">
        <h1 className="font-display text-2xl font-extrabold text-[#111111] mb-2">Create Account</h1>
        <p className="text-sm text-[#57534E] mb-6">Join PakPrice to track prices and save</p>

        {error && (
          <div className="p-3 mb-4 text-sm text-rose-600 bg-rose-50 rounded-xl border border-rose-200">
            {error}
          </div>
        )}

        <form onSubmit={handleSignup} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="name">
              Name (Optional)
            </label>
            <input
              id="name"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-white border border-[#E7E5E4] rounded-xl text-sm text-[#111111] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10 transition-all"
              placeholder="Ali Ahmed"
            />
          </div>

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
            <label className="block text-sm font-medium text-[#111111] mb-1.5" htmlFor="password">
              Password
            </label>
            <input
              id="password"
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3.5 py-2.5 bg-white border border-[#E7E5E4] rounded-xl text-sm text-[#111111] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10 transition-all"
            />
            <p className="text-xs text-[#78716C] mt-1">Must be at least 6 characters</p>
          </div>

          <Button type="submit" className="w-full rounded-full" disabled={loading}>
            {loading ? 'Creating account...' : 'Sign Up'}
          </Button>
        </form>

        <div className="mt-6 text-center text-sm text-[#57534E]">
          Already have an account?{' '}
          <Link href={`/login?redirect=${encodeURIComponent(redirectUrl)}`} className="text-[#111111] hover:underline font-semibold">
            Sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
