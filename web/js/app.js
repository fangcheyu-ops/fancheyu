import { initTheme } from "./theme.js?v=20261213a";
import { renderJustifiedGrid } from "./justified.js?v=20261213a";
import { PureLightbox } from "./lightbox.js?v=20261215a";
import { SatelliteEarthWidget } from "./map-view.js?v=20261213i";
import { Gallery3DView } from "./gallery-3d.js?v=20261213a";
import { Parallax25DEngine } from "./parallax-25d.js?v=20261213f";

const root = document.getElementById("app-root");
const navEarth = document.getElementById("nav-earth");
const navTimeline = document.getElementById("nav-timeline");
const navAtlas = document.getElementById("nav-atlas");
const brandLink = document.getElementById("brand-link");
const toastEl = document.getElementById("toast");

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2200);
}

const lightbox = new PureLightbox(showToast);

const state = {
  facets: { years: [], regions: [], album_count: 0, photo_count: 0 },
  filterYear: "",
  filterRegion: "",
  earthWidget: null,
  gallery3D: null,
  parallax: null,
  timelineCleanups: [],
  albumViewMode: "helix", // 'helix' | 'sphere' | 'cylinder' | 'grid'
  returnScrollY: null,
  returnToTimeline: false,
  hasHomeHistory: false,
  albumsCache: null,
  albumDetailCache: new Map(),
  albumDetailInflight: new Map(),
  routeToken: 0,
};

function formatDateRange(start, end) {
  if (!start) return "";
  const s = start.slice(0, 10).replace(/-/g, ".");
  if (!end || end.slice(0, 10) === start.slice(0, 10)) return s;
  const e = end.slice(0, 10).replace(/-/g, ".");
  if (s.slice(0, 4) === e.slice(0, 4)) return `${s} – ${e.slice(5)}`;
  return `${s} – ${e}`;
}

function formatGpsTag(lat, lng) {
  if (lat == null || lng == null) return "";
  const latStr = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"}`;
  const lngStr = `${Math.abs(lng).toFixed(2)}°${lng >= 0 ? "E" : "W"}`;
  return `${latStr} ${lngStr}`;
}

function buildOrbitalCompassSVG() {
  const cx = 300;
  const cy = 300;
  const ticks = [];
  const labels = [];

  for (let deg = 0; deg < 360; deg += 3) {
    const rad = ((deg - 90) * Math.PI) / 180;
    const isMajor = deg % 30 === 0;
    const isMid = deg % 15 === 0 && !isMajor;
    const rOuter = 236;
    const rInner = isMajor ? 222 : isMid ? 226 : 231;
    const x1 = (cx + Math.cos(rad) * rInner).toFixed(1);
    const y1 = (cy + Math.sin(rad) * rInner).toFixed(1);
    const x2 = (cx + Math.cos(rad) * rOuter).toFixed(1);
    const y2 = (cy + Math.sin(rad) * rOuter).toFixed(1);
    const opacity = isMajor ? "0.78" : isMid ? "0.45" : "0.24";
    const width = isMajor ? "1.3" : "0.8";
    ticks.push(`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="rgba(148,238,252,${opacity})" stroke-width="${width}" />`);

    if (isMajor) {
      const rTxt = 249;
      const tx = (cx + Math.cos(rad) * rTxt).toFixed(1);
      const ty = (cy + Math.sin(rad) * rTxt).toFixed(1);
      const cardinal = { 0: "N", 90: "E", 180: "S", 270: "W" }[deg];
      const text = cardinal || String(deg);
      const fs = cardinal ? "11" : "9";
      const fill = cardinal ? "rgba(165,244,255,0.9)" : "rgba(170,224,242,0.58)";
      labels.push(
        `<text x="${tx}" y="${ty}" fill="${fill}" font-size="${fs}" font-family="ui-monospace,monospace" text-anchor="middle" dominant-baseline="central" transform="rotate(${deg} ${tx} ${ty})">${text}</text>`
      );
    }
  }

  // Intercardinal markers (NE, SE, SW, NW)
  for (const [deg, name] of [[45, "NE"], [135, "SE"], [225, "SW"], [315, "NW"]]) {
    const rad = ((deg - 90) * Math.PI) / 180;
    const tx = (cx + Math.cos(rad) * 268).toFixed(1);
    const ty = (cy + Math.sin(rad) * 268).toFixed(1);
    labels.push(
      `<text x="${tx}" y="${ty}" fill="rgba(150,220,240,0.45)" font-size="8.5" font-family="ui-monospace,monospace" text-anchor="middle" dominant-baseline="central">${name}</text>`
    );
  }

  return `
    <svg class="orbital-compass-svg" data-p25d="compass" viewBox="0 0 600 600" aria-hidden="true">
      <defs>
        <linearGradient id="hudCyanArc" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="rgba(124,242,255,0.8)" />
          <stop offset="50%" stop-color="rgba(124,242,255,0.12)" />
          <stop offset="100%" stop-color="rgba(124,242,255,0.68)" />
        </linearGradient>
      </defs>
      <!-- Outer faint precision orbit -->
      <circle cx="300" cy="300" r="286" fill="none" stroke="rgba(125,232,248,0.16)" stroke-width="1" />
      <circle cx="300" cy="300" r="260" fill="none" stroke="rgba(125,232,248,0.22)" stroke-width="1" stroke-dasharray="2 6" />
      <circle cx="300" cy="300" r="236" fill="none" stroke="url(#hudCyanArc)" stroke-width="1.2" />
      <circle cx="300" cy="300" r="218" fill="none" stroke="rgba(125,232,248,0.26)" stroke-width="1" />

      <!-- Cardinal directional triangles -->
      <polygon points="300,6 295,16 305,16" fill="rgba(124,242,255,0.75)" />
      <polygon points="300,594 295,584 305,584" fill="rgba(124,242,255,0.55)" />
      <polygon points="6,300 16,295 16,305" fill="rgba(124,242,255,0.55)" />
      <polygon points="594,300 584,295 584,305" fill="rgba(124,242,255,0.55)" />

      <!-- Precision tick marks & degree numerals -->
      <g class="compass-dial-group">
        ${ticks.join("")}
        ${labels.join("")}
      </g>
    </svg>
  `;
}

function setActiveNav(which) {
  navEarth?.classList.toggle("active", which === "earth");
  navTimeline?.classList.toggle("active", which === "timeline");
  navAtlas?.classList.toggle("active", which === "atlas");
}

function cleanupViews() {
  if (state.parallax) {
    state.parallax.destroy();
    state.parallax = null;
  }
  if (state.earthWidget) {
    state.earthWidget.destroy();
    state.earthWidget = null;
  }
  if (state.gallery3D) {
    state.gallery3D.destroy();
    state.gallery3D = null;
  }
  if (state.timelineCleanups.length) {
    for (const fn of state.timelineCleanups) fn();
    state.timelineCleanups = [];
  }
}

function attachAppleLiquidCardPhysics(stageEl, frameEl) {
  if (window.matchMedia("(hover: none)").matches) return;
  const st = {
    rx: 0, ry: 0, tx: 0, ty: 0,
    vx: 0, vy: 0,
    scale: 1, tScale: 1,
    gx: 50, gy: 28, tGx: 50, tGy: 28,
    lx: 50, ly: 50, tLx: 50, tLy: 50,
    px: 0, py: 0, tPx: 0, tPy: 0,
    active: false,
  };

  let rafId = null;

  function step() {
    const stiffness = 0.11;
    const damping = 0.78;
    st.vx = (st.vx + (st.tx - st.rx) * stiffness) * damping;
    st.vy = (st.vy + (st.ty - st.ry) * stiffness) * damping;
    st.rx += st.vx;
    st.ry += st.vy;

    st.scale += (st.tScale - st.scale) * 0.12;
    st.gx += (st.tGx - st.gx) * 0.14;
    st.gy += (st.tGy - st.gy) * 0.14;
    st.px += (st.tPx - st.px) * 0.12;
    st.py += (st.tPy - st.py) * 0.12;
    st.lx += (st.tLx - st.lx) * 0.24;
    st.ly += (st.tLy - st.ly) * 0.24;

    frameEl.style.transform = `rotateX(${st.rx.toFixed(2)}deg) rotateY(${st.ry.toFixed(2)}deg) scale(${st.scale.toFixed(4)})`;
    frameEl.style.setProperty("--gx", `${st.gx.toFixed(1)}%`);
    frameEl.style.setProperty("--gy", `${st.gy.toFixed(1)}%`);
    frameEl.style.setProperty("--g-angle", `${(125 + st.ry * 2.2).toFixed(1)}deg`);
    frameEl.style.setProperty("--px", `${st.px.toFixed(1)}px`);
    frameEl.style.setProperty("--py", `${st.py.toFixed(1)}px`);
    frameEl.style.setProperty("--lx", `${st.lx.toFixed(1)}%`);
    frameEl.style.setProperty("--ly", `${st.ly.toFixed(1)}%`);

    const settled =
      !st.active &&
      Math.abs(st.rx) < 0.02 &&
      Math.abs(st.ry) < 0.02 &&
      Math.abs(st.vx) < 0.02 &&
      Math.abs(st.vy) < 0.02 &&
      Math.abs(st.scale - 1) < 0.001;

    if (!settled) {
      rafId = requestAnimationFrame(step);
    } else {
      frameEl.style.transform = "";
      rafId = null;
    }
  }

  function ensureRunning() {
    if (rafId === null) rafId = requestAnimationFrame(step);
  }

  const onMove = (e) => {
    st.active = true;
    const r = stageEl.getBoundingClientRect();
    const nx = (e.clientX - r.left) / r.width - 0.5;
    const ny = (e.clientY - r.top) / r.height - 0.5;
    st.tx = -ny * 16;
    st.ty = nx * 20;
    st.tScale = 1.028;
    st.tGx = (nx + 0.5) * 100;
    st.tGy = (ny + 0.5) * 100;
    st.tPx = -nx * 12;
    st.tPy = -ny * 9;

    const fr = frameEl.getBoundingClientRect();
    st.tLx = Math.max(4, Math.min(96, ((e.clientX - fr.left) / fr.width) * 100));
    st.tLy = Math.max(5, Math.min(95, ((e.clientY - fr.top) / fr.height) * 100));
    ensureRunning();
  };

  const onLeave = () => {
    st.active = false;
    st.tx = 0;
    st.ty = 0;
    st.tScale = 1;
    st.tGx = 50;
    st.tGy = 28;
    st.tPx = 0;
    st.tPy = 0;
    ensureRunning();
  };

  stageEl.addEventListener("pointermove", onMove);
  stageEl.addEventListener("pointerleave", onLeave);

  state.timelineCleanups.push(() => {
    if (rafId !== null) cancelAnimationFrame(rafId);
    stageEl.removeEventListener("pointermove", onMove);
    stageEl.removeEventListener("pointerleave", onLeave);
  });
}

function navigate(path, push = true) {
  if (push && window.location.pathname + window.location.search !== path) {
    history.pushState({}, "", path);
  }
  route();
}

function openAlbumFromHome(slug) {
  state.returnScrollY = window.scrollY || 0;
  state.hasHomeHistory = true;
  navigate(`/albums/${slug}`);
}

function goBackFromAlbum() {
  if (state.hasHomeHistory) {
    state.hasHomeHistory = false;
    history.back();
  } else {
    state.returnToTimeline = true;
    navigate("/");
  }
}

async function getAllAlbums() {
  if (state.albumsCache) return state.albumsCache;
  const resp = await fetch("/api/albums");
  const data = await resp.json();
  state.albumsCache = data.albums || [];
  return state.albumsCache;
}

async function fetchAlbumDetail(slug) {
  if (state.albumDetailCache.has(slug)) {
    return state.albumDetailCache.get(slug);
  }
  if (state.albumDetailInflight.has(slug)) {
    return state.albumDetailInflight.get(slug);
  }
  const promise = (async () => {
    const resp = await fetch(`/api/albums/${encodeURIComponent(slug)}`);
    if (!resp.ok) return null;
    const album = await resp.json();
    state.albumDetailCache.set(slug, album);
    return album;
  })();
  state.albumDetailInflight.set(slug, promise);
  try {
    return await promise;
  } finally {
    state.albumDetailInflight.delete(slug);
  }
}

function prefetchAlbum(slug) {
  if (!slug || state.albumDetailCache.has(slug) || state.albumDetailInflight.has(slug)) {
    return;
  }
  fetchAlbumDetail(slug).catch(() => {});
}

function renderTimelineCardsSync(sectionsEl, allAlbums) {
  if (state.timelineCleanups.length) {
    for (const fn of state.timelineCleanups) fn();
    state.timelineCleanups = [];
  }

  let albums = allAlbums || [];
  if (state.filterRegion) {
    const r = state.filterRegion;
    albums = albums.filter(
      (a) =>
        a.region === r ||
        a.city === r ||
        a.country === r ||
        (a.location_name && a.location_name.includes(r)) ||
        a.title === r
    );
  }

  sectionsEl.innerHTML = "";
  if (!albums.length) {
    sectionsEl.innerHTML = `<div class="empty-state">当前筛选条件下暂无作品</div>`;
    return;
  }

  const grid = document.createElement("div");
  grid.className = "album-grid";

  albums.forEach((alb, idx) => {
    const card = document.createElement("article");
    card.className = "album-card";
    const dateStr = formatDateRange(alb.start_date, alb.end_date);
    const glowBg = alb.cover_url || alb.cover_lqip || "";
    const archiveCode = String(idx + 1).padStart(2, "0");
    const gpsText = formatGpsTag(alb.default_lat, alb.default_lng);

    card.innerHTML = `
      <div class="album-stage-3d">
        <div class="album-ambient-glow" ${glowBg ? `style="background-image:url('${glowBg}')"` : ""}></div>
        <div class="album-liquid-frame">
          <span class="hud-corner tl"></span>
          <span class="hud-corner tr"></span>
          <span class="hud-corner bl"></span>
          <span class="hud-corner br"></span>
          <div class="album-cover-wrap" ${alb.cover_lqip ? `style="background-image:url('${alb.cover_lqip}')"` : ""}>
            ${alb.cover_url ? `<img class="album-cover" src="${alb.cover_url}" loading="lazy" alt="${alb.title}" />` : ""}
            <div class="album-apple-glare"></div>
            <div class="album-droplet-lens"></div>
          </div>
          <div class="album-top-pill">
            <span class="hud-cyan-dot"></span>
            <span>ARCHIVE ${archiveCode}</span>
          </div>
          <div class="album-count-pill">${alb.photo_count} 幅作品</div>
        </div>
      </div>
      <div class="album-hud-footer">
        <div class="album-meta">
          <h3 class="album-title">${alb.title}</h3>
          ${gpsText ? `<span class="album-gps-code">[${gpsText}]</span>` : ""}
        </div>
        <div class="album-sub">
          <span class="album-sub-left">
            <span>${dateStr || "日期未标"}</span>
            ${alb.location_name ? `<span class="dot-sep">·</span><span>${alb.location_name}</span>` : ""}
          </span>
          <span class="album-enter-cta">ENTER 3D →</span>
        </div>
      </div>
    `;
    const img = card.querySelector(".album-cover");
    if (img) {
      if (img.complete) img.classList.add("loaded");
      else img.addEventListener("load", () => img.classList.add("loaded"));
    }
    attachAppleLiquidCardPhysics(
      card.querySelector(".album-stage-3d"),
      card.querySelector(".album-liquid-frame")
    );
    card.addEventListener("pointerenter", () => prefetchAlbum(alb.slug), { passive: true });
    card.addEventListener("pointerdown", () => prefetchAlbum(alb.slug), { passive: true });
    card.addEventListener("click", () => openAlbumFromHome(alb.slug));
    grid.appendChild(card);
  });

  sectionsEl.appendChild(grid);
}

async function renderHome() {
  const token = ++state.routeToken;
  const isReturn = state.returnScrollY !== null || state.returnToTimeline;
  const allAlbums = await getAllAlbums();
  if (token !== state.routeToken) return;

  cleanupViews();
  setActiveNav("earth");

  if (isReturn) {
    root.style.transition = "none";
    root.style.opacity = "0";
  } else {
    root.style.transition = "";
    root.style.opacity = "";
  }

  const archiveCountStr = String(state.facets.album_count || 0).padStart(2, "0");

  root.innerHTML = `
    <section class="hero-cover p25d-hero" id="hero-cover">
      <div class="p25d-stage-bg" aria-hidden="true">
        <div class="p25d-layer p25d-layer-sky" data-p25d="sky"></div>
        <div class="p25d-layer p25d-layer-peaks" data-p25d="peaks"></div>
      </div>

      <div class="hero-hud-grid" data-p25d="grid" aria-hidden="true"></div>
      <canvas id="hero-stardust-canvas" aria-hidden="true"></canvas>

      <div class="p25d-hud-rulers" data-p25d="rulers" aria-hidden="true">
        <div class="p25d-ruler-left">
          <span>ALT 4,820M</span>
          <span>— 4,200</span>
          <span>— 3,600</span>
          <span>— 3,000</span>
          <span>DEPTH 2.5D</span>
        </div>
        <div class="p25d-ruler-right">
          <span>AZM 042°</span>
          <span>+15° —</span>
          <span>00° —</span>
          <span>-15° —</span>
          <span>FOV 24MM</span>
        </div>
      </div>

      <div class="hero-grid">
        <div class="hero-editorial" data-p25d="editorial">
          <div class="hero-kicker">
            <span>PHOTOGLOBE · PERSONAL PORTFOLIO</span>
            <span class="hud-online-pill"><span class="hud-cyan-dot"></span>ONLINE</span>
          </div>
          <div class="hero-coord-code">[43°54'N 125°18'E // ARCHIVE ${archiveCountStr}]</div>

          <h1 class="hero-headline hero-headline-arctic">
            <span class="hero-headline-en">PHOTOGLOBE</span>
            <span class="hero-headline-cn">旅行记录</span>
          </h1>
          <p class="hero-quote">无法预知某个瞬间的价值 直到ta成为回忆⋯</p>
          <p class="hero-tagline">定格瞬息世界，记录光影足迹</p>
          <p class="hero-tagline-en">Capturing the world through light, lens, and time.</p>

          <div class="hero-cta-row">
            <button class="hero-hud-cta lg-interactive" id="hero-explore-btn">
              <span>探索作品</span>
              <span>↓</span>
            </button>
          </div>

          <div class="hero-sys-status">
            <span>+ 01</span>
            <span class="hero-sys-line">SYSTEM: ACTIVE · · ·</span>
          </div>
        </div>

        <div class="hero-orb-column" data-p25d="orb">
          <div class="hero-orb-stage" id="hero-earth-stage">
            <div class="hero-orb-halo"></div>
            ${buildOrbitalCompassSVG()}
            <div class="hero-orb-earth-viewport">
              <div class="hero-orb-map-canvas" id="hero-satellite-map"></div>
            </div>
            <div class="hero-orb-crystal-ring" aria-hidden="true"></div>
          </div>

          <div class="hero-orb-bottom-pill lg-hud-track">
            <span class="hud-cyan-dot"></span>
            <span class="hero-orb-hint-full">3D 卫星地球 · 拖拽转动 · 点击地标看作品</span>
            <span class="hero-orb-hint-short">拖拽旋转</span>
            <div class="hero-orb-controls">
              <button class="hero-orb-ctrl-btn" id="btn-globe-out" type="button" title="缩小">−</button>
              <button class="hero-orb-ctrl-btn" id="btn-globe-in" type="button" title="放大">+</button>
              <button class="hero-reset-globe" id="btn-reset-globe" type="button">重置</button>
            </div>
          </div>
        </div>
      </div>
      <div class="p25d-layer p25d-layer-fg" data-p25d="fg" aria-hidden="true"></div>
      <div class="hero-sunset-bottom-fade"></div>
    </section>

    <div class="page-container timeline-hud-section" id="timeline-anchor">
      <div class="timeline-hud-header">
        <div class="timeline-hud-eyebrow">
          <span class="hud-cyan-dot"></span>
          <span>// EXPEDITION ARCHIVE</span>
        </div>
        <div class="gallery-stats hud-mono-stats">
          ${archiveCountStr} ARCHIVES · ${state.facets.photo_count} FRAMES · STATUS: ACTIVE
        </div>
      </div>

      <div class="filter-bar">
        <div class="filter-groups">
          ${
            state.facets.regions.length
              ? `
            <div class="pill-group lg-hud-track" id="region-pills">
              <button class="pill lg-interactive ${state.filterRegion === "" ? "active" : ""}" data-region="">全部地点</button>
              ${state.facets.regions
                .map(
                  (r) =>
                    `<button class="pill lg-interactive ${state.filterRegion === r ? "active" : ""}" data-region="${r}">${r}</button>`
                )
                .join("")}
            </div>
          `
              : ""
          }
        </div>
        <div class="timeline-sub-hint">点击任意档案进入 3D 空间展廊</div>
      </div>
      <div id="timeline-sections"></div>
    </div>
  `;

  const sectionsEl = root.querySelector("#timeline-sections");
  renderTimelineCardsSync(sectionsEl, allAlbums);

  let targetY = 0;
  if (state.returnScrollY !== null) {
    targetY = state.returnScrollY;
    state.returnScrollY = null;
    window.scrollTo({ top: targetY, behavior: "instant" });
    setActiveNav(targetY > (window.innerHeight || 800) * 0.45 ? "timeline" : "earth");
  } else if (state.returnToTimeline) {
    state.returnToTimeline = false;
    const anchor = root.querySelector("#timeline-anchor");
    targetY = anchor ? Math.max(0, anchor.offsetTop - 56) : 0;
    window.scrollTo({ top: targetY, behavior: "instant" });
    setActiveNav("timeline");
  }

  state.parallax = new Parallax25DEngine(document);
  state.parallax.mount({ instantVisible: isReturn });

  // Mount live 3D Satellite Earth directly inside Hero Cover (defer WebGL init by 2 frames on deep return for zero jank)
  const mapEl = root.querySelector("#hero-satellite-map");
  state.earthWidget = new SatelliteEarthWidget(mapEl, {
    lightbox,
    onOpenAlbum: (slug) => openAlbumFromHome(slug),
  });
  if (isReturn && targetY > 200) {
    requestAnimationFrame(() => requestAnimationFrame(() => state.earthWidget?.mount()));
  } else {
    state.earthWidget.mount();
  }

  if (isReturn) {
    requestAnimationFrame(() => {
      root.style.transition = "opacity 0.18s ease-out";
      root.style.opacity = "1";
    });
  }

  root.querySelector("#btn-globe-in")?.addEventListener("click", (e) => {
    e.stopPropagation();
    state.earthWidget?.zoomIn();
  });
  root.querySelector("#btn-globe-out")?.addEventListener("click", (e) => {
    e.stopPropagation();
    state.earthWidget?.zoomOut();
  });
  root.querySelector("#btn-reset-globe")?.addEventListener("click", (e) => {
    e.stopPropagation();
    state.earthWidget?.resetGlobe();
  });

  root.querySelector("#hero-explore-btn")?.addEventListener("click", () => {
    setActiveNav("timeline");
    root.querySelector("#timeline-anchor")?.scrollIntoView({ behavior: "smooth" });
  });

  root.querySelectorAll("#region-pills .pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.filterRegion = btn.dataset.region || "";
      root.querySelectorAll("#region-pills .pill").forEach((b) =>
        b.classList.toggle("active", (b.dataset.region || "") === state.filterRegion)
      );
      renderTimelineCardsSync(sectionsEl, state.albumsCache || allAlbums);
      state.parallax?.refreshCards({ instantVisible: true });
    });
  });
}

function renderAlbumContent(album) {
  cleanupViews();
  setActiveNav("timeline");
  const dateStr = formatDateRange(album.start_date, album.end_date);
  const metaText = [dateStr, album.location_name, `${album.photos.length} 幅`].filter(Boolean).join(" · ");

  const modeButtonsHtml = `
    <div class="mode-switcher lg-regular" id="album-mode-switcher">
      <button class="mode-btn lg-interactive ${state.albumViewMode === "helix" ? "active" : ""}" data-mode="helix">3D 螺旋</button>
      <button class="mode-btn lg-interactive ${state.albumViewMode === "sphere" ? "active" : ""}" data-mode="sphere">3D 球体</button>
      <button class="mode-btn lg-interactive ${state.albumViewMode === "cylinder" ? "active" : ""}" data-mode="cylinder">3D 环幕</button>
      <button class="mode-btn lg-interactive ${state.albumViewMode === "grid" ? "active" : ""}" data-mode="grid">平面网格</button>
    </div>
  `;

  if (state.albumViewMode !== "grid") {
    root.innerHTML = `
      <div class="album-3d-shell">
        <div class="album-3d-hud-top">
          <div class="hud-title-card lg-regular">
            <button class="back-btn lg-interactive" id="btn-back">← 返回</button>
            <span class="hud-album-name">${album.title}</span>
            <span class="hud-album-meta">${metaText}</span>
          </div>
          <div class="hud-controls">
            ${modeButtonsHtml}
          </div>
        </div>

        <div class="album-3d-viewport" id="album-3d-viewport"></div>

        <div class="album-3d-hud-bottom lg-regular">
          <span class="hud-bottom-full">滚轮慢速推进 · 拖拽自由旋转 · 点击任意照片平面放大</span>
          <span class="hud-bottom-short">滑动旋转 · 点击放大</span>
          <button class="hud-reset-btn lg-prominent lg-interactive" id="btn-reset-3d">重置视角</button>
        </div>
      </div>
    `;

    root.querySelector("#btn-back").addEventListener("click", goBackFromAlbum);

    const viewport = root.querySelector("#album-3d-viewport");
    state.gallery3D = new Gallery3DView(viewport, album.photos, {
      initialMode: state.albumViewMode,
      onPhotoClick: (idx) => lightbox.open(album.photos, idx, album.slug),
    });

    root.querySelector("#btn-reset-3d").addEventListener("click", () => {
      state.gallery3D?.resetView();
    });

    root.querySelectorAll("#album-mode-switcher .mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.dataset.mode;
        if (nextMode === state.albumViewMode) return;
        state.albumViewMode = nextMode;
        if (nextMode === "grid") {
          renderAlbumContent(album);
        } else {
          root.querySelectorAll("#album-mode-switcher .mode-btn").forEach((b) =>
            b.classList.toggle("active", b.dataset.mode === nextMode)
          );
          state.gallery3D?.setMode(nextMode, false);
        }
      });
    });
  } else {
    root.innerHTML = `
      <div class="page-container">
        <div class="album-top-bar">
          <button class="back-btn" id="btn-back">← 返回</button>
          <div class="hud-controls">
            ${modeButtonsHtml}
          </div>
        </div>

        <header class="album-detail-header">
          <h1 class="detail-title">${album.title}</h1>
          <div class="detail-info">${metaText}</div>
          ${album.description ? `<p class="detail-desc">${album.description}</p>` : ""}
        </header>

        <div class="justified-grid" id="photo-grid"></div>
      </div>
    `;

    root.querySelector("#btn-back").addEventListener("click", goBackFromAlbum);

    root.querySelectorAll("#album-mode-switcher .mode-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.dataset.mode;
        if (nextMode === state.albumViewMode) return;
        state.albumViewMode = nextMode;
        renderAlbumContent(album);
      });
    });

    const gridEl = root.querySelector("#photo-grid");
    renderJustifiedGrid(gridEl, album.photos, (idx) => {
      lightbox.open(album.photos, idx, album.slug);
    });
  }
}

async function renderAlbumDetail(slug) {
  const token = ++state.routeToken;
  let album = state.albumDetailCache.get(slug);

  if (!album) {
    // Synchronously unmount the Hero Cover and show dark 3D loading shell before scrolling to 0
    cleanupViews();
    setActiveNav("timeline");
    const cachedMeta = state.albumsCache?.find((a) => a.slug === slug);
    const title = cachedMeta?.title || "正在加载";
    root.style.transition = "none";
    root.style.opacity = "1";
    root.innerHTML = `
      <div class="album-3d-shell">
        <div class="album-3d-hud-top">
          <div class="hud-title-card lg-regular">
            <button class="back-btn lg-interactive" id="btn-back">← 返回</button>
            <span class="hud-album-name">${title}</span>
            <span class="hud-album-meta">加载中...</span>
          </div>
        </div>
        <div class="album-3d-viewport" style="display:flex;align-items:center;justify-content:center;color:rgba(216,240,255,0.75);font-size:13px;">正在进入 3D 相册...</div>
      </div>
    `;
    document.getElementById("btn-back")?.addEventListener("click", goBackFromAlbum);
    window.scrollTo({ top: 0, behavior: "instant" });

    album = await fetchAlbumDetail(slug);
    if (token !== state.routeToken) return;
    if (!album) {
      root.innerHTML = `<div class="page-container"><div class="empty-state">未找到该相册</div></div>`;
      return;
    }
  } else {
    cleanupViews();
    setActiveNav("timeline");
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  if (!album.photos.length) {
    root.style.transition = "none";
    root.style.opacity = "1";
    root.innerHTML = `<div class="page-container"><div class="empty-state">相册内暂无公开照片</div></div>`;
    return;
  }

  root.style.transition = "none";
  root.style.opacity = "0";
  renderAlbumContent(album);
  requestAnimationFrame(() => {
    root.style.transition = "opacity 0.16s ease-out";
    root.style.opacity = "1";
  });

  const photoParam = new URLSearchParams(window.location.search).get("photo");
  if (photoParam) {
    const idx = album.photos.findIndex((p) => p.id === photoParam);
    if (idx >= 0) {
      lightbox.open(album.photos, idx, album.slug);
    }
  }
}

function renderAtlasStudio() {
  cleanupViews();
  setActiveNav("atlas");
  window.scrollTo({ top: 0, behavior: "instant" });
  root.style.transition = "none";
  root.style.opacity = "1";
  root.innerHTML = `
    <section class="atlas-shell-wrap" aria-label="旅行工坊">
      <iframe
        class="atlas-shell-frame"
        src="/atlas-app/index.html"
        title="Photo Atlas 旅行工坊"
        allow="fullscreen"
      ></iframe>
    </section>
  `;
}

function route() {
  const path = window.location.pathname;
  if (path === "/atlas" || path.startsWith("/atlas/")) {
    renderAtlasStudio();
  } else if (path.startsWith("/albums/")) {
    const slug = decodeURIComponent(path.replace("/albums/", "").replace(/\/$/, ""));
    renderAlbumDetail(slug);
  } else {
    renderHome();
  }
}

function initPhotoProtection() {
  let lastWarnAt = 0;
  const warnProtected = () => {
    const now = Date.now();
    if (now - lastWarnAt > 1800) {
      lastWarnAt = now;
      showToast("作品受版权保护，暂不支持保存");
    }
  };

  // Block right-click / mobile long-press context menu
  document.addEventListener(
    "contextmenu",
    (e) => {
      e.preventDefault();
      if (
        e.target.closest(
          ".lightbox, .album-card, .card-3d, .photo-tile, .drawer-thumb, .hero-cover, img"
        )
      ) {
        warnProtected();
      }
    },
    { capture: true }
  );

  // Block image dragging to desktop or new tab
  document.addEventListener(
    "dragstart",
    (e) => {
      if (e.target.tagName === "IMG" || e.target.closest("img, .lb-hero-inner, .card-3d, .photo-tile, .album-card")) {
        e.preventDefault();
      }
    },
    { capture: true }
  );

  // Block Save Page (Ctrl/Cmd+S), Print/PDF (Ctrl/Cmd+P), View Source (Ctrl/Cmd+U)
  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const key = e.key.toLowerCase();
    if (key === "s" || key === "p" || key === "u") {
      e.preventDefault();
      warnProtected();
    }
  });
}

async function bootstrap() {
  if ("scrollRestoration" in history) {
    history.scrollRestoration = "manual";
  }
  initTheme();
  initPhotoProtection();

  try {
    const [cfgRes, facetsRes] = await Promise.all([fetch("/api/config"), fetch("/api/facets")]);
    const cfg = await cfgRes.json();
    state.facets = await facetsRes.json();
    document.getElementById("site-title").textContent = cfg.site_title;
    document.getElementById("site-subtitle").textContent = cfg.site_subtitle;
  } catch {
    // Keep defaults
  }

  navEarth?.addEventListener("click", () => {
    state.returnScrollY = null;
    state.returnToTimeline = false;
    if (window.location.pathname !== "/") {
      navigate("/");
    } else {
      setActiveNav("earth");
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });

  navTimeline?.addEventListener("click", () => {
    state.returnScrollY = null;
    if (window.location.pathname !== "/") {
      state.returnToTimeline = true;
      navigate("/");
    } else {
      setActiveNav("timeline");
      document.getElementById("timeline-anchor")?.scrollIntoView({ behavior: "smooth" });
    }
  });

  navAtlas?.addEventListener("click", () => {
    state.returnScrollY = null;
    state.returnToTimeline = false;
    if (window.location.pathname !== "/atlas") {
      navigate("/atlas");
    } else {
      setActiveNav("atlas");
    }
  });

  brandLink.addEventListener("click", (e) => {
    e.preventDefault();
    state.returnScrollY = null;
    state.returnToTimeline = false;
    state.filterYear = "";
    state.filterRegion = "";
    navigate("/");
    window.scrollTo({ top: 0, behavior: "smooth" });
  });

  window.addEventListener("popstate", () => route());
  route();

  if (
    "serviceWorker" in navigator &&
    (window.location.protocol === "https:" ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1")
  ) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    });
  }
}

bootstrap();
