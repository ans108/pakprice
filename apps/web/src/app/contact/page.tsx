import type { Metadata } from 'next';
import { Mail, MessageSquare } from 'lucide-react';
import { ContactForm } from './ContactForm';

export const metadata: Metadata = {
  title: 'Contact PakPrice',
  description: 'Get in touch with the PakPrice team. We\'d love to hear from you.',
  alternates: { canonical: '/contact' },
  openGraph: { url: '/contact' },
};

export default function ContactPage() {
  return (
    <div className="py-12 lg:py-16">
      <div className="container-section max-w-2xl">
        <div className="text-center mb-12">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-[#F5F5F4] border border-[#E7E5E4] mb-6">
            <MessageSquare className="w-7 h-7 text-[#111111]" aria-hidden="true" />
          </div>
          <h1 className="font-display text-4xl md:text-5xl font-extrabold text-[#111111] tracking-tight mb-4">Contact Us</h1>
          <p className="text-lg text-[#57534E] leading-relaxed">
            Have a question, feedback, or a store price discrepancy to report? We&apos;d love to hear from you.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 mb-10">
          <a
            href="mailto:hello@pakprice.pk"
            className="flex items-center gap-4 p-6 rounded-2xl border border-[#E7E5E4] bg-white hover:border-[#111111]/40 hover:shadow-[0_10px_28px_-12px_rgba(17,17,17,0.1)] transition-all group"
            aria-label="Email PakPrice"
          >
            <div className="w-12 h-12 rounded-xl bg-[#F5F5F4] border border-[#E7E5E4] flex items-center justify-center flex-shrink-0 group-hover:bg-[#111111] group-hover:text-white transition-colors">
              <Mail className="w-5 h-5" aria-hidden="true" />
            </div>
            <div>
              <p className="font-display font-bold text-[#111111]">Email Us</p>
              <p className="text-sm text-[#57534E]">hello@pakprice.pk</p>
            </div>
          </a>
        </div>

        {/* Interactive Contact & Price-Report Form */}
        <ContactForm />
      </div>
    </div>
  );
}
