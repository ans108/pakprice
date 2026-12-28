import type { Metadata } from 'next';
import { Outfit, DM_Sans } from 'next/font/google';
import { Analytics } from '@vercel/analytics/next';
import { AppProviders } from '@/components/providers/AppProviders';
import Navbar from '@/components/layout/Navbar';
import Footer from '@/components/layout/Footer';
import './globals.css';

const outfit = Outfit({
  subsets: ['latin'],
  weight: ['500', '600', '700', '800'],
  variable: '--font-outfit',
  display: 'swap',
});

const dmSans = DM_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-dm-sans',
  display: 'swap',
});

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://pakprice.pk';

export const metadata: Metadata = {
  metadataBase: new URL(siteUrl),
  title: {
    default: 'PakPrice — Compare Prices Across Pakistan\'s Top Stores',
    template: '%s | PakPrice',
  },
  description:
    'PakPrice is Pakistan\'s smart price comparison platform. Compare prices across PriceOye, Telemart, Shophive, Naheed, and Al-Fatah. Find the best deals on electronics, gadgets, and appliances across 5 core Pakistani stores.',
  keywords: [
    'price comparison Pakistan',
    'Pakistan shopping',
    'best prices Pakistan',
    'PriceOye prices',
    'Telemart prices',
    'online shopping Pakistan',
    'cheap prices Pakistan',
  ],
  openGraph: {
    type: 'website',
    locale: 'en_PK',
    url: siteUrl,
    siteName: 'PakPrice',
    title: 'PakPrice — Compare Prices Across Pakistan\'s Top Stores',
    description:
      'Find the best deals on electronics, gadgets, and appliances across 5 core Pakistani stores in one place.',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'PakPrice — Compare Prices Across Pakistan\'s Top Stores',
    description:
      'Compare prices across PriceOye, Telemart, Shophive, Naheed, and Al-Fatah — Pakistan\'s 5 most reliable stores.',
  },
  robots: {
    index: true,
    follow: true,
  },
  alternates: {
    canonical: siteUrl,
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${outfit.variable} ${dmSans.variable}`}>
      <body className="bg-white text-[#111111] font-sans antialiased overflow-x-clip">
        <AppProviders>
          <div className="flex flex-col min-h-screen bg-white overflow-x-clip">
            <Navbar />
            <main className="flex-1 pt-14 sm:pt-16 overflow-x-clip">{children}</main>
            <Footer />
          </div>
        </AppProviders>
        <Analytics />
      </body>
    </html>
  );
}
