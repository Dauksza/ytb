// Cloudflare Pages Functions API — MyTube backend.
// Storage: D1 (SQLite). Bind as `DB` (see wrangler.toml / Cloudflare dashboard).
// Sessions: random token stored in D1, sent as an HttpOnly cookie.

const SESSION_COOKIE = "mt_session";
const SESSION_DAYS = 30;

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

const err = (message, status = 400) => json({ error: message }, status);

/* ------------------------------------------------------------ passwords */

async function hashPassword(password, salt) {
  const data = new TextEncoder().encode(`${salt}:${password}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const token = () => crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");

/* -------------------------------------------------------------- session */

function getSessionToken(request) {
  const cookie = request.headers.get("Cookie") || "";
  const m = cookie.match(new RegExp(`${SESSION_COOKIE}=([^;]+)`));
  return m ? m[1] : null;
}

async function currentUser(request, env) {
  const t = getSessionToken(request);
  if (!t) return null;
  const { results } = await env.DB.prepare(
    `SELECT u.username, u.bio, u.created_at AS joined FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = ? AND s.expires_at > datetime('now')`
  ).bind(t).all();
  return results[0] || null;
}

function sessionCookie(tok, maxAgeDays = SESSION_DAYS) {
  return `${SESSION_COOKIE}=${tok}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeDays * 86400}`;
}

const clearCookie = `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

/* --------------------------------------------------------------- router */

export async function onRequest({ request, env }) {
  if (!env.DB) return err("D1 binding 'DB' is missing. See README for setup.", 500);

  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/?/, "");
  const method = request.method.toUpperCase();

  const body = method === "POST" || method === "PUT"
    ? await request.json().catch(() => ({}))
    : {};

  try {
    /* ---------------- health ---------------- */
    if (path === "health" && method === "GET") return json({ ok: true });

    /* ---------------- auth ---------------- */
    if (path === "signup" && method === "POST") {
      const username = String(body.username || "").trim();
      const password = String(body.password || "");
      if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) return err("Username must be 3–24 letters, numbers or underscores.");
      if (password.length < 6) return err("Password must be at least 6 characters.");

      const exists = await env.DB.prepare("SELECT id FROM users WHERE lower(username) = lower(?)").bind(username).first();
      if (exists) return err("That username is taken.", 409);

      const salt = token().slice(0, 16);
      const passHash = await hashPassword(password, salt);
      const bio = String(body.bio || "").slice(0, 140);
      const { meta } = await env.DB
        .prepare("INSERT INTO users (username, pass_hash, salt, bio) VALUES (?, ?, ?, ?)")
        .bind(username, passHash, salt, bio).run();

      const t = token();
      await env.DB.prepare(
        "INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))"
      ).bind(t, meta.last_row_id).run();

      const user = await env.DB.prepare("SELECT username, bio, created_at AS joined FROM users WHERE id = ?")
        .bind(meta.last_row_id).first();
      return json({ user }, 200, { "Set-Cookie": sessionCookie(t) });
    }

    if (path === "login" && method === "POST") {
      const username = String(body.username || "").trim();
      const row = await env.DB.prepare("SELECT * FROM users WHERE lower(username) = lower(?)").bind(username).first();
      if (!row) return err("Wrong username or password.", 401);
      const hash = await hashPassword(String(body.password || ""), row.salt);
      if (hash !== row.pass_hash) return err("Wrong username or password.", 401);

      const t = token();
      await env.DB.prepare(
        "INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))"
      ).bind(t, row.id).run();
      return json(
        { user: { username: row.username, bio: row.bio, joined: row.created_at } },
        200,
        { "Set-Cookie": sessionCookie(t) }
      );
    }

    if (path === "logout" && method === "POST") {
      const t = getSessionToken(request);
      if (t) await env.DB.prepare("DELETE FROM sessions WHERE token = ?").bind(t).run();
      return json({ ok: true }, 200, { "Set-Cookie": clearCookie });
    }

    if (path === "me" && method === "GET") {
      return json({ user: await currentUser(request, env) });
    }

    /* ---------------- videos ---------------- */
    if (path === "videos" && method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id, vid, url, title, channel, category, description, added_by, created_at FROM videos ORDER BY created_at DESC"
      ).all();
      return json({ videos: results });
    }

    if (path === "videos" && method === "POST") {
      const user = await currentUser(request, env);
      const items = Array.isArray(body.videos) ? body.videos.slice(0, 500) : [];
      let added = 0;
      for (const e of items) {
        const vid = String(e.vid || "").trim();
        if (!/^[a-zA-Z0-9_-]{11}$/.test(vid)) continue;
        await env.DB.prepare(
          `INSERT INTO videos (vid, url, title, channel, category, description, added_by)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          vid,
          String(e.url || `https://www.youtube.com/watch?v=${vid}`).slice(0, 500),
          String(e.title || "YouTube video").slice(0, 200),
          String(e.channel || "Unknown channel").slice(0, 100),
          String(e.category || "all").slice(0, 30).toLowerCase(),
          String(e.description || "").slice(0, 2000),
          user ? user.username : null
        ).run();
        added += 1;
      }
      const { results } = await env.DB.prepare(
        "SELECT id, vid, url, title, channel, category, description, added_by, created_at FROM videos ORDER BY created_at DESC"
      ).all();
      return json({ added, videos: results }, added ? 200 : 400);
    }

    /* ---------------- threads ---------------- */
    if (path === "threads" && method === "GET") {
      const { results } = await env.DB.prepare(
        `SELECT t.id, t.title, t.author, t.created_at, t.last_activity,
                (SELECT COUNT(*) FROM posts p WHERE p.thread_id = t.id) - 1 AS reply_count
         FROM threads t ORDER BY t.last_activity DESC`
      ).all();
      return json({ threads: results });
    }

    if (path === "threads" && method === "POST") {
      const user = await currentUser(request, env);
      if (!user) return err("Sign in to post.", 401);
      const title = String(body.title || "").trim().slice(0, 120);
      const postBody = String(body.body || "").trim().slice(0, 5000);
      if (!title) return err("Give your thread a title.");

      const { meta } = await env.DB.prepare(
        "INSERT INTO threads (title, author) VALUES (?, ?)"
      ).bind(title, user.username).run();
      const threadId = meta.last_row_id;
      await env.DB.prepare(
        "INSERT INTO posts (thread_id, author, body) VALUES (?, ?, ?)"
      ).bind(threadId, user.username, postBody).run();

      const thread = await env.DB.prepare(
        "SELECT id, title, author, created_at, last_activity, 0 AS reply_count FROM threads WHERE id = ?"
      ).bind(threadId).first();
      return json({ thread });
    }

    let m = path.match(/^threads\/(\d+)$/);
    if (m && method === "GET") {
      const thread = await env.DB.prepare(
        `SELECT t.id, t.title, t.author, t.created_at, t.last_activity,
                (SELECT COUNT(*) FROM posts p WHERE p.thread_id = t.id) - 1 AS reply_count
         FROM threads t WHERE t.id = ?`
      ).bind(m[1]).first();
      if (!thread) return err("Thread not found.", 404);
      const { results } = await env.DB.prepare(
        "SELECT id, author, body, created_at FROM posts WHERE thread_id = ? ORDER BY created_at ASC"
      ).bind(m[1]).all();
      return json({ thread, posts: results });
    }

    m = path.match(/^threads\/(\d+)\/replies$/);
    if (m && method === "POST") {
      const user = await currentUser(request, env);
      if (!user) return err("Sign in to reply.", 401);
      const thread = await env.DB.prepare("SELECT id FROM threads WHERE id = ?").bind(m[1]).first();
      if (!thread) return err("Thread not found.", 404);
      const text = String(body.body || "").trim().slice(0, 5000);
      if (!text) return err("Write something first.");

      await env.DB.prepare("INSERT INTO posts (thread_id, author, body) VALUES (?, ?, ?)")
        .bind(m[1], user.username, text).run();
      await env.DB.prepare("UPDATE threads SET last_activity = datetime('now') WHERE id = ?")
        .bind(m[1]).run();
      const post = await env.DB.prepare(
        "SELECT id, author, body, created_at FROM posts WHERE thread_id = ? ORDER BY id DESC LIMIT 1"
      ).bind(m[1]).first();
      return json({ post });
    }

    /* ---------------- users ---------------- */
    m = path.match(/^users\/([^/]+)$/);
    if (m && method === "GET") {
      const user = await env.DB.prepare("SELECT username, bio, created_at AS joined FROM users WHERE lower(username) = lower(?)")
        .bind(decodeURIComponent(m[1])).first();
      if (!user) return err("User not found.", 404);
      const { results: threads } = await env.DB.prepare(
        `SELECT id, title, author, created_at, last_activity,
                (SELECT COUNT(*) FROM posts p WHERE p.thread_id = t.id) - 1 AS reply_count
         FROM threads t WHERE t.author = ? ORDER BY t.created_at DESC`
      ).bind(user.username).all();
      const { results: videos } = await env.DB.prepare(
        "SELECT id, vid, url, title, channel, category, description, added_by, created_at FROM videos WHERE added_by = ? ORDER BY created_at DESC"
      ).bind(user.username).all();
      return json({ user, threads, videos });
    }

    return err("Not found", 404);
  } catch (e) {
    return err(`Server error: ${e.message}`, 500);
  }
}
