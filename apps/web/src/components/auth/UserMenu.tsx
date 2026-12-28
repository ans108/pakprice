'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@/contexts/AuthContext';
import { Button } from '@/components/ui/button';
import { LogOut, Heart, Settings, Bell } from 'lucide-react';
import { cn } from '@/utils/cn';
import { getUserDisplayName, getUserInitials } from '@/utils/user';

export function UserMenu() {
  const { user, signOut } = useAuth();
  const [open, setOpen] = useState(false);

  if (!user) return null;

  const displayName = getUserDisplayName(user);
  const initials = getUserInitials(user);

  return (
    <div className="relative z-50">
      <Button
        variant="ghost"
        size="sm"
        className="gap-2 pl-1.5 pr-3 h-9 rounded-full hover:bg-[#F5F5F4]"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-label={`Account menu for ${displayName}`}
      >
        <div className="w-7 h-7 rounded-full bg-[#111111] flex items-center justify-center text-[11px] font-bold tracking-wide text-white shrink-0">
          {initials}
        </div>
        <span className="hidden sm:inline-block max-w-[140px] truncate text-sm font-medium text-[#111111]">
          {displayName}
        </span>
      </Button>

      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-0 mt-2 w-60 rounded-2xl border border-[#E7E5E4] bg-white shadow-xl p-2 z-50 animate-in fade-in slide-in-from-top-2">
            <div className="px-3 py-2.5 border-b border-[#E7E5E4] mb-1.5 flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-[#111111] flex items-center justify-center text-xs font-bold text-white shrink-0">
                {initials}
              </div>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#111111] truncate">{displayName}</p>
                {user.email && (
                  <p className="text-xs text-[#78716C] truncate">{user.email}</p>
                )}
              </div>
            </div>
            
            <MenuLink href="/account" icon={<Settings className="w-4 h-4" />} onClick={() => setOpen(false)}>
              Dashboard
            </MenuLink>
            <MenuLink href="/account#favorites" icon={<Heart className="w-4 h-4" />} onClick={() => setOpen(false)}>
              Favorites
            </MenuLink>
            <MenuLink href="/account#alerts" icon={<Bell className="w-4 h-4" />} onClick={() => setOpen(false)}>
              Price Alerts
            </MenuLink>
            
            <div className="my-1.5 border-t border-[#E7E5E4]" />

            <button
              onClick={() => {
                setOpen(false);
                signOut();
              }}
              className="w-full flex items-center gap-2 px-3 py-2 text-sm text-rose-600 hover:bg-rose-50 rounded-xl transition-colors text-left font-medium"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function MenuLink({ href, icon, children, onClick }: { href: string; icon: React.ReactNode; children: React.ReactNode; onClick: () => void }) {
  return (
    <Link
      href={href}
      onClick={onClick}
      className={cn(
        'flex items-center gap-2 px-3 py-2 text-sm rounded-xl transition-colors font-medium',
        'text-[#57534E] hover:text-[#111111] hover:bg-[#F5F5F4]'
      )}
    >
      {icon}
      {children}
    </Link>
  );
}
