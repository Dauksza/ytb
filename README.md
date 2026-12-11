# MyTube

A YouTube-style website where you paste YouTube links (or upload a JSON file of links) and watch them through the official YouTube embed player. **No video is ever uploaded or hosted** — playback streams straight from YouTube via `youtube-nocookie.com` iframes.

Includes **user accounts, profiles, and a community forum**.

## Files

| File | Purpose |
|---|---|
| `index.html`, `app.js`, `styles.css` | The whole front-end (no build step, no dependencies) |
| `functions/api/[[route]].js` | Cloudflare Pages Function — accounts, sessions, videos, forum API |
| `schema.sql` | D1 (SQLite) schema: users, sessions, videos, threads, posts |
| `wrangler.toml` | Cloudflare Pages config with the D1 binding |
| `sample-playlist.json` | Example JSON playlist you can upload in the "Add videos" dialog |

## Deploy to Cloudflare Pages (from your repo)

1. **Push this folder to a Git repo** (GitHub/GitLab — Cloudflare Pages connects to either).
2. In the Cloudflare dashboard: **Workers & Pages → Create → Pages → Connect to Git**, pick the repo.
   - Build command: *(none)*
   - Build output directory: `/` (root)
   Cloudflare auto-detects `functions/` and deploys the API alongside the static site.
3. **Create the database:**
   ```bash
   npx wrangler login
   npx wrangler d1 create mytube-db
   npx wrangler d1 execute mytube-db --remote --file=schema.sql
   ```
4. **Bind the database:** in your Pages project → *Settings → Bindings (or Functions → D1 database bindings)*, add a D1 binding named **`DB`** pointing at `mytube-db`. (Or paste the real `database_id` into `wrangler.toml`.)
5. Redeploy. Visit `https://<your-site>.pages.dev/api/health` — it should return `{"ok":true}`.

### Local development

```bash
npx wrangler pages dev .        # full stack: static + Functions + local D1
```

Without wrangler (e.g. `python3 -m http.server`), the site still works in **demo mode**: accounts, forum and video library live in that browser's localStorage only. The front-end auto-detects which mode it's in by probing `/api/health`.

## Features

- **YouTube look & feel** — dark theme, logo, search bar, sidebar, category chips, grid with thumbnails from `i.ytimg.com`.
- **Add videos** by pasting links (`watch?v=`, `youtu.be/`, `shorts/`, `embed/`, `live/`, or a bare 11-char ID) or uploading a JSON file:
  ```json
  ["https://www.youtube.com/watch?v=dQw4w9WgXcQ"]
  ```
  ```json
  [{ "url": "https://youtu.be/9bZkp7q19f0", "title": "GANGNAM STYLE", "channel": "officialpsy", "category": "music" }]
  ```
  ```json
  { "videos": [ ...any of the above... ] }
  ```
- **Pre-roll ads** before every video: 2 back-to-back sponsor ads with "Ad 1 of 2 · 0:07" counter, progress bar, yellow Ad badge, "Skip Ad ▸" after 5s, then the video autoplays.
- **In-feed ads** every 4 video cards (and every 5 forum threads), **sidebar ads** on home/watch/thread pages, plus a banner ad on the watch page. All clearly labeled *Sponsored*.
- **Accounts & profiles** — sign up / sign in (username + password, hashed with salt; sessions are HttpOnly cookies). Profiles show bio, join date, threads started, and videos added.
- **Forum** — threads and replies, OP badges, "Up next" style sorting by activity, user links everywhere.
- **Search & category filters** for the video library.

## API (Cloudflare Pages Function)

| Method | Route | Description |
|---|---|---|
| GET | `/api/health` | `{ok:true}` |
| POST | `/api/signup` | `{username, password, bio}` |
| POST | `/api/login` | `{username, password}` |
| POST | `/api/logout` | clears session |
| GET | `/api/me` | current user or `null` |
| GET/POST | `/api/videos` | list / add videos |
| GET/POST | `/api/threads` | list / create threads |
| GET | `/api/threads/:id` | thread + posts |
| POST | `/api/threads/:id/replies` | reply |
| GET | `/api/users/:username` | profile, threads, videos |

## Notes

- Some videos disallow embedding — those show YouTube's own "Video unavailable" message inside the player.
- Ads are demo sponsors defined in `SPONSOR_ADS` in `app.js`; swap in real ad-network tags there if you ever want real monetization.
- Password hashing here is salted SHA-256 (no external dependencies). For a larger production site consider a stronger KDF (e.g. PBKDF2) or Cloudflare Access.
