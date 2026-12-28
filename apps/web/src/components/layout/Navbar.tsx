'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Menu, X, TrendingDown, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';
import { useAuth } from '@/contexts/AuthContext';
import { UserMenu } from '@/components/auth/UserMenu';
import { clearHomeSearchState } from '@/lib/recentActivity';

const navLinks = [
  { href: '/', label: 'Home' },
  { href: '/search', label: 'Search' },
  { href: '/stores', label: 'Stores' },
  { href: '/coupons', label: 'Coupons' },
  { href: '/bank-offers', label: 'Bank Offers' },
  { href: '/about', label: 'About' },
];

export default function Navbar() {
  const pathname = usePathname();
  const { user } = useAuth();
  const [mounted, setMounted] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const isRouteActive = (href: string) => {
    if (href === '/') return pathname === '/';
    return pathname === href || pathname?.startsWith(`${href}/`);
  };

  return (
    <header className="fixed top-0 inset-x-0 z-50 bg-white/95 backdrop-blur-md border-b border-[#F1F5F9]">
      <nav
        className="container-section flex items-center justify-between h-14 sm:h-16"
        aria-label="Main navigation"
      >
        {/* Wordmark */}
        <Link
          href="/"
          onClick={() => clearHomeSearchState()}
          className="flex items-center gap-2 group shrink-0"
          aria-label="PakPrice home"
        >
          <span className="font-display text-[22px] font-extrabold tracking-tight text-[#111111]">
            PakPrice
          </span>
          <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/15 group-hover:scale-105 transition-transform">
            <TrendingDown className="w-3.5 h-3.5" aria-hidden="true" />
          </span>
        </Link>

        {/* Centered floating pill navigation */}
        <div className="hidden md:flex items-center gap-0.5 rounded-full bg-[#F5F5F4] p-1 border border-[#E7E5E4]/70">
          {navLinks.map((link) => {
            const active = isRouteActive(link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                onClick={link.href === '/' ? () => clearHomeSearchState() : undefined}
                className={cn(
                  'px-4 py-1.5 rounded-full text-sm font-medium transition-all whitespace-nowrap',
                  active
                    ? 'bg-[#111111] text-white'
                    : 'text-[#57534E] hover:text-[#111111] hover:bg-white/70'
                )}
              >
                {link.label}
              </Link>
            );
          })}
        </div>

        {/* Desktop auth actions (zero theme toggle) */}
        <div className="hidden md:flex items-center gap-2 shrink-0 min-w-[144px] justify-end">
          {mounted && user ? (
            <UserMenu />
          ) : (
            mounted && (
              <div className="flex items-center gap-1.5">
                <Link
                  href="/login"
                  className="px-3.5 py-2 rounded-full text-sm font-medium text-[#57534E] hover:text-[#111111] hover:bg-[#F5F5F4] transition-colors"
                >
                  Log in
                </Link>
                <Link
                  href="/signup"
                  className="px-4 py-2 rounded-full text-sm font-medium bg-[#111111] text-white hover:bg-[#27272A] transition-colors"
                >
                  Sign up
                </Link>
              </div>
            )
          )}
        </div>

        {/* Mobile quick search + menu toggle */}
        <div className="flex md:hidden items-center gap-1">
          <Link
            href="/search"
            aria-label="Search products"
            className="w-11 h-11 rounded-full flex items-center justify-center text-[#111111] hover:bg-[#F5F5F4] transition-colors"
          >
            <Search className="w-5 h-5" aria-hidden="true" />
          </Link>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setMobileOpen((prev) => !prev)}
            aria-label={mobileOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={mobileOpen}
            id="mobile-menu-toggle"
            className="w-11 h-11 rounded-full text-[#111111] hover:bg-[#F5F5F4]"
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </Button>
        </div>
      </nav>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div
          className="md:hidden bg-white border-b border-[#E7E5E4] shadow-lg animate-fade-in"
          id="mobile-menu"
        >
          <div className="container-section py-4 flex flex-col gap-1">
            {navLinks.map((link) => {
              const active = isRouteActive(link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  className={cn(
                    'min-h-[48px] flex items-center px-4 rounded-xl text-sm font-medium transition-colors',
                    active
                      ? 'bg-[#111111] text-white'
                      : 'text-[#57534E] hover:text-[#111111] hover:bg-[#F5F5F4]'
                  )}
                  onClick={() => {
                    if (link.href === '/') clearHomeSearchState();
                    setMobileOpen(false);
                  }}
                >
                  {link.label}
                </Link>
              );
            })}
            <div className="pt-3 mt-2 border-t border-[#E7E5E4] flex flex-col gap-2.5">
              {user ? (
                <Button variant="outline" className="w-full h-12 justify-center rounded-full" asChild>
                  <Link href="/account" onClick={() => setMobileOpen(false)}>
                    Account Dashboard
                  </Link>
                </Button>
              ) : (
                <div className="flex flex-col gap-2.5">
                  <Button variant="outline" className="w-full h-12 rounded-full" asChild>
                    <Link href="/login" onClick={() => setMobileOpen(false)}>
                      Log in
                    </Link>
                  </Button>
                  <Button className="w-full h-12 rounded-full" asChild>
                    <Link href="/signup" onClick={() => setMobileOpen(false)}>
                      Sign up
                    </Link>
                  </Button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
