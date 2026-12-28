import React from 'react';
import Link from 'next/link';
import { TrendingDown, Github, Mail } from 'lucide-react';
import ClearHomeSearchLink from '@/components/layout/ClearHomeSearchLink';

const storeLinks = [
  { label: 'PriceOye', href: '/search?store=priceoye' },
  { label: 'Telemart', href: '/search?store=telemart' },
  { label: 'Shophive', href: '/search?store=shophive' },
  { label: 'Naheed', href: '/search?store=naheed' },
  { label: 'Al-Fatah', href: '/search?store=al-fatah' },
];

const footerLinks = {
  Platform: [
    { label: 'Browse Products', href: '/search' },
    { label: 'All Verified Stores', href: '/stores' },
    { label: 'Coupons & Vouchers', href: '/coupons' },
    { label: 'Bank & Card Offers', href: '/bank-offers' },
    { label: 'Compare Side-by-Side', href: '/compare' },
  ],
  Company: [
    { label: 'About PakPrice', href: '/about' },
    { label: 'Contact Us', href: '/contact' },
    { label: 'Privacy Policy', href: '/privacy' },
    { label: 'Terms of Service', href: '/terms' },
  ],
};

export default function Footer() {
  const currentYear = new Date().getFullYear();

  return (
    <footer className="bg-white border-t border-[#E7E5E4]" role="contentinfo">
      <div className="container-section py-10 sm:py-14 lg:py-16">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-8 sm:gap-10 lg:gap-12">
          {/* Brand column */}
          <div className="col-span-2 md:col-span-1">
            <ClearHomeSearchLink href="/" className="flex items-center gap-2 mb-4 group w-fit">
              <span className="font-display text-xl font-extrabold tracking-tight text-[#111111]">
                PakPrice
              </span>
              <span className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-[#F0FDF4] text-[#16A34A] border border-[#16A34A]/15">
                <TrendingDown className="w-3 h-3" aria-hidden="true" />
              </span>
            </ClearHomeSearchLink>
            <p className="text-sm text-[#57534E] leading-relaxed max-w-xs">
              Pakistan&apos;s unbiased price comparison engine across 5 trusted national retailers — built for speed and transparency.
            </p>
            <div className="flex items-center gap-2.5 mt-5" aria-label="Social and contact links">
              <a
                href="https://github.com/ans108/pakprice"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="PakPrice on GitHub"
                className="w-9 h-9 rounded-full bg-[#F5F5F4] text-[#57534E] hover:bg-[#111111] hover:text-white flex items-center justify-center transition-colors"
              >
                <Github className="w-4 h-4" aria-hidden="true" />
              </a>
              <Link
                href="/contact"
                aria-label="Contact PakPrice"
                className="w-9 h-9 rounded-full bg-[#F5F5F4] text-[#57534E] hover:bg-[#111111] hover:text-white flex items-center justify-center transition-colors"
              >
                <Mail className="w-4 h-4" aria-hidden="true" />
              </Link>
            </div>
          </div>

          {/* 5 Core Stores column */}
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#111111] mb-4">
              Core Stores
            </h3>
            <ul className="space-y-2.5" role="list">
              {storeLinks.map((store) => (
                <li key={store.href}>
                  <Link
                    href={store.href}
                    className="text-sm text-[#57534E] hover:text-[#111111] transition-colors"
                  >
                    {store.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          {/* Link columns */}
          {Object.entries(footerLinks).map(([category, links]) => (
            <div key={category}>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[#111111] mb-4">
                {category}
              </h3>
              <ul className="space-y-2.5" role="list">
                {links.map((link) => (
                  <li key={link.href}>
                    <Link
                      href={link.href}
                      className="text-sm text-[#57534E] hover:text-[#111111] transition-colors"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {/* Bottom bar */}
        <div className="mt-12 pt-8 border-t border-[#E7E5E4] flex flex-col sm:flex-row items-center justify-between gap-4">
          <p className="text-xs text-[#78716C]">
            &copy; {currentYear} PakPrice. All rights reserved.
          </p>
          <p className="text-xs text-[#78716C]">
            Live verified PKR offers across PriceOye, Telemart, Shophive, Naheed &amp; Al-Fatah.
          </p>
        </div>
      </div>
    </footer>
  );
}
