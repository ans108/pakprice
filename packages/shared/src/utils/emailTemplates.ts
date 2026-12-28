/**
 * Pure, XSS-safe HTML & plain-text email templates for PakPrice transactional emails.
 * Safe to import from server workspaces (apps/api, apps/scraper) and shared tests —
 * contains zero secrets, zero Node APIs, and zero environment variable reads.
 */

export function escapeEmailHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeEmailUrl(raw: string | undefined | null, fallback = 'https://pakprice-lime.vercel.app'): string {
  if (!raw) return fallback;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export interface PriceDropEmailInput {
  productName: string;
  variantLabel?: string | null;
  storeName?: string | null;
  currentPricePkr: number;
  targetPricePkr: number;
  productUrl: string;
  unsubscribeUrl?: string | null;
}

export function buildPriceDropEmail(input: PriceDropEmailInput): {
  subject: string;
  html: string;
  text: string;
} {
  const safeProduct = escapeEmailHtml(input.productName);
  const safeVariant = input.variantLabel && input.variantLabel !== 'Default'
    ? escapeEmailHtml(input.variantLabel)
    : '';
  const safeStore = input.storeName ? escapeEmailHtml(input.storeName) : '';
  const currentFormatted = `Rs. ${Math.round(input.currentPricePkr).toLocaleString('en-PK')}`;
  const targetFormatted = `Rs. ${Math.round(input.targetPricePkr).toLocaleString('en-PK')}`;
  const savings = Math.max(0, Math.round(input.targetPricePkr - input.currentPricePkr));
  const savingsFormatted = `Rs. ${savings.toLocaleString('en-PK')}`;
  const ctaUrl = escapeEmailHtml(safeEmailUrl(input.productUrl));
  const unsubUrl = input.unsubscribeUrl ? escapeEmailHtml(safeEmailUrl(input.unsubscribeUrl)) : '';

  const subject = `Price Drop: ${input.productName} is now ${currentFormatted}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeEmailHtml(subject)}</title>
</head>
<body style="margin:0;padding:24px 16px;background-color:#FAFAF9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111111;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background-color:#FFFFFF;border:1px solid #E7E5E4;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:24px 28px;border-bottom:1px solid #F1F5F9;">
        <span style="font-size:20px;font-weight:800;letter-spacing:-0.03em;color:#111111;">PakPrice</span>
        <span style="display:inline-block;margin-left:6px;font-size:12px;font-weight:700;color:#16A34A;background-color:#F0FDF4;border:1px solid #BBF7D0;border-radius:9999px;padding:2px 10px;">Price Drop Alert</span>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;">
        <h1 style="margin:0 0 8px 0;font-size:20px;font-weight:700;line-height:1.3;color:#111111;">${safeProduct}</h1>
        ${safeVariant ? `<p style="margin:0 0 18px 0;font-size:13px;color:#57534E;">Configuration: <strong style="color:#111111;">${safeVariant}</strong></p>` : '<div style="height:10px;"></div>'}
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#F0FDF4;border:1px solid #BBF7D0;border-radius:12px;margin-bottom:22px;">
          <tr>
            <td style="padding:20px;text-align:center;">
              <div style="font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#15803D;margin-bottom:6px;">New Lowest Verified Price</div>
              <div style="font-size:30px;font-weight:800;color:#16A34A;font-variant-numeric:tabular-nums;">${currentFormatted}</div>
              ${safeStore ? `<div style="font-size:13px;font-weight:600;color:#111111;margin-top:4px;">In stock at ${safeStore}</div>` : ''}
              <div style="font-size:12px;color:#57534E;margin-top:8px;">Your target: ${targetFormatted}${savings > 0 ? ` &middot; <strong style="color:#15803D;">${savingsFormatted} below target</strong>` : ''}</div>
            </td>
          </tr>
        </table>
        <a href="${ctaUrl}" style="display:block;width:100%;box-sizing:border-box;text-align:center;background-color:#111111;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:13px 20px;border-radius:9999px;">View Live Deal on PakPrice &rarr;</a>
        <p style="margin:18px 0 0 0;font-size:12px;line-height:1.5;color:#78716C;">This alert has been paused automatically after triggering once. Prices change quickly across Pakistani retailers — check the product page for live stock and final checkout price.</p>
      </td>
    </tr>
    <tr>
      <td style="padding:18px 28px;background-color:#FAFAF9;border-top:1px solid #F1F5F9;font-size:11px;line-height:1.6;color:#78716C;text-align:center;">
        Sent by PakPrice &middot; Compare live PKR prices across Pakistan&apos;s top 5 stores.
        ${unsubUrl ? `<br /><a href="${unsubUrl}" style="color:#57534E;text-decoration:underline;">Unsubscribe from this alert</a>` : ''}
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

  const textLines = [
    `PakPrice Price Drop Alert`,
    ``,
    `${input.productName}${input.variantLabel && input.variantLabel !== 'Default' ? ` (${input.variantLabel})` : ''}`,
    `New lowest verified price: ${currentFormatted}${input.storeName ? ` at ${input.storeName}` : ''}`,
    `Your target price: ${targetFormatted}`,
    ...(savings > 0 ? [`Savings vs target: ${savingsFormatted}`] : []),
    ``,
    `View live deal: ${safeEmailUrl(input.productUrl)}`,
    ...(input.unsubscribeUrl ? [``, `Unsubscribe: ${safeEmailUrl(input.unsubscribeUrl)}`] : []),
  ];

  return {
    subject,
    html,
    text: textLines.join('\n'),
  };
}

export interface PasswordResetEmailInput {
  resetUrl: string;
  expiryMinutes?: number;
}

export function buildPasswordResetEmail(input: PasswordResetEmailInput): {
  subject: string;
  html: string;
  text: string;
} {
  const expiry = input.expiryMinutes ?? 30;
  const resetHref = safeEmailUrl(input.resetUrl);
  const safeHref = escapeEmailHtml(resetHref);
  const subject = 'Reset your PakPrice password';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeEmailHtml(subject)}</title>
</head>
<body style="margin:0;padding:24px 16px;background-color:#FAFAF9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111111;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background-color:#FFFFFF;border:1px solid #E7E5E4;border-radius:16px;overflow:hidden;">
    <tr>
      <td style="padding:24px 28px;border-bottom:1px solid #F1F5F9;">
        <span style="font-size:20px;font-weight:800;letter-spacing:-0.03em;color:#111111;">PakPrice</span>
      </td>
    </tr>
    <tr>
      <td style="padding:28px;">
        <h1 style="margin:0 0 10px 0;font-size:20px;font-weight:700;color:#111111;">Reset your password</h1>
        <p style="margin:0 0 22px 0;font-size:14px;line-height:1.6;color:#57534E;">Click the button below to choose a new password for your PakPrice account. This link expires in ${expiry} minutes.</p>
        <a href="${safeHref}" style="display:block;width:100%;box-sizing:border-box;text-align:center;background-color:#111111;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;padding:13px 20px;border-radius:9999px;">Reset Password</a>
        <p style="margin:20px 0 0 0;font-size:12px;line-height:1.5;color:#78716C;">If you didn&apos;t request a password reset, you can safely ignore this email.</p>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

  const text = [
    'Reset your PakPrice password',
    '',
    `Open this link within ${expiry} minutes to reset your password:`,
    resetHref,
    '',
    "If you didn't request this, you can safely ignore this email.",
  ].join('\n');

  return { subject, html, text };
}
