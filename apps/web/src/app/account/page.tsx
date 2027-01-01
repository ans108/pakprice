'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  User,
  Heart,
  Bell,
  Clock,
  CheckCircle2,
  LogOut,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useFavorites } from '@/contexts/FavoritesContext';
import { AuthGuard } from '@/components/auth/AuthGuard';
import { ProfileSection } from '@/components/account/ProfileSection';
import { FavoritesList } from '@/components/account/FavoritesList';
import { AlertsList } from '@/components/account/AlertsList';
import { SearchHistoryList } from '@/components/account/SearchHistoryList';
import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';
import { getUserDisplayName, getUserInitials } from '@/utils/user';
import apiClient from '@/lib/axios';

type AccountTabId = 'profile' | 'favorites' | 'alerts' | 'search';

function formatMemberSinceMonth(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Karachi',
  });
}

function AccountDashboardContent() {
  const { user, signOut } = useAuth();
  const { favorites } = useFavorites();
  const [activeTab, setActiveTab] = useState<AccountTabId>('profile');
  const [activeAlertsCount, setActiveAlertsCount] = useState<number>(0);
  const [recentSearchesCount, setRecentSearchesCount] = useState<number>(0);
  const [countsLoaded, setCountsLoaded] = useState<boolean>(false);
  const [localNameOverride, setLocalNameOverride] = useState<string | null>(null);

  useEffect(() => {
    const hash = window.location.hash.replace('#', '');
    if (hash === 'profile' || hash === 'favorites' || hash === 'alerts' || hash === 'search') {
      setActiveTab(hash);
    }
  }, []);

  const refreshCounts = useCallback(async () => {
    if (!user) return;
    try {
      const [alertsRes, historyRes] = await Promise.allSettled([
        apiClient.get('/api/v1/alerts/my', { params: { limit: 50 } }),
        apiClient.get('/api/v1/search-history', { params: { limit: 50 } }),
      ]);

      if (alertsRes.status === 'fulfilled') {
        const list: any[] = alertsRes.value.data?.data ?? [];
        setActiveAlertsCount(list.filter((a) => Boolean(a?.is_active)).length);
      }
      if (historyRes.status === 'fulfilled') {
        const list: any[] = historyRes.value.data?.data ?? [];
        setRecentSearchesCount(list.length);
      }
    } finally {
      setCountsLoaded(true);
    }
  }, [user]);

  useEffect(() => {
    void refreshCounts();
  }, [refreshCounts]);

  const handleTabChange = (val: AccountTabId) => {
    setActiveTab(val);
    window.history.replaceState(null, '', `#${val}`);
  };

  const displayName = localNameOverride || getUserDisplayName(user);
  const initials = localNameOverride
    ? (() => {
        const words = localNameOverride.trim().split(/\s+/).filter(Boolean);
        return words.length >= 2
          ? (words[0][0] + words[words.length - 1][0]).toUpperCase()
          : (words[0]?.slice(0, 2).toUpperCase() || 'A');
      })()
    : getUserInitials(user);

  const isVerified = Boolean(user?.email_confirmed_at);
  const memberSinceMonth = formatMemberSinceMonth(user?.created_at);

  const tabs: Array<{
    id: AccountTabId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: number;
  }> = [
    { id: 'profile', label: 'Profile', icon: User },
    { id: 'favorites', label: 'Favorites', icon: Heart, badge: favorites.length },
    { id: 'alerts', label: 'Price Alerts', icon: Bell, badge: activeAlertsCount },
    { id: 'search', label: 'Search History', icon: Clock },
  ];

  return (
    <div className="min-h-[calc(100svh-64px)] bg-[#FAFAF9]">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-12">
        {/* ── Top Account Identity Header ─────────────────────── */}
        <header className="bg-white border border-[#E7E5E4] rounded-2xl p-6 sm:p-7 mb-8 flex flex-col sm:flex-row sm:items-center justify-between gap-5">
          <div className="flex items-center gap-4 min-w-0">
            <div
              className="w-14 h-14 rounded-full bg-[#111111] text-white font-display text-lg font-bold flex items-center justify-center shrink-0 tracking-wide"
              aria-hidden="true"
            >
              {initials}
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-xl sm:text-2xl font-extrabold text-[#111111] tracking-tight truncate">
                  {displayName}
                </h1>
                {isVerified && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#F0FDF4] border border-[#BBF7D0] text-[#15803D] text-[11px] font-semibold shrink-0">
                    <CheckCircle2 className="w-3 h-3 text-[#16A34A]" aria-hidden="true" />
                    Verified
                  </span>
                )}
              </div>

              {user?.email && (
                <p className="text-sm text-[#57534E] truncate mt-0.5">{user.email}</p>
              )}

              {memberSinceMonth && (
                <p className="text-xs text-[#78716C] mt-1 font-sans">
                  Member since {memberSinceMonth}
                </p>
              )}
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={() => void signOut()}
            className="self-start sm:self-center gap-2 h-10 px-4 rounded-xl border-[#E7E5E4] bg-white text-[#111111] hover:bg-[#F5F5F4] text-sm font-medium shrink-0"
          >
            <LogOut className="w-4 h-4 text-[#57534E]" aria-hidden="true" />
            <span>Sign Out</span>
          </Button>
        </header>

        {/* ── 2-Column Dashboard Layout ───────────────────────── */}
        <div className="grid grid-cols-1 md:grid-cols-[230px_1fr] gap-6 md:gap-8 items-start">
          {/* Sidebar (desktop) / Scrollable pill strip (mobile) */}
          <nav
            aria-label="Account sections"
            className="flex md:flex-col gap-1.5 overflow-x-auto no-scrollbar pb-1 -mx-4 px-4 md:mx-0 md:px-0 md:sticky md:top-24"
          >
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleTabChange(tab.id)}
                  className={cn(
                    'flex items-center justify-between gap-2.5 px-4 py-2.5 rounded-full md:rounded-xl text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                    isActive
                      ? 'bg-[#111111] text-white'
                      : 'text-[#57534E] hover:bg-[#F5F5F4] hover:text-[#111111]'
                  )}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Icon
                      className={cn('w-4 h-4 shrink-0', isActive ? 'text-white' : 'text-[#78716C]')}
                    />
                    <span>{tab.label}</span>
                  </span>

                  {typeof tab.badge === 'number' && tab.badge > 0 && (
                    <span
                      className={cn(
                        'min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-bold font-price tabular-nums inline-flex items-center justify-center',
                        isActive
                          ? 'bg-white/20 text-white'
                          : 'bg-[#F5F5F4] text-[#111111] border border-[#E7E5E4]'
                      )}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Active Tab Content */}
          <div key={activeTab} className="min-w-0 fade-in-content">
            {activeTab === 'profile' && (
              <ProfileSection
                displayNameOverride={localNameOverride}
                onDisplayNameUpdated={(nextName) => setLocalNameOverride(nextName)}
                counts={{
                  favorites: favorites.length,
                  activeAlerts: activeAlertsCount,
                  recentSearches: recentSearchesCount,
                  loaded: countsLoaded,
                }}
                onSelectTab={handleTabChange}
              />
            )}
            {activeTab === 'favorites' && <FavoritesList />}
            {activeTab === 'alerts' && (
              <AlertsList onActiveCountChange={(count) => setActiveAlertsCount(count)} />
            )}
            {activeTab === 'search' && (
              <SearchHistoryList onCountChange={(count) => setRecentSearchesCount(count)} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default function AccountPage() {
  return (
    <AuthGuard>
      <AccountDashboardContent />
    </AuthGuard>
  );
}
