-- ytboob.net D1 schema
-- Run: npx wrangler d1 execute ytboob-db --remote --file=./schema.sql
-- Idempotent initialization only. Never drops or replaces existing data.


CREATE TABLE IF NOT EXISTS videos (
  video_id TEXT PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  youtube_url TEXT NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,          -- 'non-explicit-films' | 'documentaries' | 'artwork' | 'fashion' | 'instructional-videos'
  sub_collection TEXT,
  author_name TEXT NOT NULL,
  author_handle TEXT NOT NULL,
  author_url TEXT,
  thumbnail_url TEXT NOT NULL,
  curator_summary TEXT NOT NULL,
  embeddable INTEGER DEFAULT 1,    -- 1 = inline player, 0 = external link card
  status TEXT DEFAULT 'active',    -- 'active' | 'dead' | 'held'
  views_internal INTEGER DEFAULT 0,
  created_at INTEGER NOT NULL,
  verified_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sponsors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slot_key TEXT NOT NULL,          -- 'global_top' | 'artwork' | 'fashion' | 'non-explicit-films' | 'documentaries' | 'instructional-videos'
  brand_name TEXT NOT NULL,
  headline TEXT NOT NULL,
  cta_text TEXT NOT NULL,
  target_url TEXT NOT NULL,
  badge_text TEXT DEFAULT 'Featured Partner',
  active INTEGER DEFAULT 1
);

-- Pro membership registry (populated by the Stripe webhook; the signed
-- pro_session cookie is checked against the live status here on every request).
CREATE TABLE IF NOT EXISTS pro_members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  stripe_customer TEXT,
  stripe_subscription TEXT,
  status TEXT NOT NULL DEFAULT 'active',  -- 'active' | 'past_due' | 'cancelled'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_videos_cat_created ON videos(status, category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_videos_sub_created ON videos(status, sub_collection, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_videos_creator ON videos(status, author_handle, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_videos_verified ON videos(status, verified_at ASC);
CREATE INDEX IF NOT EXISTS idx_pro_members_customer ON pro_members(stripe_customer);
CREATE INDEX IF NOT EXISTS idx_pro_members_subscription ON pro_members(stripe_subscription);
