/* MyTube — YouTube-style front-end. Videos always play through the official
   YouTube embed; nothing is uploaded or hosted here.
   Backend: uses Cloudflare Pages Functions (/api/*) when available, otherwise
   falls back to a browser-local demo mode so the site works anywhere. */

const STORAGE_KEY = "mytube_videos_v1";

/* ---------------------------------------------------------------- helpers */

function parseYouTubeId(input) {
  if (!input) return null;
  const s = String(input).trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  let m = s.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  if (m) return m[1];
  m = s.match(/[?&]v=([a-zA-Z0-9_-]{11})/);
  return m ? m[1] : null;
}

function thumbUrl(id) {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

function initial(name) {
  return (name || "?").trim().charAt(0).toUpperCase();
}

function avatarColor(name) {
  let h = 0;
  for (const ch of name || "") h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `linear-gradient(135deg, hsl(${h},55%,45%), hsl(${(h + 60) % 360},60%,35%))`;
}

function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

function esc(s) {
  const d = document.createElement("div");
  d.textContent = String(s ?? "");
  return d.innerHTML;
}

function fmtViews() {
  return `${(Math.floor(Math.random() * 900) + 20)}K views`;
}

function timeAgo(iso) {
  if (!iso) return "";
  const s = Math.max((Date.now() - new Date(iso).getTime()) / 1000, 1);
  const units = [[31536000, "year"], [2592000, "month"], [604800, "week"], [86400, "day"], [3600, "hour"], [60, "minute"]];
  for (const [sec, name] of units) {
    if (s >= sec) {
      const n = Math.floor(s / sec);
      return `${n} ${name}${n === 1 ? "" : "s"} ago`;
    }
  }
  return "just now";
}

function toast(msg) {
  let t = document.getElementById("toast");
  if (!t) {
    t = document.createElement("div");
    t.id = "toast";
    t.style.cssText =
      "position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:300;" +
      "background:#f1f1f1;color:#0f0f0f;padding:12px 20px;border-radius:8px;" +
      "font-weight:500;box-shadow:0 4px 20px rgba(0,0,0,.5);transition:opacity .3s";
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.style.opacity = "1";
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => (t.style.opacity = "0"), 3000);
}

/* ------------------------------------------------------------------ ads */

const SPONSOR_ADS = [
  { brand: "NimbusVPN", tagline: "Browse like nobody's watching. 3 months free.", cta: "Try NimbusVPN free", kicker: "Protect your connection", visual: "🛡️", gradient: "linear-gradient(135deg,#0b486b,#3b8d99)" },
  { brand: "GrindFuel", tagline: "Energy gummies for people who watch videos at 2x speed.", cta: "Get 20% off", kicker: "Sponsored", visual: "⚡", gradient: "linear-gradient(135deg,#f7971e,#ffd200)" },
  { brand: "CloudNest", tagline: "Your files, every device, zero thinking.", cta: "Start free trial", kicker: "Storage that scales", visual: "☁️", gradient: "linear-gradient(135deg,#1e3c72,#2a5298)" },
  { brand: "Purrbox", tagline: "The streaming box for cat content connoisseurs.", cta: "Pre-order now", kicker: "New sponsor", visual: "🐱", gradient: "linear-gradient(135deg,#834d9b,#d04ed6)" },
  { brand: "PixelForge", tagline: "The editor your thumbnails deserve.", cta: "Download free", kicker: "Create anything", visual: "🎨", gradient: "linear-gradient(135deg,#11998e,#38ef7d)" },
];

function pickAd(i) {
  return SPONSOR_ADS[Math.abs(i ?? Math.floor(Math.random() * SPONSOR_ADS.length)) % SPONSOR_ADS.length];
}

const adBadge = '<span class="ad-badge">Ad</span>';

function inFeedAdHTML(i) {
  const ad = pickAd(i);
  return `
    <div class="infeed-ad">
      <div class="ad-media" style="background:${ad.gradient}">
        <div><div style="font-size:44px">${ad.visual}</div>${esc(ad.brand)}</div>
      </div>
      <div class="ad-body">
        <div class="ad-tag">${adBadge} Sponsored</div>
        <div class="ad-headline">${esc(ad.tagline)}</div>
        <button class="ad-cta" data-ad-cta="${esc(ad.brand)}">${esc(ad.cta)}</button>
      </div>
    </div>`;
}

function sideAdHTML(i) {
  const ad = pickAd(i);
  return `
    <div class="side-ad-media" style="background:${ad.gradient}">
      <div><div style="font-size:36px">${ad.visual}</div>${esc(ad.brand)}</div>
    </div>
    <div class="side-ad-body">
      <div class="ad-tag">${adBadge} Sponsored</div>
      <div class="ad-headline">${esc(ad.tagline)}</div>
      <button class="ad-cta" data-ad-cta="${esc(ad.brand)}">${esc(ad.cta)}</button>
    </div>`;
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-ad-cta]");
  if (btn) {
    e.preventDefault();
    toast(`This is a demo ad — "${btn.dataset.adCta}" was not clicked on any real site 🙂`);
  }
});

/* ------------------------------------------------------------- API layer */

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function lsGet(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (_) {
    return fallback;
  }
}

function lsSet(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function seedVideos() {
  const now = new Date().toISOString();
  return [
    { id: uid(), vid: "dQw4w9WgXcQ", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", title: "Rick Astley - Never Gonna Give You Up", channel: "Rick Astley", category: "music", description: "The official video. You know the rules, and so do I.", added_by: null, created_at: now },
    { id: uid(), vid: "jNQXAC9IVRw", url: "https://youtu.be/jNQXAC9IVRw", title: "Me at the zoo", channel: "jawed", category: "news", description: "The very first video ever uploaded to YouTube.", added_by: null, created_at: now },
    { id: uid(), vid: "9bZkp7q19f0", url: "https://www.youtube.com/watch?v=9bZkp7q19f0", title: "PSY - GANGNAM STYLE", channel: "officialpsy", category: "music", description: "강남스타일.", added_by: null, created_at: now },
    { id: uid(), vid: "kJQP7kiw5Fk", url: "https://www.youtube.com/watch?v=kJQP7kiw5Fk", title: "Luis Fonsi - Despacito ft. Daddy Yankee", channel: "LuisFonsiVEVO", category: "music", description: "Despacito official video.", added_by: null, created_at: now },
    { id: uid(), vid: "ScMzIvxBSi4", url: "https://www.youtube.com/watch?v=ScMzIvxBSi4", title: "Electric Light Orchestra - Mr. Blue Sky", channel: "ELO", category: "music", description: "Mr. Blue Sky, please tell us why.", added_by: null, created_at: now },
    { id: uid(), vid: "aqz-KE-bpKQ", url: "https://www.youtube.com/watch?v=aqz-KE-bpKQ", title: "Big Buck Bunny (open movie)", channel: "Blender", category: "gaming", description: "The classic Blender open movie.", added_by: null, created_at: now },
  ];
}

/* Local demo backend (browser-only). Mirrors the Cloudflare API shapes. */
const LocalApi = {
  mode: "local",

  async me() {
    const session = lsGet("mt_session", null);
    if (!session) return { user: null };
    const users = lsGet("mt_users", []);
    const u = users.find((x) => x.username === session.username);
    return { user: u ? { username: u.username, bio: u.bio, joined: u.joined } : null };
  },

  async signup({ username, password, bio }) {
    username = String(username || "").trim();
    if (!/^[a-zA-Z0-9_]{3,24}$/.test(username)) throw new Error("Username must be 3–24 letters, numbers or underscores.");
    if (!password || String(password).length < 6) throw new Error("Password must be at least 6 characters.");
    const users = lsGet("mt_users", []);
    if (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) throw new Error("That username is taken (in this browser).");
    const salt = uid();
    const user = { username, salt, passHash: await sha256Hex(salt + password), bio: bio || "", joined: new Date().toISOString() };
    users.push(user);
    lsSet("mt_users", users);
    lsSet("mt_session", { username });
    return { user: { username, bio: user.bio, joined: user.joined } };
  },

  async login({ username, password }) {
    const users = lsGet("mt_users", []);
    const u = users.find((x) => x.username.toLowerCase() === String(username || "").trim().toLowerCase());
    if (!u || u.passHash !== (await sha256Hex(u.salt + password))) throw new Error("Wrong username or password.");
    lsSet("mt_session", { username: u.username });
    return { user: { username: u.username, bio: u.bio, joined: u.joined } };
  },

  async logout() {
    localStorage.removeItem("mt_session");
    return { ok: true };
  },

  async listVideos() {
    return { videos: lsGet(STORAGE_KEY, null) ?? seedVideos() };
  },

  async addVideos(entries) {
    const videos = lsGet(STORAGE_KEY, null) ?? seedVideos();
    let added = 0;
    for (const e of entries) {
      const vid = parseYouTubeId(e.url ?? e.video ?? e.link ?? e.id);
      if (!vid) continue;
      videos.push({
        id: uid(), vid,
        url: e.url ?? e.video ?? e.link ?? `https://www.youtube.com/watch?v=${vid}`,
        title: e.title || e.name || "YouTube video",
        channel: e.channel || e.author || e.uploader || "Unknown channel",
        category: String(e.category || "all").toLowerCase(),
        description: e.description || e.desc || "",
        added_by: currentUser ? currentUser.username : null,
        created_at: new Date().toISOString(),
      });
      added += 1;
    }
    lsSet(STORAGE_KEY, videos);
    return { added, videos };
  },

  async listThreads() {
    const threads = lsGet("mt_threads", []);
    return { threads: threads.slice().sort((a, b) => b.last_activity.localeCompare(a.last_activity)) };
  },

  async createThread({ title, body }) {
    const threads = lsGet("mt_threads", []);
    const posts = lsGet("mt_posts", {});
    const id = uid();
    const now = new Date().toISOString();
    const t = { id, title: String(title || "").trim().slice(0, 120), author: currentUser ? currentUser.username : "anonymous", created_at: now, last_activity: now, reply_count: 0 };
    if (!t.title) throw new Error("Give your thread a title.");
    posts[id] = [{ id: uid(), author: t.author, body: String(body || "").trim(), created_at: now }];
    threads.push(t);
    lsSet("mt_threads", threads);
    lsSet("mt_posts", posts);
    return { thread: t };
  },

  async getThread(id) {
    const threads = lsGet("mt_threads", []);
    const posts = lsGet("mt_posts", {});
    const t = threads.find((x) => String(x.id) === String(id));
    if (!t) throw new Error("Thread not found.");
    return { thread: t, posts: posts[id] || [] };
  },

  async reply(threadId, { body }) {
    const threads = lsGet("mt_threads", []);
    const posts = lsGet("mt_posts", {});
    const t = threads.find((x) => String(x.id) === String(threadId));
    if (!t) throw new Error("Thread not found.");
    const text = String(body || "").trim();
    if (!text) throw new Error("Write something first.");
    (posts[t.id] = posts[t.id] || []).push({ id: uid(), author: currentUser ? currentUser.username : "anonymous", body: text, created_at: new Date().toISOString() });
    t.reply_count += 1;
    t.last_activity = new Date().toISOString();
    lsSet("mt_threads", threads);
    lsSet("mt_posts", posts);
    return { post: posts[t.id][posts[t.id].length - 1] };
  },

  async getUser(username) {
    const users = lsGet("mt_users", []);
    const u = users.find((x) => x.username.toLowerCase() === String(username).toLowerCase());
    if (!u) throw new Error("User not found.");
    const threads = lsGet("mt_threads", []).filter((t) => t.author === u.username);
    const videos = (lsGet(STORAGE_KEY, null) ?? seedVideos()).filter((v) => v.added_by === u.username);
    return { user: { username: u.username, bio: u.bio, joined: u.joined }, threads, videos };
  },
};

/* Remote backend (Cloudflare Pages Functions). */
const RemoteApi = {
  mode: "remote",

  async _fetch(path, opts = {}) {
    const res = await fetch(`/api${path}`, {
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  },

  me() { return this._fetch("/me"); },
  signup(body) { return this._fetch("/signup", { method: "POST", body: JSON.stringify(body) }); },
  login(body) { return this._fetch("/login", { method: "POST", body: JSON.stringify(body) }); },
  logout() { return this._fetch("/logout", { method: "POST" }); },
  listVideos() { return this._fetch("/videos"); },
  addVideos(videos) { return this._fetch("/videos", { method: "POST", body: JSON.stringify({ videos }) }); },
  listThreads() { return this._fetch("/threads"); },
  createThread(body) { return this._fetch("/threads", { method: "POST", body: JSON.stringify(body) }); },
  getThread(id) { return this._fetch(`/threads/${encodeURIComponent(id)}`); },
  reply(threadId, body) { return this._fetch(`/threads/${encodeURIComponent(threadId)}/replies`, { method: "POST", body: JSON.stringify(body) }); },
  getUser(username) { return this._fetch(`/users/${encodeURIComponent(username)}`); },
};

let Api = LocalApi;

async function detectBackend() {
  try {
    const res = await fetch("/api/health", { cache: "no-store" });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      if (data && data.ok) Api = RemoteApi;
    }
  } catch (_) {}
}

/* ---------------------------------------------------------------- state */

let currentUser = null;
let videos = [];
let filter = "all";
let query = "";
let currentVideoId = null;

function requireLogin() {
  if (currentUser) return true;
  toast("Sign in to do that");
  location.hash = "#/signin";
  return false;
}

/* ------------------------------------------------------------- rendering */

function videoCardHTML(v) {
  return `
    <a class="video-card" href="#/watch/${esc(v.id)}">
      <div class="thumb-wrap">
        <img src="${thumbUrl(v.vid)}" alt="" loading="lazy">
        <span class="duration">▶ embed</span>
      </div>
      <div class="card-info">
        <div class="avatar" style="background:${avatarColor(v.channel)}">${esc(initial(v.channel))}</div>
        <div class="card-text">
          <h3>${esc(v.title)}</h3>
          <div class="meta">${esc(v.channel)}</div>
          <div class="meta">${v.added_by ? `added by <a class="user-link" href="#/profile/${esc(v.added_by)}">${esc(v.added_by)}</a> · ` : ""}${fmtViews()}</div>
        </div>
      </div>
    </a>`;
}

function visibleVideos() {
  return videos.filter((v) => {
    if (filter !== "all" && v.category !== filter) return false;
    if (query) {
      const hay = `${v.title} ${v.channel} ${v.vid}`.toLowerCase();
      if (!hay.includes(query.toLowerCase())) return false;
    }
    return true;
  });
}

function renderGrid() {
  const grid = document.getElementById("videoGrid");
  const list = visibleVideos();
  document.getElementById("emptyState").hidden = list.length > 0;

  const parts = [];
  list.forEach((v, i) => {
    parts.push(videoCardHTML(v));
    if ((i + 1) % 4 === 0 && i !== list.length - 1) parts.push(inFeedAdHTML(i / 4));
  });
  if (list.length >= 4) parts.push(inFeedAdHTML(99));
  grid.innerHTML = parts.join("");
  document.getElementById("homeSidebarAd").innerHTML = sideAdHTML(3);
}

/* --------------------------------------------------------------- watch */

function renderRelated() {
  const list = videos.filter((v) => String(v.id) !== String(currentVideoId)).slice(0, 12);
  document.getElementById("relatedList").innerHTML = list
    .map(
      (v) => `
      <a class="related-item" href="#/watch/${esc(v.id)}">
        <div class="thumb-wrap"><img src="${thumbUrl(v.vid)}" alt="" loading="lazy"></div>
        <div class="card-text">
          <h4>${esc(v.title)}</h4>
          <div class="meta">${esc(v.channel)}</div>
          <div class="meta">${fmtViews()}</div>
        </div>
      </a>`
    )
    .join("");
}

let prerollTimers = [];

function runPreroll(adEl, done) {
  prerollTimers.forEach(clearInterval);
  prerollTimers = [];
  const adCount = 2;
  let adIndex = 0;

  function playOne() {
    if (adIndex >= adCount) { done(); return; }
    const ad = pickAd(videos.findIndex((v) => String(v.id) === String(currentVideoId)) + adIndex);
    adIndex += 1;

    const DURATION = 10;
    const SKIP_AT = 5;
    let elapsed = 0;
    let finished = false;

    adEl.innerHTML = `
      <div class="ad-stage" style="background:${ad.gradient}">
        <div>
          <div class="ad-kicker">${esc(ad.kicker)}</div>
          <div class="ad-visual">${ad.visual}</div>
          <div class="ad-brand">${esc(ad.brand)}</div>
          <div class="ad-tagline">${esc(ad.tagline)}</div>
        </div>
        <div class="ad-ui-top">
          ${adBadge}
          <span class="ad-counter">Ad ${adIndex} of ${adCount} · 0:${String(DURATION).padStart(2, "0")}</span>
          <span class="ad-survey">Ad covers the video</span>
        </div>
        <div class="ad-ui-bottom">
          <div class="ad-progress-track"><div class="ad-progress-fill"></div></div>
          <div class="ad-bottom-row">
            <a class="ad-visit" href="#" data-ad-cta="${esc(ad.brand)}">${esc(ad.cta)}</a>
            <button class="skip-btn">Skip Ad ▸</button>
          </div>
        </div>
      </div>`;

    const skipBtn = adEl.querySelector(".skip-btn");
    const fill = adEl.querySelector(".ad-progress-fill");
    const counter = adEl.querySelector(".ad-counter");

    function finish() {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      playOne();
    }
    const timer = setInterval(() => {
      elapsed += 1;
      fill.style.width = `${(elapsed / DURATION) * 100}%`;
      counter.textContent = `Ad ${adIndex} of ${adCount} · 0:${String(Math.max(DURATION - elapsed, 0)).padStart(2, "0")}`;
      if (elapsed === SKIP_AT) skipBtn.classList.add("ready");
      if (elapsed >= DURATION) finish();
    }, 1000);
    prerollTimers.push(timer);
    skipBtn.addEventListener("click", finish);
  }

  playOne();
}

function stopPreroll() {
  prerollTimers.forEach(clearInterval);
  prerollTimers = [];
}

/* --------------------------------------------------------------- router */

const pages = ["homePage", "watchPage", "forumPage", "threadPage", "profilePage", "signinPage"];

function showPage(id) {
  stopPreroll();
  document.getElementById("playerMount").innerHTML = "";
  pages.forEach((p) => (document.getElementById(p).hidden = p !== id));
  document.querySelectorAll(".side-item").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === location.hash));
  window.scrollTo(0, 0);
}

async function route() {
  const hash = location.hash || "#/";
  const [, seg, arg] = hash.split("/");
  try {
    if (seg === "watch" && arg) return await watchView(decodeURIComponent(arg));
    if (seg === "forum") return await forumView();
    if (seg === "thread" && arg) return await threadView(decodeURIComponent(arg));
    if (seg === "profile") return await profileView(decodeURIComponent(arg || (currentUser && currentUser.username) || ""));
    if (seg === "signin") return signinView();
    return await homeView();
  } catch (err) {
    toast(err.message || "Something went wrong");
    location.hash = "#/";
  }
}

async function homeView() {
  showPage("homePage");
  renderGrid();
}

async function watchView(id) {
  const v = videos.find((x) => String(x.id) === String(id));
  if (!v) { location.hash = "#/"; return; }
  currentVideoId = v.id;
  showPage("watchPage");

  document.getElementById("watchTitle").textContent = v.title;
  document.getElementById("watchChannel").textContent = v.channel;
  document.getElementById("watchSubs").textContent = `${(Math.floor(Math.random() * 9) + 1)}M subscribers`;
  document.getElementById("likeCount").textContent = `${(Math.floor(Math.random() * 900) + 10)}K`;
  const av = document.getElementById("watchAvatar");
  av.textContent = initial(v.channel);
  av.style.background = avatarColor(v.channel);
  document.getElementById("watchDescription").textContent =
    `${v.description || v.title}\n\nWatched via the official YouTube embed — nothing is hosted here.\nSource link: ${v.url || `https://www.youtube.com/watch?v=${v.vid}`}`;
  document.getElementById("watchSideAd").innerHTML = sideAdHTML(videos.indexOf(v));
  document.getElementById("watchBannerAd").innerHTML = sideAdHTML(videos.indexOf(v) + 2);
  renderRelated();

  const mount = document.getElementById("playerMount");
  const ad = document.getElementById("playerAd");
  mount.innerHTML = "";
  ad.hidden = false;
  runPreroll(ad, () => {
    ad.hidden = true;
    mount.innerHTML =
      `<iframe src="https://www.youtube-nocookie.com/embed/${v.vid}?autoplay=1&rel=0" ` +
      `title="${esc(v.title)}" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>`;
  });
}

/* ---------------------------------------------------------------- forum */

function threadRowHTML(t) {
  return `
    <a class="thread-row" href="#/thread/${esc(t.id)}">
      <div class="avatar" style="background:${avatarColor(t.author)}">${esc(initial(t.author))}</div>
      <div class="thread-main">
        <h3>${esc(t.title)}</h3>
        <div class="meta">by <span class="user-link">${esc(t.author)}</span> · ${timeAgo(t.created_at)}</div>
      </div>
      <div class="thread-count">${t.reply_count} ${t.reply_count === 1 ? "reply" : "replies"}</div>
    </a>`;
}

async function forumView() {
  showPage("forumPage");
  const { threads } = await Api.listThreads();
  const list = document.getElementById("threadList");
  document.getElementById("forumEmpty").hidden = threads.length > 0;
  const parts = [];
  threads.forEach((t, i) => {
    parts.push(threadRowHTML(t));
    if ((i + 1) % 5 === 0 && i !== threads.length - 1) parts.push(inFeedAdHTML(i / 5));
  });
  list.innerHTML = parts.join("");
}

async function threadView(id) {
  showPage("threadPage");
  const { thread, posts } = await Api.getThread(id);
  currentVideoId = null;
  document.getElementById("threadTitle").textContent = thread.title;
  document.getElementById("threadAd").innerHTML = sideAdHTML(String(id).length);
  document.getElementById("threadPosts").innerHTML = posts.map((p) => postHTML(p, p.author === thread.author)).join("");
  const replyBox = document.getElementById("replyBox");
  if (currentUser) {
    replyBox.innerHTML = `
      <textarea id="replyInput" rows="3" placeholder="Write a reply…"></textarea>
      <div class="reply-actions"><button class="primary-btn" id="replyBtn">Reply</button></div>`;
    document.getElementById("replyBtn").addEventListener("click", submitReply);
  } else {
    replyBox.innerHTML = `<p class="signin-nudge"><a href="#/signin">Sign in</a> to join the discussion.</p>`;
  }
}

function postHTML(p, isOp) {
  return `
    <div class="post">
      <div class="avatar" style="background:${avatarColor(p.author)}">${esc(initial(p.author))}</div>
      <div class="post-body">
        <div class="post-head">
          <a class="user-link post-author" href="#/profile/${esc(p.author)}">${esc(p.author)}</a>
          ${isOp ? '<span class="op-badge">OP</span>' : ""}
          <span class="meta">${timeAgo(p.created_at)}</span>
        </div>
        <div class="post-text">${esc(p.body).replace(/\n/g, "<br>")}</div>
      </div>
    </div>`;
}

async function submitReply() {
  const input = document.getElementById("replyInput");
  const body = input.value.trim();
  if (!body) return;
  const id = (location.hash.match(/#\/thread\/(.+)/) || [])[1];
  try {
    await Api.reply(decodeURIComponent(id), { body });
    await threadView(decodeURIComponent(id));
    toast("Reply posted");
  } catch (err) {
    toast(err.message);
  }
}

/* -------------------------------------------------------------- profile */

async function profileView(username) {
  if (!username) { location.hash = "#/signin"; return; }
  showPage("profilePage");
  const { user, threads, videos: uv } = await Api.getUser(username);
  const av = document.getElementById("profileAvatar");
  av.textContent = initial(user.username);
  av.style.background = avatarColor(user.username);
  document.getElementById("profileName").textContent = user.username;
  document.getElementById("profileMeta").textContent = `Joined ${new Date(user.joined).toLocaleDateString()}`;
  document.getElementById("profileBio").textContent = user.bio || "";
  const actions = document.getElementById("profileActions");
  if (currentUser && currentUser.username === user.username) {
    actions.innerHTML = `<button class="ghost-btn" id="signOutBtn">Sign out</button>`;
    document.getElementById("signOutBtn").addEventListener("click", async () => {
      await Api.logout();
      currentUser = null;
      setUserChip();
      toast("Signed out");
      location.hash = "#/";
    });
  } else {
    actions.innerHTML = "";
  }
  const tl = document.getElementById("profileThreads");
  tl.innerHTML = threads.length ? threads.map(threadRowHTML).join("") : '<p class="meta muted">No threads yet.</p>';
  const vg = document.getElementById("profileVideos");
  vg.innerHTML = uv.length ? uv.map(videoCardHTML).join("") : '<p class="meta muted">No videos added yet.</p>';
}

/* --------------------------------------------------------------- signin */

let authMode = "signin";

function signinView() {
  showPage("signinPage");
  document.getElementById("authNote").textContent =
    Api.mode === "remote"
      ? "Accounts are stored server-side (Cloudflare D1)."
      : "Demo mode: accounts live only in this browser. Deploy with the included Cloudflare Function for real shared accounts.";
}

function setAuthMode(mode) {
  authMode = mode;
  document.querySelectorAll(".auth-tab").forEach((t) => t.classList.toggle("active", t.dataset.auth === mode));
  const bio = document.getElementById("authBio");
  const bioLabel = document.getElementById("bioLabel");
  bio.hidden = bioLabel.hidden = mode !== "signup";
  document.getElementById("authSubmit").textContent = mode === "signup" ? "Create account" : "Sign in";
  document.getElementById("authError").hidden = true;
}

async function submitAuth(e) {
  e.preventDefault();
  const err = document.getElementById("authError");
  err.hidden = true;
  const username = document.getElementById("authUser").value;
  const password = document.getElementById("authPass").value;
  const bio = document.getElementById("authBio").value;
  try {
    const res = authMode === "signup" ? await Api.signup({ username, password, bio }) : await Api.login({ username, password });
    currentUser = res.user;
    setUserChip();
    toast(`Welcome, ${res.user.username}!`);
    location.hash = "#/";
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
  }
}

function setUserChip() {
  const chip = document.getElementById("userChip");
  const btn = document.getElementById("signinBtn");
  if (currentUser) {
    chip.hidden = false;
    btn.hidden = true;
    document.getElementById("userChipName").textContent = currentUser.username;
    const av = document.getElementById("userChipAvatar");
    av.textContent = initial(currentUser.username);
    av.style.background = avatarColor(currentUser.username);
    document.getElementById("userChip").href = `#/profile/${currentUser.username}`;
  } else {
    chip.hidden = true;
    btn.hidden = false;
  }
}

/* ---------------------------------------------------------- add videos */

const addModal = document.getElementById("addModal");

function openModal() {
  addModal.hidden = false;
  document.getElementById("modalError").hidden = true;
  document.getElementById("linkInput").value = "";
  document.getElementById("jsonFile").value = "";
}
function closeModal() { addModal.hidden = true; }

function addParsedEntries(entries, source) {
  const ok = [];
  const errors = [];
  for (const e of entries) {
    const obj = typeof e === "string" ? { url: e } : e;
    const vid = parseYouTubeId(obj.url ?? obj.video ?? obj.link ?? obj.id);
    if (!vid) { errors.push(JSON.stringify(e).slice(0, 80)); continue; }
    ok.push({
      url: obj.url ?? obj.video ?? obj.link ?? `https://www.youtube.com/watch?v=${vid}`,
      title: obj.title || obj.name || "YouTube video",
      channel: obj.channel || obj.author || obj.uploader || "Unknown channel",
      category: obj.category || "all",
      description: obj.description || obj.desc || "",
    });
  }
  const errEl = document.getElementById("modalError");
  if (ok.length) {
    Api.addVideos(ok)
      .then(async (res) => {
        videos = res.videos || (await Api.listVideos()).videos;
        renderGrid();
        closeModal();
        toast(`Added ${res.added} video${res.added === 1 ? "" : "s"} from ${source} 🎬`);
      })
      .catch((ex) => {
        errEl.textContent = ex.message;
        errEl.hidden = false;
      });
  } else {
    errEl.textContent = errors.length
      ? `Skipped ${errors.length} invalid entr${errors.length === 1 ? "y" : "ies"}: ${errors.slice(0, 3).join("; ")}`
      : `No YouTube links found in ${source}.`;
    errEl.hidden = false;
  }
}

document.getElementById("addBtn").addEventListener("click", openModal);
document.getElementById("emptyAddBtn").addEventListener("click", openModal);
document.getElementById("modalClose").addEventListener("click", closeModal);
document.getElementById("modalCancel").addEventListener("click", closeModal);
addModal.addEventListener("click", (e) => { if (e.target === addModal) closeModal(); });
document.getElementById("addLinksBtn").addEventListener("click", () => {
  const lines = document.getElementById("linkInput").value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
  addParsedEntries(lines, "pasted links");
});
document.getElementById("jsonFile").addEventListener("change", (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    let data;
    try {
      data = JSON.parse(reader.result);
    } catch (err) {
      const errEl = document.getElementById("modalError");
      errEl.textContent = `Invalid JSON: ${err.message}`;
      errEl.hidden = false;
      return;
    }
    if (!Array.isArray(data)) data = data.videos || data.items || data.links || data.entries || [data];
    addParsedEntries(data, "JSON file");
  };
  reader.readAsText(file);
});

const drop = document.getElementById("uploadDrop");
["dragover", "dragenter"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("dragover"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("dragover"); }));
drop.addEventListener("drop", (e) => {
  const file = e.dataTransfer.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      let data = JSON.parse(reader.result);
      if (!Array.isArray(data)) data = data.videos || data.items || data.links || data.entries || [data];
      addParsedEntries(data, "JSON file");
    } catch (err) {
      toast(`Invalid JSON: ${err.message}`);
    }
  };
  reader.readAsText(file);
});

/* ------------------------------------------------------ new thread modal */

const threadModal = document.getElementById("threadModal");

function openThreadModal() {
  if (!requireLogin()) return;
  threadModal.hidden = false;
  document.getElementById("threadModalError").hidden = true;
  document.getElementById("threadTitleInput").value = "";
  document.getElementById("threadBodyInput").value = "";
}
function closeThreadModal() { threadModal.hidden = true; }

document.getElementById("newThreadBtn").addEventListener("click", openThreadModal);
document.getElementById("forumEmptyBtn").addEventListener("click", openThreadModal);
document.getElementById("threadModalClose").addEventListener("click", closeThreadModal);
document.getElementById("threadModalCancel").addEventListener("click", closeThreadModal);
threadModal.addEventListener("click", (e) => { if (e.target === threadModal) closeThreadModal(); });

document.getElementById("threadCreateBtn").addEventListener("click", async () => {
  const title = document.getElementById("threadTitleInput").value;
  const body = document.getElementById("threadBodyInput").value;
  const errEl = document.getElementById("threadModalError");
  try {
    const { thread } = await Api.createThread({ title, body });
    closeThreadModal();
    location.hash = `#/thread/${thread.id}`;
    toast("Thread posted");
  } catch (ex) {
    errEl.textContent = ex.message;
    errEl.hidden = false;
  }
});

/* ------------------------------------------------------------- topbar UI */

document.getElementById("signinBtn").addEventListener("click", () => (location.hash = "#/signin"));
document.querySelectorAll(".auth-tab").forEach((t) => t.addEventListener("click", () => setAuthMode(t.dataset.auth)));
document.getElementById("authForm").addEventListener("submit", submitAuth);

document.getElementById("searchForm").addEventListener("submit", (e) => {
  e.preventDefault();
  query = document.getElementById("searchInput").value.trim();
  if (location.hash !== "#/" && location.hash !== "") location.hash = "#/";
  else route();
});

document.getElementById("chips").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  document.querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
  chip.classList.add("active");
  filter = chip.dataset.cat;
  renderGrid();
});

document.getElementById("menuBtn").addEventListener("click", () => {
  const sb = document.getElementById("homeSidebar");
  sb.style.display = sb.style.display === "none" ? "" : "none";
});

document.getElementById("shareBtn").addEventListener("click", () => {
  navigator.clipboard?.writeText(location.href).then(() => toast("Link copied to clipboard"));
});

window.addEventListener("hashchange", route);

/* ----------------------------------------------------------------- init */

(async function init() {
  await detectBackend();
  try {
    currentUser = (await Api.me()).user;
  } catch (_) {
    currentUser = null;
  }
  setUserChip();
  try {
    videos = (await Api.listVideos()).videos;
  } catch (_) {
    videos = seedVideos();
  }
  if (Api.mode === "local" && !localStorage.getItem(STORAGE_KEY)) lsSet(STORAGE_KEY, videos);
  setAuthMode("signin");
  await route();
})();
