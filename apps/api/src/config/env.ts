import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z
    .string()
    .default('4000')
    .transform((v) => parseInt(v, 10)),

  // Supabase — all optional at startup; the app starts but DB endpoints
  // return a 503 if these are not configured.
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_ANON_KEY: z.string().min(1).optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1).optional(),

  // CORS
  CORS_ORIGIN: z.string().default('http://localhost:3000'),

  // Rate limiting
  RATE_LIMIT_WINDOW_MS: z
    .string()
    .default('900000')
    .transform((v) => parseInt(v, 10)),
  RATE_LIMIT_MAX_REQUESTS: z
    .string()
    .default('100')
    .transform((v) => parseInt(v, 10)),

  // Email notifications (Resend)
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().default('PakPrice Alerts <alerts@pakprice.me>'),
  ALERT_FROM_EMAIL: z.string().optional(),
  SITE_URL: z.string().default('https://pakprice-lime.vercel.app'),
  CONTACT_INBOX_EMAIL: z.string().optional(),

  // Upstash Redis (HTTP/REST — optional; graceful in-memory fallback when unset)
  UPSTASH_REDIS_REST_URL: z.string().url().optional().or(z.literal('')),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),
  REDIS_CACHE_ENABLED: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid environment variables:');
  parsed.error.errors.forEach((err) => {
    console.error(`  ${err.path.join('.')}: ${err.message}`);
  });
  process.exit(1);
}

export const env = parsed.data;

/** Whether Supabase is fully configured for server-side operations */
export const isSupabaseConfigured =
  Boolean(env.SUPABASE_URL) &&
  Boolean(env.SUPABASE_ANON_KEY) &&
  Boolean(env.SUPABASE_SERVICE_ROLE_KEY) &&
  !env.SUPABASE_URL?.includes('your-project-ref') &&
  env.SUPABASE_ANON_KEY !== 'your-supabase-anon-key' &&
  env.SUPABASE_SERVICE_ROLE_KEY !== 'your-supabase-service-role-key';
