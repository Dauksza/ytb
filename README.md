# ytboob.net

A curated, SEO-optimized video catalog engine for Cloudflare Workers + D1. Videos are never hosted — every entry links to / embeds YouTube, with automated dead-link verification.

## Architecture

| File | Purpose |
|---|---|
| `src/index.js` | Edge Worker: SSR HTML for `/`, `/directory`, category hubs, `/watch/<slug>`, `/creator/<handle>`, `/pro`, `/sitemap.xml`, `/robots.txt`, Stripe webhook, and the 6-hour dead-link verifier cron |
| `schema.sql` | D1 schema: `videos`, `sponsors`, `pro_members` |
| `enrich_and_seed.py` | Local pipeline: reads `unified_catalog.json`, generates 2-sentence SEO summaries via local Ollama (`qwen2.5:7b`), builds `seed.sql` |
| `wrangler.toml` | Worker config: D1 binding, cron trigger, required secrets |

(The earlier MyTube SPA files — `index.html`, `app.js`, `styles.css`, `functions/` — are still in the repo but are not part of the Worker deployment and can be deleted.)

## Deployment sequence

```bash
# 1. Create the D1 database, then paste its id into wrangler.toml
npx wrangler d1 create ytboob-db

# 2. Apply the schema (drops + recreates videos/sponsors, creates pro_members)
npx wrangler d1 execute ytboob-db --remote --file=./schema.sql

# 3. Enrich + seed (on your local machine with Ollama running qwen2.5:7b)
python enrich_and_seed.py
npx wrangler d1 execute ytboob-db --remote --file=./seed.sql

# 4. Set secrets
npx wrangler secret put STRIPE_PRO_LINK         # Stripe Payment Link for Pro checkout
npx wrangler secret put STRIPE_WEBHOOK_SECRET   # whsec_... (see webhook setup below)
npx wrangler secret put PRO_SESSION_SECRET      # any long random string
npx wrangler secret put STRIPE_SECRET_KEY       # optional, enables instant activation

# 5. Deploy
npx wrangler deploy
```

## Pro membership (ad-free)

- **Checkout:** `/pro` links to your Stripe Payment Link (`STRIPE_PRO_LINK`).
- **Webhook:** add a Stripe webhook endpoint pointing at `https://ytboob.net/webhook/stripe` subscribed to `checkout.session.completed`, `customer.subscription.deleted`, and `invoice.payment_failed`. Copy the signing secret into `STRIPE_WEBHOOK_SECRET`. Signatures are verified (HMAC-SHA256, 5-minute replay window) before any DB write.
- **Activation, two ways:**
  1. If `STRIPE_SECRET_KEY` is set and Stripe redirects back to `/pro/success?session_id=...`, the session is verified with the Stripe API and the Pro cookie is issued instantly.
  2. Otherwise, the subscriber enters their email at `/pro/activate` — if an active `pro_members` row exists (created by the webhook), the cookie is issued.
- **Cookie:** `pro_session` is HttpOnly, Secure, SameSite=Lax, signed with HMAC-SHA256 (`PRO_SESSION_SECRET`), 30-day expiry, and re-checked against the live `pro_members.status` on every request — cancellations take effect immediately.
- **Effect:** `renderAdSlot()` and `renderSponsorBanner()` return empty for Pro sessions, so no ad containers are rendered at all (zero CLS either way; the nav shows `Pro ✓`).

## SEO features

- Self-referencing canonicals, per-page titles/descriptions
- `WebSite` + SearchAction, `BreadcrumbList`, `CollectionPage`, `VideoObject` JSON-LD
- Dynamic `/sitemap.xml` (hubs, watch pages, creator pages) and `/robots.txt`
- Reserved-height ad slots (CLS = 0), lazy-loaded thumbnails, dimension attributes on images
- Directory/category pagination is `noindex, follow`

## Operations

- **Dead-link verifier:** cron `0 */6 * * *` checks the 50 least-recently-verified videos via YouTube oEmbed; 200 → refresh `verified_at`, 401/403 → `embeddable = 0` (external link card), 404/400 → `status = 'dead'` (removed from all listings).
- **Canonical origin** is hard-coded to `https://ytboob.net` in `src/index.js` (`SITE_ORIGIN`) — workers.dev previews will show production canonicals, which is intentional for a single-production-domain setup.
