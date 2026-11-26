# PakPrice — Deployment Environment Checklist

> Use this checklist when deploying PakPrice to production for the first time or adding a new service.

---

## 1. Railway / Render — `pakprice-api` (Backend API)

| Env Var | Required | Example / Notes |
|---|---|---|
| `NODE_ENV` | ✅ | `production` |
| `PORT` | ✅ | `4000` |
| `SUPABASE_URL` | ✅ | `https://<project-ref>.supabase.co` |
| `SUPABASE_ANON_KEY` | ✅ | From Supabase Dashboard → Settings → API |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅ | From Supabase Dashboard → Settings → API (keep secret!) |
| `CORS_ORIGIN` | ✅ | Your deployed frontend URL, e.g. `https://pakprice.pk` or `https://pakprice.vercel.app` |
| `RATE_LIMIT_WINDOW_MS` | Optional | `900000` (15 minutes, default) |
| `RATE_LIMIT_MAX_REQUESTS` | Optional | `100` (per window, default) |
| `RESEND_API_KEY` | Optional | From [resend.com](https://resend.com) — required for price-drop email alerts |
| `EMAIL_FROM` | Optional | `PakPrice Alerts <alerts@pakprice.pk>` |

**Health Check:** `GET /health/ready` (returns `200` when Supabase is reachable)

---

## 2. Vercel — `apps/web` (Next.js Frontend)

**Root Directory:** `.` (repo root — `vercel.json` runs `npm run build:web`)

| Env Var | Required | Example / Notes |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | ✅ | Your deployed API URL, e.g. `https://pakprice-api.up.railway.app` |
| `NEXT_PUBLIC_SUPABASE_URL` | ✅ | Same `https://<project-ref>.supabase.co` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | ✅ | Same anon key (safe for client-side) |
| `NEXT_PUBLIC_SITE_URL` | ✅ | Your live site URL, e.g. `https://pakprice.pk` (used for SEO, sitemap, OG tags) |

---

## 3. Supabase Dashboard — Auth URL Configuration

After deploying the frontend, update these in **Supabase Dashboard → Authentication → URL Configuration**:

1. **Site URL:** Set to your live Vercel URL (e.g. `https://pakprice.pk`)
2. **Redirect URLs:** Add `https://<your-domain>/**` so signup verification and password-reset emails redirect back to your live site (not `localhost:3000`)

---

## 4. Railway / Render — `pakprice-scraper` (Optional Singleton Worker)

> ⚠️ **Deploy strictly 1 replica.** Multiple replicas will cause duplicate scrape jobs.

| Env Var | Required | Example / Notes |
|---|---|---|
| `NODE_ENV` | ✅ | `production` |
| `SUPABASE_URL` | ✅ | Same as API |
| `SUPABASE_SERVICE_ROLE_KEY` | ✅ | Same as API |
| `SCHEDULER_ACTIVATION_MODE` | ✅ | Start with `observe` — switch to `active` only after verifying logs show correct job scheduling |
| `ENABLE_SCHEDULER` | ✅ | `true` |
| `SCHEDULER_TIMEZONE` | Optional | `Asia/Karachi` (default) |

**Safe Rollout Procedure:**

1. Deploy with `SCHEDULER_ACTIVATION_MODE=observe` → verify logs show "would run" messages for each scheduled job
2. Switch to `SCHEDULER_ACTIVATION_MODE=active` in the cloud dashboard → verify real scrape jobs execute and prices are ingested
3. Monitor for 24h before leaving unattended

---

## Pre-Deploy Sanity Checks

- [ ] `npm run typecheck` passes with 0 errors
- [ ] `npm run build` completes (build:shared → build:api → build:web)
- [ ] No `.env` or secret files committed (`git status` clean)
- [ ] Supabase RLS policies reviewed for production
- [ ] CORS_ORIGIN matches the exact deployed frontend URL (no trailing slash)
