const SITE_ORIGIN = "https://ytboob.net";
const SITE_NAME = "ytboob.net";
const PRO_COOKIE = "pro_session";
const PRO_COOKIE_DAYS = 30;

const CATEGORIES = {
  "non-explicit-films": {
    label: "Non-Explicit Films",
    title: "Curated Non-Explicit Art & Independent Films | ytboob.net",
    description: "Indexed non-explicit independent cinema, European art-house features, festival shorts, and classic archive films on YouTube.",
    intro: "A curated index of independent cinema, European art-house productions, festival short films, and restored classic features available on YouTube."
  },
  "documentaries": {
    label: "Documentaries",
    title: "Cultural, Naturist & Art Documentaries | ytboob.net",
    description: "Verified ethnographic, naturist, historical, and artistic documentary features curated from YouTube.",
    intro: "Long-form cultural reports, ethnographic studies, naturist lifestyle features, and behind-the-scenes artistic documentaries verified for playback."
  },
  "artwork": {
    label: "Artwork",
    title: "Fine Art Photography, Figure Study & Performance Art | ytboob.net",
    description: "Fine-art photography workshops, figure study sessions, body painting, and gallery performance art curated from YouTube.",
    intro: "Studio lighting breakdowns, fine-art figure photography sessions, live body-painting demonstrations, and contemporary gallery performances."
  },
  "fashion": {
    label: "Fashion",
    title: "Avant-Garde Runway, Editorial Lookbooks & Fashion Films | ytboob.net",
    description: "Avant-garde runway shows, designer lookbooks, editorial fashion shoots, and backstage production films.",
    intro: "Runway presentations, designer lookbooks, editorial fashion campaigns, and behind-the-scenes studio production reels."
  },
  "instructional-videos": {
    label: "Instructional Videos",
    title: "Educational Health, Mobility, Yoga & Studio Tutorials | ytboob.net",
    description: "Verified instructional videos covering medical self-exams, lactation education, mobility flows, yoga, and studio techniques.",
    intro: "Educational health guides, clinical demonstrations, guided yoga and mobility routines, and technical studio tutorials."
  }
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/healthz") {
      try {
        const row = await env.DB.prepare("SELECT COUNT(*) AS total FROM videos WHERE status = 'active'").first();
        return Response.json({ ok: true, activeVideos: Number(row.total), app: "ytb" }, { headers: { "cache-control": "no-store" } });
      } catch (_) {
        return Response.json({ ok: false, app: "ytb" }, { status: 503, headers: { "cache-control": "no-store" } });
      }
    }

    if (path === "/robots.txt") {
      return new Response(
        `User-agent: *\nAllow: /\nSitemap: ${SITE_ORIGIN}/sitemap.xml\n`,
        { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=86400" } }
      );
    }

    if (path === "/sitemap.xml") {
      return handleSitemap(env);
    }

    if (path === "/") {
      return handleHome(request, env);
    }

    if (path === "/directory") {
      return handleDirectory(url, request, env);
    }

    if (path === "/pro") {
      return handleProPage(request, env, url);
    }

    if (path === "/pro/success") {
      return handleProSuccess(url, request, env);
    }

    if (path === "/pro/activate") {
      return request.method === "POST"
        ? handleProActivatePost(request, env)
        : handleProActivate(request, env);
    }

    if (path === "/webhook/stripe" && request.method === "POST") {
      return handleStripeWebhook(request, env);
    }

    const catSlug = path.slice(1);
    if (CATEGORIES[catSlug]) {
      return handleCategory(catSlug, url, request, env);
    }

    if (path.startsWith("/watch/")) {
      const slug = decodeURIComponent(path.slice("/watch/".length));
      return handleWatch(slug, request, env);
    }

    if (path.startsWith("/creator/")) {
      const handle = decodeURIComponent(path.slice("/creator/".length));
      return handleCreator(handle, request, env);
    }

    return new Response(renderShell({
      title: "Page Not Found | ytboob.net",
      description: "The requested catalog page could not be found.",
      canonical: `${SITE_ORIGIN}${path}`,
      noindex: true,
      body: `<section class="card"><h1>404 — Not Found</h1><p>Return to the <a href="/directory">master directory</a>.</p></section>`
    }), { status: 404, headers: htmlHeaders(60) });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(verifyOldestVideos(env, 50));
  }
};

/* ================================================================ Pro membership */

async function hmacHex(message, secret) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function b64urlFromString(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlToString(str) {
  const bin = atob(str.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function getCookie(request, name) {
  const m = (request.headers.get("Cookie") || "").match(new RegExp(`${name}=([^;]+)`));
  return m ? m[1] : null;
}

function proSecret(env) {
  return env.PRO_SESSION_SECRET || env.STRIPE_WEBHOOK_SECRET || null;
}

async function isPro(request, env) {
  const secret = proSecret(env);
  if (!secret) return false;
  const token = getCookie(request, PRO_COOKIE);
  if (!token) return false;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return false;
  const payloadB64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  let payload;
  try {
    if ((await hmacHex(payloadB64, secret)) !== sig) return false;
    payload = JSON.parse(b64urlToString(payloadB64));
  } catch (_) {
    return false;
  }
  if (!payload.e || !payload.x || payload.x < Math.floor(Date.now() / 1000)) return false;
  const row = await env.DB.prepare(
    `SELECT status FROM pro_members WHERE email = ? COLLATE NOCASE LIMIT 1`
  ).bind(payload.e).first();
  return Boolean(row && row.status === "active");
}

async function issueProCookie(email, env) {
  const secret = proSecret(env);
  const payload = b64urlFromString(JSON.stringify({
    e: email,
    x: Math.floor(Date.now() / 1000) + PRO_COOKIE_DAYS * 86400
  }));
  const sig = await hmacHex(payload, secret);
  return `${PRO_COOKIE}=${payload}.${sig}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${PRO_COOKIE_DAYS * 86400}`;
}

async function upsertProMember(db, { email, customer = null, subscription = null, status = "active" }, now) {
  await db.prepare(
    `INSERT INTO pro_members (email, stripe_customer, stripe_subscription, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET
       stripe_customer = COALESCE(excluded.stripe_customer, pro_members.stripe_customer),
       stripe_subscription = COALESCE(excluded.stripe_subscription, pro_members.stripe_subscription),
       status = excluded.status,
       updated_at = excluded.updated_at`
  ).bind(email, customer, subscription, status, now, now).run();
}

async function verifyStripeSignature(payload, header, secret) {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((p) => p.split("=").map((s) => s.trim()))
  );
  const ts = Number(parts.t);
  const sig = parts.v1;
  if (!ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - ts) > 300) return false;
  return (await hmacHex(`${ts}.${payload}`, secret)) === sig;
}

async function handleStripeWebhook(request, env) {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return new Response("Stripe webhook secret not configured", { status: 500 });

  const body = await request.text();
  if (!(await verifyStripeSignature(body, request.headers.get("stripe-signature"), secret))) {
    return new Response("Invalid signature", { status: 400 });
  }

  let event;
  try {
    event = JSON.parse(body);
  } catch (_) {
    return new Response("Invalid payload", { status: 400 });
  }

  const now = Math.floor(Date.now() / 1000);

  try {
    if (event.type === "checkout.session.completed") {
      const s = event.data.object || {};
      const email = (s.customer_details && s.customer_details.email) || s.customer_email;
      if (email) {
        await upsertProMember(env.DB, {
          email, customer: s.customer, subscription: s.subscription, status: "active"
        }, now);
      }
    } else if (event.type === "customer.subscription.deleted") {
      const sub = event.data.object || {};
      await env.DB.prepare(
        `UPDATE pro_members SET status = 'cancelled', updated_at = ? WHERE stripe_subscription = ? OR stripe_customer = ?`
      ).bind(now, sub.id, sub.customer).run();
    } else if (event.type === "invoice.payment_failed") {
      const inv = event.data.object || {};
      await env.DB.prepare(
        `UPDATE pro_members SET status = 'past_due', updated_at = ? WHERE stripe_customer = ?`
      ).bind(now, inv.customer).run();
    }
  } catch (e) {
    return new Response(`Webhook handler error: ${e.message}`, { status: 500 });
  }

  return new Response(JSON.stringify({ received: true }), {
    headers: { "content-type": "application/json" }
  });
}

async function handleProSuccess(url, request, env) {
  const sessionId = url.searchParams.get("session_id");
  if (sessionId && env.STRIPE_SECRET_KEY && proSecret(env)) {
    const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
      headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}` }
    });
    if (res.ok) {
      const s = await res.json();
      const email = (s.customer_details && s.customer_details.email) || s.customer_email;
      if (s.payment_status === "paid" && s.mode === "subscription" && email) {
        const member = await env.DB.prepare("SELECT status, stripe_subscription FROM pro_members WHERE email = ? COLLATE NOCASE LIMIT 1").bind(email).first();
        if (member?.status === "active" && member.stripe_subscription === s.subscription) return proWelcomeRedirect(email, env);
      }
    }
  }
  return handleProActivate(request, env);
}

async function proWelcomeRedirect(email, env) {
  const cookie = await issueProCookie(email, env);
  return new Response(null, {
    status: 302,
    headers: { Location: "/pro?welcome=1", "Set-Cookie": cookie, "Cache-Control": "no-store" }
  });
}

function proActivateForm() {
  return `<section class="card"><h2>Activate Pro</h2><p>Use the verified Stripe checkout completion link. Email-only activation is disabled until ownership verification is available.</p></section>`;
}

async function handleProPage(request, env, url) {
  const pro = await isPro(request, env);
  const checkoutUrl = env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && proSecret(env) ? env.STRIPE_PRO_LINK : null;
  const welcome = url.searchParams.get("welcome");

  const body = `
    <section class="hero pro-box">
      <h1>ytboob Pro Membership</h1>
      <p>Support independent catalog curation and unlock the full platform experience.</p>
      <ul>
        <li>100% ad-free browsing across all category hubs and watch pages</li>
        <li>Unlimited saved watchlists and instant dead-link replacement priority</li>
        <li>Weekly private digest of newly verified films, art shoots, and documentaries</li>
      </ul>
      ${pro
        ? `<p class="pro-active">Pro is active on this device. All ads and sponsor slots are hidden.</p>`
        : checkoutUrl ? `<a class="btn-primary" href="${esc(checkoutUrl)}">Join Pro — $7/month</a>` : `<p>Pro checkout is not yet available.</p>`}
    </section>
    ${pro ? "" : proActivateForm(welcome ? "" : "")}
  `;

  return new Response(renderShell({
    title: "ytboob Pro — Ad-Free Browsing & Watchlists | ytboob.net",
    description: "Upgrade to ytboob Pro for ad-free browsing, custom watchlists, and weekly verified catalog alerts.",
    canonical: `${SITE_ORIGIN}/pro`,
    isPro: pro,
    body
  }), { headers: htmlHeaders(0) });
}

async function handleProActivate(request, env) {
  const pro = await isPro(request, env);
  const body = pro
    ? `<section class="hero pro-box"><h1>Pro is active</h1><p>This device already has Pro unlocked.</p></section>`
    : proActivateForm();
  return new Response(renderShell({
    title: "Activate Pro | ytboob.net",
    description: "Activate your ytboob Pro subscription on this device.",
    canonical: `${SITE_ORIGIN}/pro/activate`,
    noindex: true,
    isPro: pro,
    body
  }), { headers: htmlHeaders(0) });
}

async function handleProActivatePost(request, env) {
  return new Response("Email-only activation is disabled. Use verified checkout.", { status: 403, headers: { "cache-control": "no-store" } });
}

async function activateError(message, email, env) {
  const body = proActivateForm(message, email);
  return new Response(renderShell({
    title: "Activate Pro | ytboob.net",
    description: "Activate your ytboob Pro subscription on this device.",
    canonical: `${SITE_ORIGIN}/pro/activate`,
    noindex: true,
    body
  }), { status: 400, headers: htmlHeaders(0) });
}

/* ================================================================ Dead-link verifier */

async function verifyOldestVideos(env, batchSize = 50) {
  const { results } = await env.DB.prepare(
    `SELECT video_id, youtube_url FROM videos WHERE status = 'active' ORDER BY verified_at ASC LIMIT ?`
  ).bind(batchSize).all();

  const now = Math.floor(Date.now() / 1000);
  for (const row of results || []) {
    const oembed = `https://www.youtube.com/oembed?url=${encodeURIComponent(row.youtube_url)}&format=json`;
    try {
      const res = await fetch(oembed);
      if (res.status === 200) {
        await env.DB.prepare(`UPDATE videos SET verified_at = ?, embeddable = 1 WHERE video_id = ?`)
          .bind(now, row.video_id).run();
      } else if (res.status === 401 || res.status === 403) {
        await env.DB.prepare(`UPDATE videos SET verified_at = ?, embeddable = 0 WHERE video_id = ?`)
          .bind(now, row.video_id).run();
      } else if (res.status === 404 || res.status === 400) {
        await env.DB.prepare(`UPDATE videos SET verified_at = ?, status = 'dead' WHERE video_id = ?`)
          .bind(now, row.video_id).run();
      }
    } catch (_) {
      // Skip transient network error until next run
    }
  }
}

/* ================================================================ Sponsors & ads */

async function getSponsor(env, slotKey) {
  const row = await env.DB.prepare(
    `SELECT * FROM sponsors WHERE active = 1 AND slot_key IN (?, 'global_top') ORDER BY CASE WHEN slot_key = ? THEN 0 ELSE 1 END LIMIT 1`
  ).bind(slotKey, slotKey).first();
  return row || null;
}

function renderSponsorBanner(sponsor, isProUser) {
  if (!sponsor || isProUser) return "";
  return `
    <aside class="sponsor-bar" aria-label="Featured Partner">
      <span class="badge">${esc(sponsor.badge_text)}</span>
      <div>
        <strong>${esc(sponsor.brand_name)}:</strong> ${esc(sponsor.headline)}
      </div>
      <a class="btn-secondary" href="${esc(sponsor.target_url)}" target="_blank" rel="noopener sponsored">${esc(sponsor.cta_text)} &nearr;</a>
    </aside>
  `;
}

function renderAdSlot(slotId, isProUser) {
  // Pro members see no ad containers at all. Reserved min-height prevents CLS otherwise.
  if (isProUser) return "";
  return `<div class="ad-slot" data-ad-slot="${esc(slotId)}" aria-label="Advertisement"></div>`;
}

/* ================================================================ Pages */

async function handleHome(request, env) {
  const pro = await isPro(request, env);
  const [{ results: latest }, { results: counts }, sponsor] = await Promise.all([
    env.DB.prepare(`SELECT * FROM videos WHERE status = 'active' ORDER BY created_at DESC LIMIT 24`).all(),
    env.DB.prepare(`SELECT category, COUNT(*) as total FROM videos WHERE status = 'active' GROUP BY category`).all(),
    getSponsor(env, "global_top")
  ]);

  const countMap = Object.fromEntries((counts || []).map((c) => [c.category, c.total]));
  const totalCount = Object.values(countMap).reduce((a, b) => a + b, 0);

  const categoryCards = Object.entries(CATEGORIES).map(([slug, meta]) => `
    <a class="pillar-card" href="/${slug}">
      <strong>${esc(meta.label)}</strong>
      <span>${countMap[slug] || 0} verified entries</span>
    </a>
  `).join("");

  const schema = {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "name": SITE_NAME,
    "url": SITE_ORIGIN,
    "potentialAction": {
      "@type": "SearchAction",
      "target": `${SITE_ORIGIN}/directory?q={search_term_string}`,
      "query-input": "required name=search_term_string"
    }
  };

  const body = `
    <section class="hero">
      <h1>Curated Non-Explicit Films, Documentaries, Artwork, Fashion &amp; Instructional Videos</h1>
      <p>An indexed, dead-link-checked catalog of ${totalCount} policy-compliant educational, artistic, and documentary videos hosted on YouTube.</p>
      <form class="search-bar" action="/directory" method="get">
        <input type="search" name="q" placeholder="Search films, fine-art shoots, documentaries, creators..." aria-label="Search catalog" />
        <button type="submit">Search Catalog</button>
      </form>
      <div class="pillar-grid">${categoryCards}</div>
    </section>
    ${renderSponsorBanner(sponsor, pro)}
    ${renderAdSlot("home-top-native", pro)}
    <section>
      <div class="section-head">
        <h2>Recently Verified Additions</h2>
        <a href="/directory">Browse full directory &rarr;</a>
      </div>
      ${renderVideoGrid(latest || [])}
    </section>
    ${renderAdSlot("home-bottom-native", pro)}
  `;

  return new Response(renderShell({
    title: "ytboob.net — Curated Non-Explicit Films, Documentaries, Art & Fashion Index",
    description: "Explore a curated, verified directory of non-explicit films, documentaries, fine-art photography, fashion runways, and instructional videos on YouTube.",
    canonical: `${SITE_ORIGIN}/`,
    isPro: pro,
    schema,
    body
  }), { headers: htmlHeaders(300) });
}

async function handleDirectory(url, request, env) {
  const pro = await isPro(request, env);
  const q = (url.searchParams.get("q") || "").trim();
  const cat = (url.searchParams.get("category") || "").trim();
  const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10));
  const limit = 36;
  const offset = (page - 1) * limit;

  const where = ["status = 'active'"];
  const binds = [];

  if (cat && CATEGORIES[cat]) {
    where.push("category = ?");
    binds.push(cat);
  }
  if (q) {
    where.push("(title LIKE ? OR author_name LIKE ? OR curator_summary LIKE ?)");
    const like = `%${q}%`;
    binds.push(like, like, like);
  }

  const whereSql = where.join(" AND ");
  const countRow = await env.DB.prepare(`SELECT COUNT(*) as total FROM videos WHERE ${whereSql}`).bind(...binds).first();
  const total = countRow ? countRow.total : 0;

  const { results } = await env.DB.prepare(
    `SELECT * FROM videos WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`
  ).bind(...binds, limit, offset).all();

  const filterPills = [
    `<a class="pill ${!cat ? "active" : ""}" href="/directory${q ? `?q=${encodeURIComponent(q)}` : ""}">All (${total})</a>`,
    ...Object.entries(CATEGORIES).map(([slug, meta]) =>
      `<a class="pill ${cat === slug ? "active" : ""}" href="/directory?category=${slug}${q ? `&q=${encodeURIComponent(q)}` : ""}">${esc(meta.label)}</a>`
    )
  ].join("");

  const breadcrumbs = [
    { name: "Home", url: `${SITE_ORIGIN}/` },
    { name: "Directory", url: `${SITE_ORIGIN}/directory` }
  ];

  const body = `
    ${renderBreadcrumbs(breadcrumbs)}
    <section class="hero">
      <h1>Master Video Directory</h1>
      <p>Every listing in the directory is screened for non-explicit artistic, documentary, fashion, or educational value and periodically verified against YouTube availability.</p>
      <form class="search-bar" action="/directory" method="get">
        ${cat ? `<input type="hidden" name="category" value="${esc(cat)}" />` : ""}
        <input type="search" name="q" value="${esc(q)}" placeholder="Filter by keyword or creator..." aria-label="Filter directory" />
        <button type="submit">Filter</button>
      </form>
      <div class="pill-row">${filterPills}</div>
    </section>
    ${renderAdSlot("directory-top-native", pro)}
    ${renderVideoGrid(results || [])}
    ${renderPagination("/directory", page, Math.ceil(total / limit), { q, category: cat })}
  `;

  return new Response(renderShell({
    title: "Directory — Searchable Curated Video Index | ytboob.net",
    description: "Search and filter verified non-explicit films, documentaries, fine-art photography, fashion shows, and instructional videos.",
    canonical: `${SITE_ORIGIN}/directory`,
    noindex: Boolean(q || cat || page > 1),
    isPro: pro,
    schema: buildBreadcrumbSchema(breadcrumbs),
    body
  }), { headers: htmlHeaders(300) });
}

async function handleCategory(catSlug, url, request, env) {
  const pro = await isPro(request, env);
  const meta = CATEGORIES[catSlug];
  const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10));
  const limit = 36;
  const offset = (page - 1) * limit;

  const [countRow, { results }, sponsor] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) as total FROM videos WHERE status = 'active' AND category = ?`).bind(catSlug).first(),
    env.DB.prepare(`SELECT * FROM videos WHERE status = 'active' AND category = ? ORDER BY created_at DESC LIMIT ? OFFSET ?`).bind(catSlug, limit, offset).all(),
    getSponsor(env, catSlug)
  ]);

  const total = countRow ? countRow.total : 0;
  const breadcrumbs = [
    { name: "Home", url: `${SITE_ORIGIN}/` },
    { name: "Directory", url: `${SITE_ORIGIN}/directory` },
    { name: meta.label, url: `${SITE_ORIGIN}/${catSlug}` }
  ];

  const schema = [
    buildBreadcrumbSchema(breadcrumbs),
    {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      "name": meta.label,
      "description": meta.description,
      "url": `${SITE_ORIGIN}/${catSlug}`
    }
  ];

  const body = `
    ${renderBreadcrumbs(breadcrumbs)}
    <section class="hero">
      <h1>${esc(meta.label)}</h1>
      <p>${esc(meta.intro)}</p>
    </section>
    ${renderSponsorBanner(sponsor, pro)}
    ${renderAdSlot(`cat-${catSlug}-top`, pro)}
    ${renderVideoGrid(results || [])}
    ${renderPagination(`/${catSlug}`, page, Math.ceil(total / limit))}
  `;

  return new Response(renderShell({
    title: meta.title,
    description: meta.description,
    canonical: `${SITE_ORIGIN}/${catSlug}`,
    noindex: page > 1,
    isPro: pro,
    schema,
    body
  }), { headers: htmlHeaders(300) });
}

async function handleWatch(slug, request, env) {
  const pro = await isPro(request, env);
  const video = await env.DB.prepare(
    `SELECT * FROM videos WHERE slug = ? AND status = 'active' LIMIT 1`
  ).bind(slug).first();

  if (!video) {
    return new Response("Video not found", { status: 404 });
  }

  // Non-blocking internal view counter increment
  env.DB.prepare(`UPDATE videos SET views_internal = views_internal + 1 WHERE video_id = ?`)
    .bind(video.video_id).run();

  const [{ results: related }, sponsor] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM videos WHERE status = 'active' AND category = ? AND video_id != ? ORDER BY created_at DESC LIMIT 8`
    ).bind(video.category, video.video_id).all(),
    getSponsor(env, video.category)
  ]);

  const catMeta = CATEGORIES[video.category] || { label: video.category };
  const breadcrumbs = [
    { name: "Home", url: `${SITE_ORIGIN}/` },
    { name: catMeta.label, url: `${SITE_ORIGIN}/${video.category}` },
    { name: video.title, url: `${SITE_ORIGIN}/watch/${video.slug}` }
  ];

  const schema = [
    buildBreadcrumbSchema(breadcrumbs),
    {
      "@context": "https://schema.org",
      "@type": "VideoObject",
      "name": video.title,
      "description": video.curator_summary,
      "thumbnailUrl": [video.thumbnail_url],
      "uploadDate": new Date(video.created_at * 1000).toISOString(),
      "embedUrl": `https://www.youtube-nocookie.com/embed/${video.video_id}`,
      "contentUrl": video.youtube_url
    }
  ];

  const playerHtml = video.embeddable
    ? `<div class="player-frame">
         <iframe src="https://www.youtube-nocookie.com/embed/${esc(video.video_id)}?rel=0"
                 title="${esc(video.title)}"
                 loading="lazy"
                 allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                 allowfullscreen></iframe>
       </div>`
    : `<div class="external-launch">
         <img src="${esc(video.thumbnail_url)}" alt="${esc(video.title)}" width="480" height="360" />
         <p>This video is age-restricted or embed-disabled by the uploader on YouTube.</p>
         <a class="btn-primary" href="${esc(video.youtube_url)}" target="_blank" rel="noopener noreferrer nofollow">Watch Directly on YouTube &nearr;</a>
       </div>`;

  const body = `
    ${renderBreadcrumbs(breadcrumbs)}
    <article class="watch-layout">
      <div class="watch-main">
        ${playerHtml}
        <h1>${esc(video.title)}</h1>
        <div class="meta-bar">
          <span>Creator: <a href="/creator/${esc(video.author_handle)}">${esc(video.author_name)}</a></span>
          <span>Category: <a href="/${esc(video.category)}">${esc(catMeta.label)}</a></span>
          <a href="${esc(video.youtube_url)}" target="_blank" rel="noopener noreferrer nofollow">Source on YouTube &nearr;</a>
        </div>
        <p class="curator-note">${esc(video.curator_summary)}</p>
        ${renderSponsorBanner(sponsor, pro)}
        ${renderAdSlot("watch-below-player", pro)}
      </div>
      <aside class="watch-sidebar">
        ${renderAdSlot("watch-sidebar-rect", pro)}
        ${pro ? "" : `
        <div class="card">
          <h3>Upgrade to ytboob Pro</h3>
          <p>Zero ads, saved watchlists, and instant archive alerts.</p>
          <a class="btn-primary" href="/pro">Go Ad-Free &rarr;</a>
        </div>`}
      </aside>
    </article>
    <section>
      <h2>More in ${esc(catMeta.label)}</h2>
      ${renderVideoGrid(related || [])}
    </section>
  `;

  return new Response(renderShell({
    title: `${video.title} — ${catMeta.label} | ytboob.net`,
    description: video.curator_summary,
    canonical: `${SITE_ORIGIN}/watch/${video.slug}`,
    isPro: pro,
    schema,
    body
  }), { headers: htmlHeaders(600) });
}

async function handleCreator(handle, request, env) {
  const pro = await isPro(request, env);
  const { results } = await env.DB.prepare(
    `SELECT * FROM videos WHERE status = 'active' AND author_handle = ? ORDER BY created_at DESC LIMIT 60`
  ).bind(handle).all();

  if (!results || results.length === 0) {
    return new Response("Creator not found", { status: 404 });
  }

  const creatorName = results[0].author_name;
  const authorUrl = results[0].author_url;
  const breadcrumbs = [
    { name: "Home", url: `${SITE_ORIGIN}/` },
    { name: "Directory", url: `${SITE_ORIGIN}/directory` },
    { name: creatorName, url: `${SITE_ORIGIN}/creator/${handle}` }
  ];

  const body = `
    ${renderBreadcrumbs(breadcrumbs)}
    <section class="hero">
      <h1>${esc(creatorName)} — Curated Archive</h1>
      <p>${results.length} verified entries indexed from ${esc(creatorName)}.</p>
      ${authorUrl ? `<p><a href="${esc(authorUrl)}" target="_blank" rel="noopener noreferrer nofollow">Official YouTube Channel &nearr;</a></p>` : ""}
    </section>
    ${renderAdSlot("creator-top", pro)}
    ${renderVideoGrid(results)}
  `;

  return new Response(renderShell({
    title: `${creatorName} — Curated Videos & Archive | ytboob.net`,
    description: `Browse ${results.length} curated, verified videos from ${creatorName} on ytboob.net.`,
    canonical: `${SITE_ORIGIN}/creator/${handle}`,
    isPro: pro,
    schema: buildBreadcrumbSchema(breadcrumbs),
    body
  }), { headers: htmlHeaders(600) });
}

async function handleSitemap(env) {
  const [{ results: videos }, { results: creators }] = await Promise.all([
    env.DB.prepare(`SELECT slug, verified_at FROM videos WHERE status = 'active' ORDER BY created_at DESC LIMIT 5000`).all(),
    env.DB.prepare(`SELECT DISTINCT author_handle, MAX(verified_at) as lastmod FROM videos WHERE status = 'active' GROUP BY author_handle`).all()
  ]);

  const staticUrls = ["/", "/directory", "/pro", ...Object.keys(CATEGORIES).map((c) => `/${c}`)];
  const xmlParts = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`
  ];

  for (const path of staticUrls) {
    xmlParts.push(`<url><loc>${SITE_ORIGIN}${path}</loc><changefreq>daily</changefreq></url>`);
  }
  for (const v of videos || []) {
    const lastmod = new Date((v.verified_at || 1797000000) * 1000).toISOString().split("T")[0];
    xmlParts.push(`<url><loc>${SITE_ORIGIN}/watch/${esc(v.slug)}</loc><lastmod>${lastmod}</lastmod></url>`);
  }
  for (const c of creators || []) {
    const lastmod = new Date((c.lastmod || 1797000000) * 1000).toISOString().split("T")[0];
    xmlParts.push(`<url><loc>${SITE_ORIGIN}/creator/${esc(c.author_handle)}</loc><lastmod>${lastmod}</lastmod></url>`);
  }

  xmlParts.push(`</urlset>`);
  return new Response(xmlParts.join(""), {
    headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" }
  });
}

/* ================================================================ Rendering */

function renderVideoGrid(videos) {
  if (!videos.length) {
    return `<p class="empty">No matching verified videos found.</p>`;
  }
  return `<div class="video-grid">${videos.map((v) => {
    const catLabel = (CATEGORIES[v.category] || {}).label || v.category;
    return `
      <article class="video-card">
        <a class="thumb-link" href="/watch/${esc(v.slug)}">
          <img src="${esc(v.thumbnail_url)}" alt="${esc(v.title)}" width="320" height="180" loading="lazy" decoding="async" />
        </a>
        <div class="card-body">
          <div class="card-meta">
            <a class="tag" href="/${esc(v.category)}">${esc(catLabel)}</a>
            <a class="creator" href="/creator/${esc(v.author_handle)}">${esc(v.author_name)}</a>
          </div>
          <h3><a href="/watch/${esc(v.slug)}">${esc(v.title)}</a></h3>
          <p>${esc(v.curator_summary)}</p>
        </div>
      </article>
    `;
  }).join("")}</div>`;
}

function renderBreadcrumbs(items) {
  return `<nav class="breadcrumbs" aria-label="Breadcrumb">${
    items.map((item, i) =>
      i < items.length - 1
        ? `<a href="${esc(item.url)}">${esc(item.name)}</a> &rsaquo; `
        : `<span>${esc(item.name)}</span>`
    ).join("")
  }</nav>`;
}

function buildBreadcrumbSchema(items) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": items.map((item, idx) => ({
      "@type": "ListItem",
      "position": idx + 1,
      "name": item.name,
      "item": item.url
    }))
  };
}

function renderPagination(basePath, page, totalPages, extraParams = {}) {
  if (totalPages <= 1) return "";
  const buildHref = (p) => {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(extraParams)) {
      if (v) params.set(k, v);
    }
    if (p > 1) params.set("page", String(p));
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };
  return `<nav class="pagination" aria-label="Pagination">
    ${page > 1 ? `<a href="${buildHref(page - 1)}">&larr; Previous</a>` : `<span></span>`}
    <span>Page ${page} of ${totalPages}</span>
    ${page < totalPages ? `<a href="${buildHref(page + 1)}">Next &rarr;</a>` : `<span></span>`}
  </nav>`;
}

function renderShell({ title, description, canonical, body, schema = null, noindex = false, isPro: pro = false }) {
  const navLinks = [
    `<a href="/directory">Directory</a>`,
    ...Object.entries(CATEGORIES).map(([slug, meta]) => `<a href="/${slug}">${esc(meta.label)}</a>`),
    pro
      ? `<a class="nav-pro" href="/pro">Pro ✓</a>`
      : `<a class="nav-pro" href="/pro">Pro</a>`
  ].join("");

  const schemaTag = schema
    ? `<script type="application/ld+json">${JSON.stringify(schema)}</script>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <link rel="canonical" href="${esc(canonical)}" />
  ${noindex ? `<meta name="robots" content="noindex, follow" />` : `<meta name="robots" content="index, follow" />`}
  ${schemaTag}
  <style>
    :root{--bg:#0b0d12;--surface:#131722;--border:#23293a;--text:#eef1f7;--muted:#9aa4b8;--accent:#4f8cff}
    *{box-sizing:border-box}
    body{margin:0;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--text);line-height:1.5}
    a{color:var(--accent);text-decoration:none}
    a:hover{text-decoration:underline}
    header{border-bottom:1px solid var(--border);background:var(--surface)}
    .wrap{max-width:1200px;margin:0 auto;padding:0 16px}
    .nav-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:14px 0}
    .brand{font-weight:800;font-size:1.2rem;color:#fff}
    nav[aria-label="Primary"]{display:flex;flex-wrap:wrap;gap:14px;font-size:.95rem}
    .nav-pro{background:var(--accent);color:#fff;padding:3px 10px;border-radius:999px;font-weight:600}
    main{padding:24px 0 48px}
    .hero{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:24px;margin-bottom:20px}
    .hero h1{margin:0 0 8px;font-size:1.65rem;line-height:1.25}
    .hero p{margin:0 0 16px;color:var(--muted)}
    .hero ul{margin:0 0 16px 18px;color:var(--muted)}
    .hero li{margin-bottom:6px}
    .search-bar{display:flex;gap:8px;max-width:640px;margin-bottom:16px}
    .search-bar input{flex:1;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:#0b0d12;color:#fff}
    .search-bar button,.btn-primary{background:var(--accent);color:#fff;border:0;border-radius:8px;padding:10px 16px;font-weight:600;cursor:pointer;display:inline-block}
    .pillar-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}
    .pillar-card{background:#0b0d12;border:1px solid var(--border);border-radius:8px;padding:12px;display:flex;flex-direction:column}
    .pillar-card span{color:var(--muted);font-size:.85rem}
    .video-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:16px}
    .video-card{background:var(--surface);border:1px solid var(--border);border-radius:10px;overflow:hidden;display:flex;flex-direction:column}
    .thumb-link{display:block;aspect-ratio:16/9;background:#000}
    .thumb-link img{width:100%;height:100%;object-fit:cover;display:block}
    .card-body{padding:12px;display:flex;flex-direction:column;gap:6px}
    .card-meta{display:flex;justify-content:space-between;gap:8px;font-size:.8rem;color:var(--muted)}
    .video-card h3{margin:0;font-size:1rem;line-height:1.35}
    .video-card h3 a{color:#fff}
    .video-card p{margin:0;font-size:.88rem;color:var(--muted)}
    .watch-layout{display:grid;grid-template-columns:1fr 300px;gap:20px;margin-bottom:32px}
    @media(max-width:860px){.watch-layout{grid-template-columns:1fr}}
    .player-frame{position:relative;aspect-ratio:16/9;background:#000;border-radius:10px;overflow:hidden;margin-bottom:14px}
    .player-frame iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
    .meta-bar{display:flex;flex-wrap:wrap;gap:16px;font-size:.9rem;color:var(--muted);margin-bottom:12px}
    .curator-note{background:var(--surface);border:1px solid var(--border);padding:14px;border-radius:8px}
    .sponsor-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;background:#161d2e;border:1px solid #2b3c63;padding:12px 16px;border-radius:10px;margin:16px 0}
    .badge{background:#2b3c63;color:#cfe0ff;font-size:.75rem;padding:2px 8px;border-radius:4px;font-weight:700}
    .ad-slot{min-height:90px;margin:16px 0;background:var(--surface);border:1px dashed var(--border);border-radius:8px}
    .pill-row{display:flex;flex-wrap:wrap;gap:8px}
    .pill{padding:6px 12px;border-radius:999px;border:1px solid var(--border);font-size:.85rem;color:var(--text)}
    .pill.active{background:var(--accent);border-color:var(--accent);color:#fff}
    .breadcrumbs{font-size:.85rem;color:var(--muted);margin-bottom:12px}
    .pagination{display:flex;justify-content:space-between;align-items:center;margin-top:24px}
    .card{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:16px;margin-bottom:16px}
    .activate-form input{width:100%;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:#0b0d12;color:#fff;margin:10px 0}
    .form-error{color:#ff9c9c}
    .pro-active{color:#7ee787;font-weight:600}
    footer{border-top:1px solid var(--border);padding:24px 0;color:var(--muted);font-size:.85rem}
  </style>
</head>
<body>
  <header>
    <div class="wrap nav-bar">
      <a class="brand" href="/">${SITE_NAME}</a>
      <nav aria-label="Primary">${navLinks}</nav>
    </div>
  </header>
  <main class="wrap">${body}</main>
  <footer>
    <div class="wrap">
      <p>${SITE_NAME} — Curated index of policy-compliant films, documentaries, fine-art photography, fashion, and instructional videos on YouTube. 18+ viewer discretion advised.</p>
    </div>
  </footer>
</body>
</html>`;
}

function htmlHeaders(maxAge = 300) {
  return {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "private, no-store",
    "vary": "Cookie",
    "x-content-type-options": "nosniff"
  };
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
