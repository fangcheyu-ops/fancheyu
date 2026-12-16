/**
 * Cloudflare Pages _worker.js — Zero-cost dynamic API + Hybrid Static/KV Media + Admin Auth
 *
 * Bindings expected on `env`:
 *   - env.ASSETS      : Cloudflare Pages static assets fetcher
 *   - env.DB          : Cloudflare D1 Database (`photo-globe-gallery`)
 *   - env.MEDIA_KV    : Cloudflare Workers KV Namespace (`photo-globe-media`)
 *   - env.ADMIN_PASSWORD : Secret admin password
 *   - env.AUTH_SECRET    : Secret HMAC signing key
 *   - env.SITE_TITLE / env.SITE_SUBTITLE
 */

const COOKIE_NAME = "pg_admin_token";
const COOKIE_TTL_SEC = 60 * 60 * 24 * 30; // 30 days for mobile convenience

const encoder = new TextEncoder();

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function utcNowIso() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function mediaUrl(key) {
  if (!key) return "";
  const clean = String(key).replace(/^\/+/, "");
  return `/media/${clean}`;
}

function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    map[k] = decodeURIComponent(v);
  }
  return map;
}

function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function getHmacKey(secret) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
}

async function signAdminToken(secret) {
  const exp = Math.floor(Date.now() / 1000) + COOKIE_TTL_SEC;
  const key = await getHmacKey(secret);
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(String(exp)));
  return `${exp}.${toHex(sigBuf)}`;
}

async function verifyAdminToken(token, secret) {
  if (!token || !token.includes(".") || !secret) return false;
  const [expStr, sigHex] = token.split(".", 2);
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || Math.floor(Date.now() / 1000) > exp) return false;
  const key = await getHmacKey(secret);
  const expectedBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(expStr));
  return timingSafeEqualStr(toHex(expectedBuf), sigHex);
}

async function isAuthenticated(request, env) {
  const cookies = parseCookies(request.headers.get("Cookie"));
  const token = cookies[COOKIE_NAME];
  const secret = env.AUTH_SECRET || env.ADMIN_PASSWORD || "fallback-secret";
  return verifyAdminToken(token, secret);
}

function buildAuthCookieHeader(value, maxAge, url) {
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return `${COOKIE_NAME}=${encodeURIComponent(value)}; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

function formatPhoto(row, albumRow = null) {
  let lat = row.lat;
  let lng = row.lng;
  let coordSource = row.coord_source || "none";
  let loc = (row.location_name || "").trim();

  if (albumRow) {
    if ((lat === null || lat === undefined || lng === null || lng === undefined) && albumRow.default_lat != null && albumRow.default_lng != null) {
      lat = albumRow.default_lat;
      lng = albumRow.default_lng;
      coordSource = "album_inherited";
    }
    if (!loc) {
      loc = albumRow.location_name || "";
    }
  }

  return {
    id: row.id,
    album_id: row.album_id,
    filename: row.filename,
    taken_at: row.taken_at,
    lat: row.lat,
    lng: row.lng,
    effective_lat: lat,
    effective_lng: lng,
    coord_source: coordSource,
    location_name: loc,
    own_location_name: row.location_name || "",
    width: row.width,
    height: row.height,
    lqip: row.lqip || "",
    url_thumb: mediaUrl(row.key_thumb),
    url_medium: mediaUrl(row.key_medium),
    url_large: mediaUrl(row.key_medium || row.key_large),
    sort_order: row.sort_order,
    is_visible: Boolean(row.is_visible),
  };
}

async function syncFolderSharedGps(db, albumId) {
  const album = await db
    .prepare("SELECT id, location_name, default_lat, default_lng FROM albums WHERE id = ?")
    .bind(albumId)
    .first();
  if (!album) return 0;

  let refLat = album.default_lat;
  let refLng = album.default_lng;

  if (refLat == null || refLng == null) {
    const donor = await db
      .prepare(
        `SELECT lat, lng FROM photos
         WHERE album_id = ? AND lat IS NOT NULL AND lng IS NOT NULL
         ORDER BY CASE coord_source WHEN 'exif' THEN 0 WHEN 'manual' THEN 1 ELSE 2 END, created_at ASC
         LIMIT 1`
      )
      .bind(albumId)
      .first();
    if (!donor) return 0;
    refLat = donor.lat;
    refLng = donor.lng;
    await db
      .prepare("UPDATE albums SET default_lat = ?, default_lng = ?, updated_at = ? WHERE id = ?")
      .bind(refLat, refLng, utcNowIso(), albumId)
      .run();
  }

  const res = await db
    .prepare(
      `UPDATE photos
       SET lat = ?, lng = ?, coord_source = 'folder_shared',
           location_name = CASE WHEN COALESCE(location_name, '') = '' THEN ? ELSE location_name END
       WHERE album_id = ? AND (lat IS NULL OR lng IS NULL OR coord_source = 'folder_shared')`
    )
    .bind(refLat, refLng, album.location_name || "", albumId)
    .run();

  return res.meta?.changes || 0;
}

async function recomputeAlbumStats(db, albumId) {
  const album = await db.prepare("SELECT * FROM albums WHERE id = ?").bind(albumId).first();
  if (!album) return;

  const stats = await db
    .prepare(
      `SELECT MIN(taken_at) AS min_dt, MAX(taken_at) AS max_dt, COUNT(*) AS cnt
       FROM photos
       WHERE album_id = ? AND is_visible = 1 AND taken_at IS NOT NULL`
    )
    .bind(albumId)
    .first();

  let coverId = album.cover_photo_id;
  if (coverId) {
    const valid = await db
      .prepare("SELECT id FROM photos WHERE id = ? AND album_id = ? AND is_visible = 1")
      .bind(coverId, albumId)
      .first();
    if (!valid) coverId = null;
  }
  if (!coverId) {
    const first = await db
      .prepare(
        `SELECT id FROM photos WHERE album_id = ? AND is_visible = 1
         ORDER BY sort_order ASC, taken_at ASC, created_at ASC LIMIT 1`
      )
      .bind(albumId)
      .first();
    coverId = first ? first.id : null;
  }

  const startDate = stats?.min_dt ? String(stats.min_dt).slice(0, 10) : album.start_date;
  const endDate = stats?.max_dt ? String(stats.max_dt).slice(0, 10) : album.end_date;

  await db
    .prepare("UPDATE albums SET cover_photo_id = ?, start_date = ?, end_date = ?, updated_at = ? WHERE id = ?")
    .bind(coverId, startDate, endDate, utcNowIso(), albumId)
    .run();
}

async function listAlbums(db, { region = "", year = "", includeUnpublished = false } = {}) {
  const where = [];
  const params = [];
  if (!includeUnpublished) where.push("a.is_published = 1");
  if (year) {
    where.push("substr(COALESCE(a.start_date, a.created_at), 1, 4) = ?");
    params.push(year);
  }
  if (region) {
    where.push("(a.region = ? OR a.city = ? OR a.country = ? OR a.location_name LIKE ?)");
    params.push(region, region, region, `%${region}%`);
  }
  const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const sql = `
    SELECT
      a.*,
      (SELECT COUNT(*) FROM photos p WHERE p.album_id = a.id AND p.is_visible = 1) AS photo_count,
      (SELECT COUNT(*) FROM photos p WHERE p.album_id = a.id) AS total_photo_count,
      cp.key_thumb AS cover_key_thumb,
      cp.key_medium AS cover_key_medium,
      cp.lqip AS cover_lqip
    FROM albums a
    LEFT JOIN photos cp ON cp.id = a.cover_photo_id
    ${whereClause}
    ORDER BY COALESCE(a.start_date, a.created_at) DESC, a.sort_order DESC
  `;
  const { results } = await db.prepare(sql).bind(...params).all();
  return (results || []).map((d) => ({
    id: d.id,
    slug: d.slug,
    title: d.title,
    description: d.description || "",
    cover_photo_id: d.cover_photo_id,
    cover_url: d.cover_key_medium ? mediaUrl(d.cover_key_medium) : null,
    cover_thumb: d.cover_key_thumb ? mediaUrl(d.cover_key_thumb) : null,
    cover_lqip: d.cover_lqip || "",
    start_date: d.start_date,
    end_date: d.end_date,
    location_name: d.location_name || "",
    country: d.country || "",
    region: d.region || "",
    city: d.city || "",
    default_lat: d.default_lat,
    default_lng: d.default_lng,
    is_published: Boolean(d.is_published),
    photo_count: Number(d.photo_count || 0),
    total_photo_count: Number(d.total_photo_count || 0),
  }));
}

async function getAlbumDetail(db, slug, { includeHidden = false } = {}) {
  const album = await db.prepare("SELECT * FROM albums WHERE slug = ?").bind(slug).first();
  if (!album) return null;

  const visSql = includeHidden ? "" : "AND is_visible = 1";
  const { results: photoRows } = await db
    .prepare(
      `SELECT * FROM photos WHERE album_id = ? ${visSql}
       ORDER BY sort_order ASC, COALESCE(taken_at, created_at) ASC`
    )
    .bind(album.id)
    .all();

  const photos = (photoRows || []).map((r) => formatPhoto(r, album));
  let coverUrl = null;
  const coverPhoto = photos.find((p) => p.id === album.cover_photo_id) || photos[0] || null;
  if (coverPhoto) coverUrl = coverPhoto.url_medium;

  return {
    id: album.id,
    slug: album.slug,
    title: album.title,
    description: album.description || "",
    cover_photo_id: album.cover_photo_id,
    cover_url: coverUrl,
    start_date: album.start_date,
    end_date: album.end_date,
    location_name: album.location_name || "",
    country: album.country || "",
    region: album.region || "",
    city: album.city || "",
    default_lat: album.default_lat,
    default_lng: album.default_lng,
    is_published: Boolean(album.is_published),
    photos,
  };
}

async function getFilterFacets(db) {
  const yearsRes = await db
    .prepare(
      `SELECT DISTINCT substr(COALESCE(start_date, created_at), 1, 4) AS y
       FROM albums WHERE is_published = 1 ORDER BY y DESC`
    )
    .all();
  const regRes = await db
    .prepare(
      `SELECT DISTINCT region FROM albums
       WHERE is_published = 1 AND COALESCE(region, '') != ''
       ORDER BY region ASC`
    )
    .all();
  const counts = await db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM albums WHERE is_published = 1) AS album_count,
        (SELECT COUNT(*) FROM photos p JOIN albums a ON a.id = p.album_id WHERE a.is_published = 1 AND p.is_visible = 1) AS photo_count`
    )
    .first();

  return {
    years: (yearsRes.results || []).map((r) => r.y).filter(Boolean),
    regions: (regRes.results || []).map((r) => r.region).filter(Boolean),
    album_count: Number(counts?.album_count || 0),
    photo_count: Number(counts?.photo_count || 0),
  };
}

async function getMapPoints(db) {
  const { results } = await db
    .prepare(
      `SELECT p.*, a.slug AS album_slug, a.title AS album_title,
              a.location_name AS album_location, a.default_lat, a.default_lng
       FROM photos p
       JOIN albums a ON a.id = p.album_id
       WHERE a.is_published = 1 AND p.is_visible = 1
       ORDER BY COALESCE(p.taken_at, p.created_at) DESC`
    )
    .all();

  const points = [];
  for (const r of results || []) {
    const lat = r.lat != null ? r.lat : r.default_lat;
    const lng = r.lng != null ? r.lng : r.default_lng;
    if (lat == null || lng == null) continue;
    points.push({
      id: r.id,
      album_slug: r.album_slug,
      album_title: r.album_title,
      lat,
      lng,
      coord_source: r.lat != null ? r.coord_source || "exif" : "album_inherited",
      taken_at: r.taken_at,
      location_name: r.location_name || r.album_location || "",
      width: r.width,
      height: r.height,
      lqip: r.lqip || "",
      url_thumb: mediaUrl(r.key_thumb),
      url_medium: mediaUrl(r.key_medium),
      url_large: mediaUrl(r.key_medium || r.key_large),
    });
  }
  return points;
}

async function makeAlbumSlug(title) {
  const asciiPart = String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const randBytes = new Uint8Array(3);
  crypto.getRandomValues(randBytes);
  const suffix = [...randBytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (asciiPart.length >= 3) return `${asciiPart.slice(0, 32)}-${suffix}`;
  return `album-${suffix}`;
}

async function handleMedia(request, env, ctx, url) {
  // 1. Try existing static Pages asset first (verify Content-Type is image/*, since Pages SPA fallback returns index.html with 200!)
  try {
    const staticResp = await env.ASSETS.fetch(request);
    const ct = (staticResp.headers.get("Content-Type") || "").toLowerCase();
    if (staticResp.ok && ct.startsWith("image/")) {
      return staticResp;
    }
  } catch {
    // fall through to medium fallback / KV
  }

  // Fallback for LITE static bundle where 2400px `large/` tier is omitted in favor of 1280px `medium/`
  if (url.pathname.includes("/large/")) {
    try {
      const mediumUrl = new URL(url.pathname.replace("/large/", "/medium/"), url.origin);
      const mediumResp = await env.ASSETS.fetch(new Request(mediumUrl));
      const mct = (mediumResp.headers.get("Content-Type") || "").toLowerCase();
      if (mediumResp.ok && mct.startsWith("image/")) {
        return mediumResp;
      }
    } catch {
      // fall through to KV
    }
  }

  // 2. Serve dynamic mobile-uploaded photos from KV with Cloudflare Edge Cache
  const key = decodeURIComponent(url.pathname.replace(/^\/media\//, ""));
  if (!key || !env.MEDIA_KV) return new Response("Not Found", { status: 404 });

  const cache = caches.default;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  let kvRes = await env.MEDIA_KV.getWithMetadata(key, { type: "arrayBuffer" });
  if ((!kvRes || !kvRes.value) && (key.includes("/large/") || key.startsWith("large/"))) {
    const fallbackKey = key.replace("/large/", "/medium/").replace(/^large\//, "medium/");
    kvRes = await env.MEDIA_KV.getWithMetadata(fallbackKey, { type: "arrayBuffer" });
  }
  if (!kvRes || !kvRes.value) return new Response("Not Found", { status: 404 });

  const resp = new Response(kvRes.value, {
    headers: {
      "Content-Type": kvRes.metadata?.contentType || "image/webp",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
  ctx.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}

async function handleAlbumHtml(request, env, url) {
  const templateResp = await env.ASSETS.fetch(new Request(new URL("/index.html", url)));
  if (!templateResp.ok) return templateResp;

  let htmlText = await templateResp.text();
  const slug = decodeURIComponent(url.pathname.replace(/^\/albums\//, "").replace(/\/$/, ""));
  const siteTitle = env.SITE_TITLE || "PHOTOGLOBE";
  const siteSub = env.SITE_SUBTITLE || "旅行记录";

  let pageTitle = `${siteTitle} · ${siteSub}`;
  let ogDesc = "无法预知某个瞬间的价值 直到ta成为回忆⋯";
  let ogImage = `${url.origin}/assets/hero-alpine-night-v2.webp`;

  if (slug && env.DB) {
    const alb = await env.DB
      .prepare(
        `SELECT a.title, a.description, a.location_name, cp.key_medium
         FROM albums a
         LEFT JOIN photos cp ON cp.id = a.cover_photo_id
         WHERE a.slug = ? AND a.is_published = 1`
      )
      .bind(slug)
      .first();
    if (alb) {
      pageTitle = `${alb.title} · ${siteTitle}`;
      ogDesc = alb.description || alb.location_name || siteSub;
      if (alb.key_medium) ogImage = `${url.origin}${mediaUrl(alb.key_medium)}`;
    }
  }

  htmlText = htmlText
    .replace(/<title>.*?<\/title>/s, `<title>${escapeHtml(pageTitle)}</title>`)
    .replace(/<meta property="og:title" content=".*?" \/>/, `<meta property="og:title" content="${escapeHtml(pageTitle)}" />`)
    .replace(/<meta property="og:description" content=".*?" \/>/, `<meta property="og:description" content="${escapeHtml(ogDesc)}" />`)
    .replace(/<meta property="og:image" content=".*?" \/>/, `<meta property="og:image" content="${escapeHtml(ogImage)}" />`);

  return new Response(htmlText, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method.toUpperCase();

    try {
      // Dynamic media hybrid handler
      if (pathname.startsWith("/media/") && (method === "GET" || method === "HEAD")) {
        return await handleMedia(request, env, ctx, url);
      }

      // Admin HTML page (hidden route; not linked from public index)
      if ((pathname === "/admin" || pathname === "/admin/") && method === "GET") {
        const resp = await env.ASSETS.fetch(new Request(new URL("/admin.html", url)));
        return new Response(resp.body, {
          status: resp.status,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }

      // Dynamic Album OG HTML page (so phone-created albums work on reload/direct URL)
      if (pathname.startsWith("/albums/") && method === "GET") {
        return await handleAlbumHtml(request, env, url);
      }

      // ---------------- Public API ----------------
      if (pathname === "/api/config" && method === "GET") {
        return jsonResponse({
          site_title: env.SITE_TITLE || "PHOTOGLOBE",
          site_subtitle: env.SITE_SUBTITLE || "旅行记录",
          storage_mode: "cloudflare-d1-kv",
        });
      }

      if (pathname === "/api/facets" && method === "GET") {
        return jsonResponse(await getFilterFacets(env.DB));
      }

      if (pathname === "/api/albums" && method === "GET") {
        const region = (url.searchParams.get("region") || "").trim();
        const year = (url.searchParams.get("year") || "").trim();
        return jsonResponse({ albums: await listAlbums(env.DB, { region, year }) });
      }

      if (pathname.startsWith("/api/albums/") && method === "GET") {
        const slug = decodeURIComponent(pathname.slice("/api/albums/".length).replace(/\/$/, ""));
        const detail = await getAlbumDetail(env.DB, slug, { includeHidden: false });
        if (!detail || !detail.is_published) return jsonResponse({ error: "Album not found" }, 404);
        return jsonResponse(detail);
      }

      if (pathname === "/api/map/points" && method === "GET") {
        const points = await getMapPoints(env.DB);
        return jsonResponse({ points, count: points.length });
      }

      if (pathname.startsWith("/api/photos/") && method === "GET") {
        const pid = decodeURIComponent(pathname.slice("/api/photos/".length));
        const row = await env.DB
          .prepare(
            `SELECT p.*, a.slug AS album_slug, a.title AS album_title, a.location_name AS album_location,
                    a.default_lat, a.default_lng, a.is_published
             FROM photos p JOIN albums a ON a.id = p.album_id
             WHERE p.id = ? AND p.is_visible = 1 AND a.is_published = 1`
          )
          .bind(pid)
          .first();
        if (!row) return jsonResponse({ error: "Photo not found" }, 404);
        return jsonResponse(
          formatPhoto(row, {
            location_name: row.album_location,
            default_lat: row.default_lat,
            default_lng: row.default_lng,
          })
        );
      }

      // ---------------- Admin Auth ----------------
      if (pathname === "/api/admin/login" && method === "POST") {
        const body = await request.json().catch(() => ({}));
        const expected = env.ADMIN_PASSWORD || "admin123";
        if (!timingSafeEqualStr(String(body.password || ""), expected)) {
          return jsonResponse({ error: "密码错误" }, 401);
        }
        const secret = env.AUTH_SECRET || expected;
        const token = await signAdminToken(secret);
        return jsonResponse(
          { ok: true },
          200,
          { "Set-Cookie": buildAuthCookieHeader(token, COOKIE_TTL_SEC, url) }
        );
      }

      if (pathname === "/api/admin/logout" && method === "POST") {
        return jsonResponse({ ok: true }, 200, {
          "Set-Cookie": buildAuthCookieHeader("", 0, url),
        });
      }

      if (pathname === "/api/admin/session" && method === "GET") {
        return jsonResponse({ authenticated: await isAuthenticated(request, env) });
      }

      // ---------------- Protected Admin API ----------------
      if (pathname.startsWith("/api/admin/")) {
        if (!(await isAuthenticated(request, env))) {
          return jsonResponse({ error: "Unauthorized" }, 401);
        }

        if (pathname === "/api/admin/albums" && method === "GET") {
          return jsonResponse({ albums: await listAlbums(env.DB, { includeUnpublished: true }) });
        }

        if (pathname === "/api/admin/albums" && method === "POST") {
          const data = await request.json();
          const title = String(data.title || "").trim();
          if (!title) return jsonResponse({ error: "相册标题不能为空" }, 400);
          const slug = String(data.slug || "").trim() || (await makeAlbumSlug(title));
          const now = utcNowIso();
          const id = slug;
          const loc = String(data.location_name || "").trim();
          const reg = String(data.region || "").trim() || title;
          const lat = data.default_lat != null && data.default_lat !== "" ? Number(data.default_lat) : null;
          const lng = data.default_lng != null && data.default_lng !== "" ? Number(data.default_lng) : null;
          const isPub = data.is_published === undefined ? 1 : data.is_published ? 1 : 0;

          await env.DB
            .prepare(
              `INSERT INTO albums (
                id, slug, title, description, start_date, end_date,
                location_name, country, region, city, default_lat, default_lng,
                is_published, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(slug) DO UPDATE SET
                title = excluded.title,
                description = excluded.description,
                location_name = excluded.location_name,
                region = excluded.region,
                default_lat = excluded.default_lat,
                default_lng = excluded.default_lng,
                updated_at = excluded.updated_at`
            )
            .bind(
              id,
              slug,
              title,
              String(data.description || "").trim(),
              data.start_date || null,
              data.end_date || null,
              loc,
              String(data.country || "").trim(),
              reg,
              String(data.city || "").trim(),
              Number.isFinite(lat) ? lat : null,
              Number.isFinite(lng) ? lng : null,
              isPub,
              now,
              now
            )
            .run();

          const album = await env.DB.prepare("SELECT * FROM albums WHERE slug = ?").bind(slug).first();
          return jsonResponse({ album });
        }

        // Upload client-compressed photo: POST /api/admin/albums/:slug/upload-client
        if (pathname.startsWith("/api/admin/albums/") && pathname.endsWith("/upload-client") && method === "POST") {
          const slug = decodeURIComponent(
            pathname.slice("/api/admin/albums/".length, -"/upload-client".length)
          );
          const album = await env.DB.prepare("SELECT * FROM albums WHERE slug = ?").bind(slug).first();
          if (!album) return jsonResponse({ error: "Album not found" }, 404);

          const form = await request.formData();
          const thumbFile = form.get("thumb");
          const mediumFile = form.get("medium");
          const metaRaw = form.get("meta");
          if (!(thumbFile instanceof File) || !(mediumFile instanceof File) || !metaRaw) {
            return jsonResponse({ error: "缺少图片或元数据字段" }, 400);
          }
          const meta = JSON.parse(String(metaRaw));
          const fileHash = String(meta.file_hash || "");
          if (!fileHash) return jsonResponse({ error: "缺少 file_hash" }, 400);

          const dup = await env.DB.prepare("SELECT id FROM photos WHERE file_hash = ?").bind(fileHash).first();
          if (dup) {
            return jsonResponse({ filename: meta.filename || "photo", status: "duplicate" });
          }

          const ext = meta.ext === "jpg" ? "jpg" : "webp";
          const contentType = ext === "jpg" ? "image/jpeg" : "image/webp";
          const photoId = `ph_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
          const base = `${album.slug}/${fileHash.slice(0, 16)}`;
          const keyThumb = `thumb/${base}.${ext}`;
          const keyMedium = `medium/${base}.${ext}`;

          await Promise.all([
            env.MEDIA_KV.put(keyThumb, await thumbFile.arrayBuffer(), { metadata: { contentType } }),
            env.MEDIA_KV.put(keyMedium, await mediumFile.arrayBuffer(), { metadata: { contentType } }),
          ]);

          const lat = meta.lat != null && Number.isFinite(Number(meta.lat)) ? Number(meta.lat) : null;
          const lng = meta.lng != null && Number.isFinite(Number(meta.lng)) ? Number(meta.lng) : null;
          const coordSource = lat != null && lng != null ? meta.coord_source || "exif" : "none";

          await env.DB
            .prepare(
              `INSERT INTO photos (
                id, album_id, filename, file_hash, taken_at, lat, lng, coord_source,
                location_name, width, height, lqip, key_thumb, key_medium, key_large,
                sort_order, is_visible, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?)`
            )
            .bind(
              photoId,
              album.id,
              String(meta.filename || `${photoId}.${ext}`),
              fileHash,
              meta.taken_at || null,
              lat,
              lng,
              coordSource,
              String(meta.location_name || ""),
              Math.max(1, Number(meta.width || 1280)),
              Math.max(1, Number(meta.height || 853)),
              String(meta.lqip || ""),
              keyThumb,
              keyMedium,
              keyMedium,
              utcNowIso()
            )
            .run();

          await syncFolderSharedGps(env.DB, album.id);
          await recomputeAlbumStats(env.DB, album.id);

          const saved = await env.DB.prepare("SELECT * FROM photos WHERE id = ?").bind(photoId).first();
          return jsonResponse({
            filename: meta.filename || photoId,
            status: "uploaded",
            photo: formatPhoto(saved, album),
          });
        }

        if (pathname.startsWith("/api/admin/albums/") && method === "GET") {
          const slug = decodeURIComponent(pathname.slice("/api/admin/albums/".length));
          const detail = await getAlbumDetail(env.DB, slug, { includeHidden: true });
          if (!detail) return jsonResponse({ error: "Album not found" }, 404);
          return jsonResponse(detail);
        }

        if (pathname.startsWith("/api/admin/albums/") && method === "PATCH") {
          const albumId = decodeURIComponent(pathname.slice("/api/admin/albums/".length));
          const data = await request.json();
          const sets = [];
          const params = [];
          const allowed = [
            "title",
            "description",
            "location_name",
            "country",
            "region",
            "city",
            "default_lat",
            "default_lng",
            "cover_photo_id",
            "start_date",
            "end_date",
          ];
          for (const k of allowed) {
            if (Object.prototype.hasOwnProperty.call(data, k)) {
              sets.push(`${k} = ?`);
              params.push(data[k]);
            }
          }
          if (Object.prototype.hasOwnProperty.call(data, "is_published")) {
            sets.push("is_published = ?");
            params.push(data.is_published ? 1 : 0);
          }
          if (sets.length) {
            sets.push("updated_at = ?");
            params.push(utcNowIso());
            params.push(albumId);
            await env.DB.prepare(`UPDATE albums SET ${sets.join(", ")} WHERE id = ?`).bind(...params).run();
            await syncFolderSharedGps(env.DB, albumId);
          }
          const updated = await env.DB.prepare("SELECT * FROM albums WHERE id = ?").bind(albumId).first();
          return jsonResponse({ album: updated });
        }

        if (pathname.startsWith("/api/admin/albums/") && method === "DELETE") {
          const albumId = decodeURIComponent(pathname.slice("/api/admin/albums/".length));
          const { results } = await env.DB
            .prepare("SELECT key_thumb, key_medium, key_large FROM photos WHERE album_id = ?")
            .bind(albumId)
            .all();
          const keys = new Set();
          for (const r of results || []) {
            if (r.key_thumb) keys.add(r.key_thumb);
            if (r.key_medium) keys.add(r.key_medium);
            if (r.key_large) keys.add(r.key_large);
          }
          await Promise.all([...keys].map((k) => env.MEDIA_KV.delete(k).catch(() => {})));
          await env.DB.prepare("DELETE FROM albums WHERE id = ?").bind(albumId).run();
          return jsonResponse({ ok: true });
        }

        if (pathname === "/api/admin/photos/missing-gps" && method === "GET") {
          const { results } = await env.DB
            .prepare(
              `SELECT p.*, a.slug AS album_slug, a.title AS album_title
               FROM photos p JOIN albums a ON a.id = p.album_id
               WHERE (p.lat IS NULL OR p.lng IS NULL)
               ORDER BY COALESCE(p.taken_at, p.created_at) DESC`
            )
            .all();
          return jsonResponse({
            photos: (results || []).map((r) => ({
              ...formatPhoto(r),
              album_slug: r.album_slug,
              album_title: r.album_title,
            })),
          });
        }

        if (pathname === "/api/admin/photos/batch-coords" && method === "POST") {
          const data = await request.json();
          const ids = Array.isArray(data.photo_ids) ? data.photo_ids : [];
          const lat = Number(data.lat);
          const lng = Number(data.lng);
          const loc = String(data.location_name || "").trim();
          if (!ids.length || !Number.isFinite(lat) || !Number.isFinite(lng)) {
            return jsonResponse({ error: "photo_ids, lat and lng required" }, 400);
          }
          const placeholders = ids.map(() => "?").join(", ");
          const res = await env.DB
            .prepare(
              `UPDATE photos
               SET lat = ?, lng = ?, coord_source = 'manual',
                   location_name = CASE WHEN ? != '' THEN ? ELSE location_name END
               WHERE id IN (${placeholders})`
            )
            .bind(lat, lng, loc, loc, ...ids)
            .run();
          return jsonResponse({ updated: res.meta?.changes || ids.length });
        }

        if (pathname.startsWith("/api/admin/photos/") && method === "PATCH") {
          const photoId = decodeURIComponent(pathname.slice("/api/admin/photos/".length));
          const data = await request.json();
          const sets = [];
          const params = [];
          for (const k of ["lat", "lng", "coord_source", "location_name", "taken_at"]) {
            if (Object.prototype.hasOwnProperty.call(data, k)) {
              sets.push(`${k} = ?`);
              params.push(data[k]);
            }
          }
          if (Object.prototype.hasOwnProperty.call(data, "is_visible")) {
            sets.push("is_visible = ?");
            params.push(data.is_visible ? 1 : 0);
          }
          if (sets.length) {
            params.push(photoId);
            await env.DB.prepare(`UPDATE photos SET ${sets.join(", ")} WHERE id = ?`).bind(...params).run();
          }
          const ph = await env.DB.prepare("SELECT * FROM photos WHERE id = ?").bind(photoId).first();
          if (ph) {
            await recomputeAlbumStats(env.DB, ph.album_id);
          }
          return jsonResponse({ ok: true });
        }

        if (pathname.startsWith("/api/admin/photos/") && method === "DELETE") {
          const photoId = decodeURIComponent(pathname.slice("/api/admin/photos/".length));
          const ph = await env.DB.prepare("SELECT * FROM photos WHERE id = ?").bind(photoId).first();
          if (!ph) return jsonResponse({ error: "Photo not found" }, 404);
          const keys = new Set([ph.key_thumb, ph.key_medium, ph.key_large].filter(Boolean));
          await Promise.all([...keys].map((k) => env.MEDIA_KV.delete(k).catch(() => {})));
          await env.DB.prepare("DELETE FROM photos WHERE id = ?").bind(photoId).run();
          await recomputeAlbumStats(env.DB, ph.album_id);
          return jsonResponse({ ok: true });
        }

        return jsonResponse({ error: "Unknown admin route" }, 404);
      }

      // Pass through everything else to Pages static assets
      return env.ASSETS.fetch(request);
    } catch (err) {
      return jsonResponse({ error: err?.message || "Internal Worker Error" }, 500);
    }
  },
};
