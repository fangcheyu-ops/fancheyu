/**
 * Apple Style B Liquid Glass Lightbox:
 * - Center enlarged photo encased in Apple Liquid Glass bezel + 28px cursor water droplet
 * - Left & right shrunk prev/next preview cards with delicate liquid-glass frost blur (clickable!)
 * - Ambient photo-color backlight + pure minimal date/location pill
 */
export function formatChineseDate(iso) {
  if (!iso) return "";
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso.slice(0, 10);
  return `${m[1]}年${parseInt(m[2], 10)}月${parseInt(m[3], 10)}日`;
}

export class PureLightbox {
  constructor(showToast) {
    this.showToast = showToast;
    this.el = document.getElementById("lightbox");
    this.ambient = document.getElementById("lb-ambient");
    this.img = document.getElementById("lb-img");
    this.heroGlass = document.getElementById("lb-hero-glass");
    this.heroInner = document.getElementById("lb-hero-inner");
    this.sidePrevBtn = document.getElementById("lb-side-prev");
    this.sideNextBtn = document.getElementById("lb-side-next");
    this.prevImg = document.getElementById("lb-prev-img");
    this.nextImg = document.getElementById("lb-next-img");

    this.caption = document.getElementById("lb-caption");
    this.counter = document.getElementById("lb-counter");
    this.closeBtn = document.getElementById("lb-close");
    this.prevBtn = document.getElementById("lb-prev");
    this.nextBtn = document.getElementById("lb-next");
    this.shareBtn = document.getElementById("lb-share");
    this.zenBtn = document.getElementById("lb-zen");
    this.dockContainer = document.getElementById("lb-dock-container");
    this.dockToggle = document.getElementById("lb-dock-toggle");
    this.stage = document.getElementById("lb-stage");

    this.photos = [];
    this.index = 0;
    this.albumSlug = null;
    this.touchStartX = null;
    this.dockOpen = false;

    this._bindEvents();
  }

  _bindEvents() {
    this.closeBtn.addEventListener("click", () => this.close());
    this.prevBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.prev();
    });
    this.nextBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      this.next();
    });

    this.sidePrevBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.prev();
    });
    this.sideNextBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.next();
    });

    // Click center enlarged photo to toggle zen-mode
    this.heroInner?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.el.classList.toggle("zen-mode");
    });

    // Apple Style B cursor-sized 28px droplet + subtle glass sheen tracking (desktop mouse only)
    this.heroInner?.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch") return;
      const r = this.heroInner.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const nx = (e.clientX - r.left) / r.width;
      const ny = (e.clientY - r.top) / r.height;
      const lx = Math.max(3, Math.min(97, nx * 100));
      const ly = Math.max(3, Math.min(97, ny * 100));
      this.heroInner.style.setProperty("--lx", `${lx.toFixed(1)}%`);
      this.heroInner.style.setProperty("--ly", `${ly.toFixed(1)}%`);
      this.heroInner.style.setProperty("--gx", `${lx.toFixed(1)}%`);
      this.heroInner.style.setProperty("--gy", `${ly.toFixed(1)}%`);
      this.heroInner.style.setProperty("--g-angle", `${(125 + (nx - 0.5) * 32).toFixed(1)}deg`);

      if (this.heroGlass) {
        const rx = -(ny - 0.5) * 4.5;
        const ry = (nx - 0.5) * 5.5;
        this.heroGlass.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg)`;
      }
    });

    this.heroInner?.addEventListener("pointerleave", () => {
      if (this.heroGlass) {
        this.heroGlass.style.transform = "";
      }
    });

    this.stage.addEventListener("click", (e) => {
      if (e.target === this.stage) this.close();
    });

    // iOS 26 GlassEffectContainer morphing action dock toggle
    this.dockToggle?.addEventListener("click", (e) => {
      e.stopPropagation();
      this._setDockOpen(!this.dockOpen);
    });

    this.zenBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this._setDockOpen(false);
      this.el.classList.add("zen-mode");
    });

    this.shareBtn?.addEventListener("click", async (e) => {
      e.stopPropagation();
      const photo = this.photos[this.index];
      if (!photo) return;
      const url = new URL(window.location.href);
      const slug = this.albumSlug || photo.album_slug;
      if (slug) {
        url.pathname = `/albums/${slug}`;
      }
      url.searchParams.set("photo", photo.id);
      try {
        await navigator.clipboard.writeText(url.toString());
        this.showToast("已复制当前照片分享链接");
      } catch {
        this.showToast(url.toString());
      }
    });

    window.addEventListener("keydown", (e) => {
      if (!this.el.classList.contains("open")) return;
      if (e.key === "Escape") this.close();
      else if (e.key === "ArrowLeft") this.prev();
      else if (e.key === "ArrowRight") this.next();
    });

    this.stage.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length === 1) this.touchStartX = e.touches[0].clientX;
      },
      { passive: true }
    );

    this.stage.addEventListener(
      "touchend",
      (e) => {
        if (this.touchStartX === null) return;
        const dx = e.changedTouches[0].clientX - this.touchStartX;
        this.touchStartX = null;
        if (Math.abs(dx) > 48) {
          if (dx > 0) this.prev();
          else this.next();
        }
      },
      { passive: true }
    );
  }

  _setDockOpen(open) {
    this.dockOpen = open;
    this.dockContainer?.classList.toggle("dock-open", open);
    if (this.dockToggle) {
      this.dockToggle.textContent = open ? "收起 ×" : "操作 ⋯";
    }
  }

  open(photos, index = 0, albumSlug = null) {
    this.photos = photos;
    this.index = Math.max(0, Math.min(index, photos.length - 1));
    this.albumSlug = albumSlug;
    this._setDockOpen(false);
    this.el.classList.remove("zen-mode");
    this.el.classList.add("open");
    this.el.setAttribute("aria-hidden", "false");
    document.body.style.overflow = "hidden";
    this._render();
  }

  close() {
    this._setDockOpen(false);
    this.el.classList.remove("open", "zen-mode");
    this.el.setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    if (this.heroGlass) this.heroGlass.style.transform = "";
    const url = new URL(window.location.href);
    if (url.searchParams.has("photo")) {
      url.searchParams.delete("photo");
      history.replaceState({}, "", url.pathname + url.search);
    }
  }

  prev() {
    if (this.photos.length <= 1) return;
    this.index = (this.index - 1 + this.photos.length) % this.photos.length;
    this._render();
  }

  next() {
    if (this.photos.length <= 1) return;
    this.index = (this.index + 1) % this.photos.length;
    this._render();
  }

  _render() {
    const n = this.photos.length;
    const p = this.photos[this.index];
    if (!p) return;

    // Use ultra-lightweight LQIP (~24px) for ambient backlight -> 100x faster GPU blur!
    if (this.ambient) {
      const bgSrc = p.lqip || p.url_thumb || "";
      this.ambient.style.backgroundImage = bgSrc ? `url("${bgSrc}")` : "none";
    }

    // Center enlarged photo
    const isNarrow = window.innerWidth <= 900;
    const fallbackSrc = p.url_medium || p.url_thumb || "";
    const primarySrc = (isNarrow ? p.url_medium : (p.url_large || p.url_medium)) || p.url_thumb || "";
    const thumbSrc = p.url_thumb || fallbackSrc;
    const currentId = p.id;

    if (thumbSrc && this.img.getAttribute("src") !== thumbSrc) {
      this.img.src = thumbSrc;
      this.img.style.opacity = "0.75";
    } else if (!thumbSrc) {
      this.img.style.opacity = "0.25";
    }

    const loadImg = (src, onFail) => {
      if (!src) return;
      const loader = new Image();
      loader.onload = () => {
        if (this.photos[this.index]?.id !== currentId) return;
        this.img.src = src;
        this.img.style.opacity = "1";
      };
      loader.onerror = () => {
        if (this.photos[this.index]?.id !== currentId) return;
        if (onFail) onFail();
      };
      loader.src = src;
    };

    loadImg(primarySrc, () => {
      if (fallbackSrc && fallbackSrc !== primarySrc) {
        loadImg(fallbackSrc, () => {
          if (p.url_thumb && p.url_thumb !== fallbackSrc) {
            this.img.src = p.url_thumb;
          }
          this.img.style.opacity = "1";
        });
      } else {
        this.img.style.opacity = "1";
      }
    });

    // Left & right shrunk liquid-blurred prev/next previews
    const hasNeighbors = n > 1;
    if (this.sidePrevBtn && this.sideNextBtn) {
      this.sidePrevBtn.style.display = hasNeighbors ? "" : "none";
      this.sideNextBtn.style.display = hasNeighbors ? "" : "none";

      if (hasNeighbors) {
        const prevP = this.photos[(this.index - 1 + n) % n];
        const nextP = this.photos[(this.index + 1) % n];
        this.prevImg.src = prevP.url_medium || prevP.url_thumb || "";
        this.nextImg.src = nextP.url_medium || nextP.url_thumb || "";
        // Preload full-size neighbors silently
        const nextPreload = (isNarrow ? nextP.url_medium : (nextP.url_large || nextP.url_medium)) || nextP.url_thumb;
        const prevPreload = (isNarrow ? prevP.url_medium : (prevP.url_large || prevP.url_medium)) || prevP.url_thumb;
        if (nextPreload) new Image().src = nextPreload;
        if (prevPreload) new Image().src = prevPreload;
      }
    }

    const parts = [];
    const dateLabel = formatChineseDate(p.taken_at);
    if (dateLabel) parts.push(dateLabel);
    if (p.location_name) parts.push(p.location_name);
    this.caption.textContent = parts.join("  ·  ");
    this.counter.textContent = `${this.index + 1} / ${n}`;

    this.prevBtn.style.display = hasNeighbors ? "" : "none";
    this.nextBtn.style.display = hasNeighbors ? "" : "none";

    if (window.location.pathname.startsWith("/albums/")) {
      const url = new URL(window.location.href);
      url.searchParams.set("photo", p.id);
      history.replaceState({}, "", url.pathname + url.search);
    }
  }
}
