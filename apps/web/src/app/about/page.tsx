import type { Metadata } from 'next';
import { TrendingUp, Target, Users, Heart } from 'lucide-react';

export const metadata: Metadata = {
  title: 'About PakPrice — Pakistan\'s Price Comparison Platform',
  description:
    'Learn about PakPrice, our mission to help Pakistani consumers find the best prices across the country\'s 5 leading stores.',
  alternates: { canonical: '/about' },
  openGraph: { url: '/about' },
};

export default function AboutPage() {
  return (
    <div className="py-12 lg:py-16">
      <div className="container-section max-w-4xl">
        {/* Header */}
        <div className="text-center mb-16">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-[#F0FDF4] border border-[#16A34A]/20 mb-6">
            <TrendingUp className="w-7 h-7 text-[#16A34A]" aria-hidden="true" />
          </div>
          <h1 className="font-display text-4xl md:text-5xl font-extrabold tracking-tight text-[#111111] mb-4">
            About PakPrice
          </h1>
          <p className="text-lg sm:text-xl text-[#57534E] max-w-2xl mx-auto leading-relaxed">
            We&apos;re building Pakistan&apos;s cleanest price comparison engine so every consumer can verify live prices and buy with confidence.
          </p>
        </div>

        {/* Mission cards */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 mb-16">
          {[
            {
              icon: Target,
              title: 'Our Mission',
              description:
                'Empower every Pakistani consumer with real-time, verified price data to make smarter purchasing decisions.',
            },
            {
              icon: Users,
              title: 'Who We Serve',
              description:
                'Students, families, and professionals across Pakistan comparing electronics, appliances, and everyday essentials.',
            },
            {
              icon: Heart,
              title: 'Our Values',
              description:
                'Zero fabrication, spec-isolated fairness, and strict user privacy. Direct retailer links with zero markup.',
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <div
                key={item.title}
                className="p-6 rounded-2xl border border-[#E7E5E4] bg-white text-center"
              >
                <div className="w-12 h-12 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center mx-auto mb-4">
                  <Icon className="w-5 h-5 text-[#111111]" aria-hidden="true" />
                </div>
                <h2 className="font-display font-bold text-[#111111] mb-2">{item.title}</h2>
                <p className="text-sm text-[#57534E] leading-relaxed">{item.description}</p>
              </div>
            );
          })}
        </div>

        {/* Story */}
        <div className="prose prose-neutral max-w-none rounded-2xl border border-[#E7E5E4] bg-[#F5F5F4]/40 p-7 sm:p-9">
          <h2 className="font-display text-2xl font-extrabold text-[#111111] mb-4">Our Story</h2>
          <p className="text-[#57534E] leading-relaxed mb-4">
            PakPrice was born out of a frustration familiar to every Pakistani shopper: opening ten different tabs to check who actually has stock and the fairest PKR price, only to find mismatched variants or outdated listings.
          </p>
          <p className="text-[#57534E] leading-relaxed mb-4">
            We solved that problem by unifying canonical products across Pakistan&apos;s 5 core verified retailers — PriceOye, Telemart, Shophive, Naheed, and Al-Fatah — in one crisp, distraction-free interface.
          </p>
          <p className="text-[#57534E] leading-relaxed">
            Today, PakPrice indexes over 67,800 verified canonical products and live in-stock store offers across those 5 leading online retailers — complete with sub-second search, variant-isolated spec matching, price intelligence analytics, and instant price-drop alerts.
          </p>
        </div>
      </div>
    </div>
  );
}
