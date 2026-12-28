import { Request, Response } from 'express';
import { z } from 'zod';
import { supabase, isSupabaseConfigured } from '../database/supabase';
import { env } from '../config/env';
import logger from '../utils/logger';

const contactSubmissionSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Please enter your name (at least 2 characters).')
    .max(120, 'Name must be 120 characters or fewer.'),
  email: z
    .string()
    .trim()
    .email('Please enter a valid email address.')
    .max(254, 'Email must be 254 characters or fewer.'),
  topic: z.enum(['price_report', 'product_request', 'feedback', 'partnership'], {
    errorMap: () => ({ message: 'Please select a valid inquiry topic.' }),
  }),
  productUrl: z
    .string()
    .trim()
    .max(500, 'Product URL or store name must be 500 characters or fewer.')
    .refine(
      (val) => !/^(?:javascript|data|vbscript):/i.test(val),
      'Invalid URL protocol.'
    )
    .nullish()
    .transform((val) => (val && val.trim().length > 0 ? val.trim() : null)),
  message: z
    .string()
    .trim()
    .min(10, 'Please provide details in your message (at least 10 characters).')
    .max(5000, 'Message must be 5000 characters or fewer.'),
});

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const contactController = {
  /**
   * POST /api/v1/contact
   * Validates user contact inquiry, persists to `contact_messages`, and
   * optionally forwards email via Resend API when configured.
   */
  async submit(req: Request, res: Response): Promise<void> {
    const parsed = contactSubmissionSchema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      const msg = firstIssue?.message || 'Invalid contact form submission.';
      res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: msg,
          details: parsed.error.flatten().fieldErrors,
        },
        message: msg,
        statusCode: 400,
        requestId: req.id || 'unknown',
      });
      return;
    }

    const { name, email, topic, productUrl, message } = parsed.data;
    const ticketRef = `PKP-${Math.floor(100000 + Math.random() * 900000)}`;
    const submittedAt = new Date().toISOString();

    // Persist via service-role Supabase client (never crash if migration hasn't run yet)
    if (isSupabaseConfigured && supabase) {
      try {
        const { error: insertErr } = await supabase.from('contact_messages').insert({
          ticket_ref: ticketRef,
          name,
          email,
          topic,
          product_url: productUrl,
          message,
        });

        if (insertErr) {
          logger.warn(
            {
              requestId: req.id,
              ticketRef,
              topic,
              code: insertErr.code,
              err: insertErr.message,
            },
            'Failed to insert contact message into database (verify migration 010_contact_messages.sql is applied)'
          );
        } else {
          logger.info({ requestId: req.id, ticketRef, topic }, 'Contact message persisted');
        }
      } catch (dbErr: any) {
        logger.warn(
          { requestId: req.id, ticketRef, err: dbErr?.message },
          'Unexpected error persisting contact message'
        );
      }
    } else {
      logger.warn(
        { requestId: req.id, ticketRef, topic },
        'Supabase not configured; contact message acknowledged without DB persistence'
      );
    }

    // Optional Resend notification email
    if (env.RESEND_API_KEY && env.CONTACT_INBOX_EMAIL) {
      try {
        const html = `
          <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; padding: 20px; border: 1px solid #e5e7eb; border-radius: 12px;">
            <h2 style="margin: 0 0 12px; color: #059669;">New PakPrice Contact Inquiry (${escapeHtml(ticketRef)})</h2>
            <p><strong>Name:</strong> ${escapeHtml(name)}</p>
            <p><strong>Email:</strong> ${escapeHtml(email)}</p>
            <p><strong>Topic:</strong> ${escapeHtml(topic)}</p>
            ${productUrl ? `<p><strong>Product / Store:</strong> ${escapeHtml(productUrl)}</p>` : ''}
            <hr style="border: 0; border-top: 1px solid #e5e7eb; margin: 16px 0;" />
            <p style="white-space: pre-wrap; margin: 0;">${escapeHtml(message)}</p>
            <p style="color: #6b7280; font-size: 12px; margin-top: 20px;">Submitted at ${escapeHtml(submittedAt)}</p>
          </div>
        `.trim();

        const emailResp = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.RESEND_API_KEY}`,
            'Content-Type': 'application/json',
          },
          signal: AbortSignal.timeout(5000),
          body: JSON.stringify({
            from: env.EMAIL_FROM,
            to: [env.CONTACT_INBOX_EMAIL],
            reply_to: email,
            subject: `[PakPrice ${ticketRef}] New ${topic} inquiry from ${name}`,
            html,
          }),
        });

        if (!emailResp.ok) {
          const errText = await emailResp.text();
          logger.warn(
            { requestId: req.id, ticketRef, status: emailResp.status, errText },
            'Resend contact notification returned non-OK status'
          );
        } else {
          logger.info({ requestId: req.id, ticketRef }, 'Dispatched contact inquiry email via Resend');
        }
      } catch (mailErr: any) {
        logger.warn(
          { requestId: req.id, ticketRef, err: mailErr?.message },
          'Failed to dispatch Resend contact inquiry email'
        );
      }
    }

    res.status(201).json({
      success: true,
      data: {
        ticketRef,
        submittedAt,
      },
    });
  },
};
