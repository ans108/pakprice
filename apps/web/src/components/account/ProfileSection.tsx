'use client';

import React, { useState } from 'react';
import {
  Heart,
  Bell,
  Clock,
  CheckCircle2,
  Check,
  AlertCircle,
  Loader2,
  Lock,
  Pencil,
  ChevronRight,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import apiClient from '@/lib/axios';
import { Button } from '@/components/ui/button';
import { PasswordField } from '@/components/auth/PasswordField';
import {
  PasswordStrengthMeter,
  evaluatePasswordStrength,
} from '@/components/auth/PasswordStrengthMeter';
import { getUserDisplayName } from '@/utils/user';

type AccountTabId = 'profile' | 'favorites' | 'alerts' | 'search';

interface ProfileSectionProps {
  displayNameOverride?: string | null;
  onDisplayNameUpdated?: (nextName: string) => void;
  counts: {
    favorites: number;
    activeAlerts: number;
    recentSearches: number;
    loaded: boolean;
  };
  onSelectTab: (tab: AccountTabId) => void;
}

function formatFullDate(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'Asia/Karachi',
  });
}

export function ProfileSection({
  displayNameOverride,
  onDisplayNameUpdated,
  counts,
  onSelectTab,
}: ProfileSectionProps) {
  const { user } = useAuth();
  const resolvedName = displayNameOverride || getUserDisplayName(user);
  const isVerified = Boolean(user?.email_confirmed_at);
  const memberSince = formatFullDate(user?.created_at);

  // Inline Full Name edit state
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameSuccess, setNameSuccess] = useState(false);

  // Inline Change Password state
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState(false);

  const strength = evaluatePasswordStrength(newPassword);
  const hasConfirm = confirmPassword.length > 0;
  const passwordsMatch = hasConfirm && newPassword === confirmPassword;
  const passwordsMismatch = hasConfirm && newPassword !== confirmPassword;

  const startEditName = () => {
    setNameDraft(resolvedName === 'Account' ? '' : resolvedName);
    setNameError(null);
    setNameSuccess(false);
    setEditingName(true);
  };

  const handleSaveName = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = nameDraft.trim();
    if (cleaned.length < 2 || cleaned.length > 80) {
      setNameError('Full name must be between 2 and 80 characters.');
      return;
    }

    setSavingName(true);
    setNameError(null);

    const { error } = await supabase.auth.updateUser({
      data: {
        full_name: cleaned,
        name: cleaned,
        display_name: cleaned,
      },
    });

    if (error) {
      setNameError(error.message || 'Could not update your name. Please try again.');
      setSavingName(false);
      return;
    }

    // Best-effort sync with user_profiles table
    apiClient.patch('/api/v1/profile', { display_name: cleaned }).catch(() => {});

    onDisplayNameUpdated?.(cleaned);
    setSavingName(false);
    setEditingName(false);
    setNameSuccess(true);
    setTimeout(() => setNameSuccess(false), 3000);
  };

  const handleUpdatePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(false);

    if (!strength.isValid) {
      setPasswordError('Password must be at least 8 characters with a letter and a number.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Passwords do not match.');
      return;
    }

    setSavingPassword(true);
    const { error } = await supabase.auth.updateUser({ password: newPassword });

    if (error) {
      const msg = error.message.toLowerCase();
      if (msg.includes('same')) {
        setPasswordError('New password must be different from your previous password.');
      } else if (msg.includes('least') || msg.includes('weak') || msg.includes('short')) {
        setPasswordError('Password is too weak. Use at least 8 characters with letters and numbers.');
      } else {
        setPasswordError(error.message || 'Unable to update password. Please try again.');
      }
      setSavingPassword(false);
      return;
    }

    setSavingPassword(false);
    setNewPassword('');
    setConfirmPassword('');
    setPasswordOpen(false);
    setPasswordSuccess(true);
    setTimeout(() => setPasswordSuccess(false), 4500);
  };

  const overviewStats: Array<{
    tab: AccountTabId;
    label: string;
    value: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      tab: 'favorites',
      label: 'Saved Favorites',
      value: counts.favorites.toLocaleString('en-PK'),
      icon: Heart,
    },
    {
      tab: 'alerts',
      label: 'Active Price Alerts',
      value: counts.loaded ? counts.activeAlerts.toLocaleString('en-PK') : '—',
      icon: Bell,
    },
    {
      tab: 'search',
      label: 'Recent Searches',
      value: counts.loaded ? counts.recentSearches.toLocaleString('en-PK') : '—',
      icon: Clock,
    },
  ];

  return (
    <div className="space-y-6">
      {/* ── Quick Overview Strip ──────────────────────────────── */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        {overviewStats.map((stat) => {
          const Icon = stat.icon;
          return (
            <button
              key={stat.tab}
              type="button"
              onClick={() => onSelectTab(stat.tab)}
              className="group text-left bg-white border border-[#E7E5E4] rounded-2xl p-5 hover:border-[#111111]/30 transition-all cursor-pointer flex items-center justify-between gap-3"
            >
              <div>
                <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#78716C]">
                  <Icon className="w-3.5 h-3.5 text-[#78716C]" aria-hidden="true" />
                  <span>{stat.label}</span>
                </div>
                <p className="font-price text-2xl font-extrabold text-[#111111] tabular-nums mt-1.5">
                  {stat.value}
                </p>
              </div>
              <ChevronRight
                className="w-4 h-4 text-[#A8A29E] group-hover:text-[#111111] group-hover:translate-x-0.5 transition-all shrink-0"
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>

      {/* ── Card 1: Account Information ───────────────────────── */}
      <section className="bg-white border border-[#E7E5E4] rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#F5F5F4] flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base font-bold text-[#111111]">
              Account Information
            </h2>
            <p className="text-xs text-[#78716C] mt-0.5">
              Personal details used across your PakPrice account.
            </p>
          </div>
          {nameSuccess && (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#16A34A] shrink-0">
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              Updated
            </span>
          )}
        </div>

        <div className="divide-y divide-[#F5F5F4]">
          {/* Full Name row */}
          <div className="px-6 py-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-[#78716C]">Full Name</p>
                {!editingName ? (
                  <p className="text-sm font-semibold text-[#111111] mt-1 truncate">
                    {resolvedName}
                  </p>
                ) : (
                  <form onSubmit={handleSaveName} className="mt-2 space-y-2.5 max-w-md" noValidate>
                    <input
                      type="text"
                      autoComplete="name"
                      autoFocus
                      minLength={2}
                      maxLength={80}
                      value={nameDraft}
                      onChange={(e) => {
                        setNameDraft(e.target.value);
                        setNameError(null);
                      }}
                      className="w-full h-10 px-3.5 bg-white border border-[#D6D3D1] rounded-xl text-sm text-[#111111] focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10 transition-all"
                      placeholder="Enter your full name"
                    />
                    {nameError && (
                      <p className="text-xs text-[#DC2626]">{nameError}</p>
                    )}
                    <div className="flex items-center gap-2">
                      <Button
                        type="submit"
                        size="sm"
                        disabled={savingName}
                        className="h-9 px-4 rounded-xl bg-[#111111] text-white hover:bg-[#27272A] text-xs font-semibold"
                      >
                        {savingName ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                            Saving...
                          </span>
                        ) : (
                          'Save'
                        )}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={savingName}
                        onClick={() => {
                          setEditingName(false);
                          setNameError(null);
                        }}
                        className="h-9 px-4 rounded-xl border-[#E7E5E4] text-xs font-medium"
                      >
                        Cancel
                      </Button>
                    </div>
                  </form>
                )}
              </div>

              {!editingName && (
                <button
                  type="button"
                  onClick={startEditName}
                  className="self-start sm:self-center inline-flex items-center gap-1.5 px-3 h-8 rounded-lg border border-[#E7E5E4] bg-white text-xs font-medium text-[#57534E] hover:text-[#111111] hover:bg-[#F5F5F4] transition-colors cursor-pointer shrink-0"
                >
                  <Pencil className="w-3 h-3" aria-hidden="true" />
                  <span>Edit</span>
                </button>
              )}
            </div>
          </div>

          {/* Email Address row */}
          <div className="px-6 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#78716C]">Email Address</p>
              <p className="text-sm font-semibold text-[#111111] mt-1 truncate">
                {user?.email || '—'}
              </p>
              <p className="text-xs text-[#78716C] mt-0.5">
                Used for sign-in and price drop alerts
              </p>
            </div>
            {isVerified && (
              <span className="self-start sm:self-center inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D] text-[11px] font-semibold shrink-0">
                <CheckCircle2 className="w-3 h-3 text-[#16A34A]" aria-hidden="true" />
                Verified
              </span>
            )}
          </div>

          {/* Member Since row */}
          <div className="px-6 py-4">
            <p className="text-xs font-medium text-[#78716C]">Member Since</p>
            <p className="text-sm font-semibold text-[#111111] mt-1 font-sans">
              {memberSince}
            </p>
          </div>
        </div>
      </section>

      {/* ── Card 2: Security & Password ───────────────────────── */}
      <section className="bg-white border border-[#E7E5E4] rounded-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-[#F5F5F4]">
          <h2 className="font-display text-base font-bold text-[#111111]">
            Security &amp; Password
          </h2>
          <p className="text-xs text-[#78716C] mt-0.5">
            Keep your account protected with a strong password.
          </p>
        </div>

        <div className="px-6 py-5">
          {passwordSuccess && (
            <div
              role="status"
              className="mb-4 p-3.5 rounded-xl bg-[#F0FDF4] border border-[#BBF7D0] text-sm text-[#15803D] flex items-center gap-2"
            >
              <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" aria-hidden="true" />
              <span>Your password has been updated successfully.</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-9 h-9 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center text-[#57534E] shrink-0">
                <Lock className="w-4 h-4" aria-hidden="true" />
              </div>
              <div>
                <p className="text-xs font-medium text-[#78716C]">Password</p>
                <p className="text-sm font-semibold text-[#111111] tracking-widest mt-0.5">
                  &bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;
                </p>
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setPasswordOpen((prev) => !prev);
                setPasswordError(null);
                setNewPassword('');
                setConfirmPassword('');
              }}
              className="self-start sm:self-center h-9 px-4 rounded-xl border-[#E7E5E4] bg-white text-[#111111] hover:bg-[#F5F5F4] text-xs font-semibold shrink-0"
            >
              {passwordOpen ? 'Cancel' : 'Change Password'}
            </Button>
          </div>

          {passwordOpen && (
            <form
              onSubmit={handleUpdatePassword}
              className="mt-5 pt-5 border-t border-[#F5F5F4] space-y-4 max-w-md"
              noValidate
            >
              {passwordError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-xs text-[#DC2626] flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{passwordError}</span>
                </div>
              )}

              <div>
                <label
                  htmlFor="account-new-password"
                  className="block text-xs font-semibold text-[#111111] mb-1.5"
                >
                  New Password
                </label>
                <PasswordField
                  id="account-new-password"
                  value={newPassword}
                  onChange={setNewPassword}
                  autoComplete="new-password"
                  minLength={8}
                  placeholder="Enter a new password"
                />
                <PasswordStrengthMeter password={newPassword} />
              </div>

              <div>
                <label
                  htmlFor="account-confirm-password"
                  className="block text-xs font-semibold text-[#111111] mb-1.5"
                >
                  Confirm New Password
                </label>
                <PasswordField
                  id="account-confirm-password"
                  value={confirmPassword}
                  onChange={setConfirmPassword}
                  autoComplete="new-password"
                  minLength={8}
                  placeholder="Re-enter your new password"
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

              <div className="flex items-center gap-2.5 pt-1">
                <Button
                  type="submit"
                  disabled={savingPassword || passwordsMismatch}
                  className="h-10 px-5 rounded-xl bg-[#111111] text-white hover:bg-[#27272A] text-xs font-semibold"
                >
                  {savingPassword ? (
                    <span className="inline-flex items-center gap-1.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      Updating...
                    </span>
                  ) : (
                    'Update Password'
                  )}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingPassword}
                  onClick={() => {
                    setPasswordOpen(false);
                    setPasswordError(null);
                    setNewPassword('');
                    setConfirmPassword('');
                  }}
                  className="h-10 px-4 rounded-xl border-[#E7E5E4] text-xs font-medium"
                >
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </div>
      </section>
    </div>
  );
}
