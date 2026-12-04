'use client';

import React, { useState } from 'react';
import { Send, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/utils/cn';
import apiClient from '@/lib/axios';

export type ContactTopic =
  | 'price_report'
  | 'product_request'
  | 'feedback'
  | 'partnership';

const TOPIC_OPTIONS: Array<{ value: ContactTopic; label: string }> = [
  { value: 'price_report', label: 'Report Incorrect Price / Outdated Stock' },
  { value: 'product_request', label: 'Request a Product or Store' },
  { value: 'feedback', label: 'General Feedback & Suggestions' },
  { value: 'partnership', label: 'Store Listing & Partnership Inquiry' },
];

export function ContactForm() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [topic, setTopic] = useState<ContactTopic>('price_report');
  const [productUrlOrStore, setProductUrlOrStore] = useState('');
  const [message, setMessage] = useState('');

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [ticketRef, setTicketRef] = useState<string | null>(null);

  const validate = () => {
    const errs: Record<string, string> = {};
    if (!name.trim() || name.trim().length < 2) {
      errs.name = 'Please enter your name (at least 2 characters).';
    }
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!email.trim() || !emailRegex.test(email.trim())) {
      errs.email = 'Please enter a valid email address.';
    }
    if (!message.trim() || message.trim().length < 10) {
      errs.message = 'Please provide details in your message (at least 10 characters).';
    }
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    if (!validate()) return;

    setSubmitting(true);
    try {
      const response = await apiClient.post<{
        success: boolean;
        data: { ticketRef: string; submittedAt: string };
      }>('/api/v1/contact', {
        name: name.trim(),
        email: email.trim(),
        topic,
        productUrl: productUrlOrStore.trim() || undefined,
        message: message.trim(),
      });

      setTicketRef(response.data?.data?.ticketRef || null);
      setSubmitted(true);
    } catch (err: any) {
      if (err?.statusCode === 429) {
        setSubmitError('Too many submissions from your connection. Please wait 15 minutes and try again.');
      } else {
        setSubmitError(err?.message || 'Unable to send your message right now. Please try again later.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = () => {
    setName('');
    setEmail('');
    setTopic('price_report');
    setProductUrlOrStore('');
    setMessage('');
    setErrors({});
    setSubmitError(null);
    setTicketRef(null);
    setSubmitted(false);
  };

  if (submitted) {
    return (
      <div className="p-8 rounded-2xl border border-[#16A34A]/30 bg-[#F0FDF4]/60 text-center flex flex-col items-center gap-4 animate-fade-in">
        <div className="w-14 h-14 rounded-full bg-[#F0FDF4] border border-[#16A34A]/20 text-[#16A34A] flex items-center justify-center">
          <CheckCircle2 className="w-8 h-8" />
        </div>
        <div>
          <h3 className="font-display text-xl font-bold text-[#111111]">Message Received!</h3>
          {ticketRef && (
            <div className="inline-flex items-center gap-1.5 mt-2 px-3 py-1 rounded-full bg-white border border-[#E7E5E4] text-xs font-mono font-semibold text-[#111111]">
              Ticket Reference: {ticketRef}
            </div>
          )}
          <p className="text-sm text-[#57534E] mt-2 max-w-md mx-auto">
            Thank you, <span className="font-semibold text-[#111111]">{name}</span>. Our team will review your inquiry ({TOPIC_OPTIONS.find(t => t.value === topic)?.label}) and get back to you at{' '}
            <span className="font-semibold text-[#111111]">{email}</span> within 24 hours.
          </p>
        </div>
        <Button
          variant="outline"
          onClick={handleReset}
          className="mt-2 text-xs font-semibold rounded-full"
        >
          Send Another Message
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="p-5 sm:p-8 rounded-2xl border border-[#E7E5E4] bg-white" noValidate>
      <div className="flex items-center gap-2 mb-6">
        <h2 className="font-display text-xl font-bold text-[#111111]">Send a Message</h2>
      </div>

      {submitError && (
        <div
          role="alert"
          className="mb-5 p-3.5 rounded-xl border border-rose-200 bg-rose-50 text-rose-700 text-xs font-medium flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{submitError}</span>
        </div>
      )}

      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="contact-name" className="block text-xs font-semibold text-[#111111] mb-1.5">
              Your Name <span className="text-rose-600">*</span>
            </label>
            <input
              id="contact-name"
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (errors.name) setErrors(prev => ({ ...prev, name: '' }));
              }}
              placeholder="e.g. Ali Ahmed"
              className={cn(
                'w-full px-3.5 py-2.5 rounded-xl border bg-white text-base sm:text-sm text-[#111111] placeholder:text-[#78716C] transition-colors focus:outline-none focus:ring-2 focus:ring-[#111111]/10',
                errors.name ? 'border-rose-500 focus:border-rose-500' : 'border-[#E7E5E4] focus:border-[#111111]'
              )}
            />
            {errors.name && (
              <p className="text-xs text-rose-600 mt-1 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" />
                {errors.name}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="contact-email" className="block text-xs font-semibold text-[#111111] mb-1.5">
              Email Address <span className="text-rose-600">*</span>
            </label>
            <input
              id="contact-email"
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (errors.email) setErrors(prev => ({ ...prev, email: '' }));
              }}
              placeholder="e.g. ali@example.pk"
              className={cn(
                'w-full px-3.5 py-2.5 rounded-xl border bg-white text-base sm:text-sm text-[#111111] placeholder:text-[#78716C] transition-colors focus:outline-none focus:ring-2 focus:ring-[#111111]/10',
                errors.email ? 'border-rose-500 focus:border-rose-500' : 'border-[#E7E5E4] focus:border-[#111111]'
              )}
            />
            {errors.email && (
              <p className="text-xs text-rose-600 mt-1 flex items-center gap-1">
                <AlertCircle className="w-3 h-3" />
                {errors.email}
              </p>
            )}
          </div>
        </div>

        <div>
          <label htmlFor="contact-topic" className="block text-xs font-semibold text-[#111111] mb-1.5">
            Inquiry Topic <span className="text-rose-600">*</span>
          </label>
          <select
            id="contact-topic"
            value={topic}
            onChange={(e) => setTopic(e.target.value as ContactTopic)}
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#E7E5E4] bg-white text-base sm:text-sm text-[#111111] transition-colors focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10"
          >
            {TOPIC_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="contact-product" className="block text-xs font-semibold text-[#111111] mb-1.5">
            Product URL or Store Name <span className="text-[#78716C] font-normal">(Optional)</span>
          </label>
          <input
            id="contact-product"
            type="text"
            value={productUrlOrStore}
            onChange={(e) => setProductUrlOrStore(e.target.value)}
            placeholder="e.g. https://priceoye.pk/... or Telemart"
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#E7E5E4] bg-white text-base sm:text-sm text-[#111111] placeholder:text-[#78716C] transition-colors focus:outline-none focus:border-[#111111] focus:ring-2 focus:ring-[#111111]/10"
          />
        </div>

        <div>
          <label htmlFor="contact-message" className="block text-xs font-semibold text-[#111111] mb-1.5">
            Message <span className="text-rose-600">*</span>
          </label>
          <textarea
            id="contact-message"
            rows={4}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              if (errors.message) setErrors(prev => ({ ...prev, message: '' }));
            }}
            placeholder="Describe the issue, requested product, or your message in detail..."
            className={cn(
              'w-full px-3.5 py-2.5 rounded-xl border bg-white text-base sm:text-sm text-[#111111] placeholder:text-[#78716C] transition-colors resize-y focus:outline-none focus:ring-2 focus:ring-[#111111]/10',
              errors.message ? 'border-rose-500 focus:border-rose-500' : 'border-[#E7E5E4] focus:border-[#111111]'
            )}
          />
          {errors.message && (
            <p className="text-xs text-rose-600 mt-1 flex items-center gap-1">
              <AlertCircle className="w-3 h-3" />
              {errors.message}
            </p>
          )}
        </div>

        <Button
          type="submit"
          disabled={submitting}
          className="w-full h-11 rounded-full text-sm font-semibold gap-2 mt-2"
        >
          {submitting ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              Submitting Message...
            </>
          ) : (
            <>
              <Send className="w-4 h-4" />
              Send Message
            </>
          )}
        </Button>
      </div>
    </form>
  );
}

