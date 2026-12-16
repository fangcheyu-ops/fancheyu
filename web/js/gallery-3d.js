/**
 * GPU-accelerated 3D Photo Gallery Engine
 * Formations:
 *  - 'helix'    : 3D architectural spiral (scrolls smoothly through 10–150+ photos)
 *  - 'sphere'   : 3D Fibonacci globe (spin in full 3D space)
 *  - 'cylinder' : 3D multi-ring museum rotunda
 *
 * Interactions:
 *  - Mouse wheel scrolls/rotates the 3D sculpture with physical inertia
 *  - Pointer drag orbits freely in 3D space
 *  - Clicking any photo opens the flat full-screen PureLightbox
 */

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function calcCardSize(photo, scale = 1) {
  const ratio = photo.width && photo.height ? photo.width / photo.height : 1.5;
  const targetArea = 36500 * scale * scale;
  let w = Math.sqrt(targetArea * ratio);
  let h = w / ratio;
  const maxDim = 275 * scale;
  if (w > maxDim) {
    w = maxDim;
    h = w / ratio;
  }
  if (h > maxDim) {
    h = maxDim;
    w = h * ratio;
  }
  return { width: Math.round(w), height: Math.round(h) };
}

export class Gallery3DView {
  constructor(viewportEl, photos, { onPhotoClick, initialMode = "helix" } = {}) {
    this.viewportEl = viewportEl;
    this.photos = photos || [];
    this.onPhotoClick = onPhotoClick;
    this.mode = initialMode; // 'helix' | 'sphere' | 'cylinder'

    // Physics state
    this.rotY = 0;
    this.rotX = -4;
    this.velY = 0;
    this.velX = 0;
    this.scrollY = 0;
    this.targetScrollY = 0;
    this.maxScrollY = 0;
    this.zoomZ = 0;
    this.targetZoomZ = 0;
    this.parallaxX = 0;
    this.parallaxY = 0;
    this.targetParallaxX = 0;
    this.targetParallaxY = 0;

    // Helix geometry params (recomputed on layout)
    this.helixAngleStep = 28; // deg per card
    this.helixPitchY = 36; // px per card
    this.helixBaseY = 0;

    // Pointer drag detection
    this.isDragging = false;
    this.dragMoved = 0;
    this.lastX = 0;
    this.lastY = 0;
    this.idleFrames = 0;
    this.isHovered = false;
    this.rafId = null;

    this.cards = [];
    this._buildDOM();
    this._bindEvents();
    this.setMode(this.mode, true);
    this._startLoop();
  }

  _buildDOM() {
    this.viewportEl.innerHTML = "";
    this.sceneEl = document.createElement("div");
    this.sceneEl.className = "gallery-3d-scene";

    this.stageEl = document.createElement("div");
    this.stageEl.className = "gallery-3d-stage";
    this.sceneEl.appendChild(this.stageEl);
    this.viewportEl.appendChild(this.sceneEl);

    const frag = document.createDocumentFragment();
    this.photos.forEach((photo, idx) => {
      const card = document.createElement("div");
      card.className = "card-3d";
      card.dataset.index = String(idx);

      const inner = document.createElement("div");
      inner.className = "card-3d-inner";
      if (photo.lqip) {
        inner.style.backgroundImage = `url("${photo.lqip}")`;
      }

      const img = document.createElement("img");
      img.src = photo.url_thumb;
      img.loading = idx < 18 ? "eager" : "lazy";
      img.decoding = "async";
      img.draggable = false;
      img.alt = photo.location_name || "";
      img.addEventListener("load", () => img.classList.add("loaded"));
      if (img.complete) img.classList.add("loaded");

      const glare = document.createElement("div");
      glare.className = "album-apple-glare";

      const droplet = document.createElement("div");
      droplet.className = "album-droplet-lens";

      inner.appendChild(img);
      inner.appendChild(glare);
      inner.appendChild(droplet);
      card.appendChild(inner);

      // Smooth cursor-sized 28px liquid droplet tracking over each 3D card (pointer mouse only)
      card.addEventListener("pointermove", (e) => {
        if (this.isDragging || e.pointerType === "touch") return;
        const r = inner.getBoundingClientRect();
        if (!r.width || !r.height) return;
        const lx = Math.max(6, Math.min(94, ((e.clientX - r.left) / r.width) * 100));
        const ly = Math.max(6, Math.min(94, ((e.clientY - r.top) / r.height) * 100));
        inner.style.setProperty("--lx", `${lx.toFixed(1)}%`);
        inner.style.setProperty("--ly", `${ly.toFixed(1)}%`);
        inner.style.setProperty("--gx", `${lx.toFixed(1)}%`);
        inner.style.setProperty("--gy", `${ly.toFixed(1)}%`);
      });

      // Click opens flat enlarged Lightbox (only if user didn't drag)
      card.addEventListener("click", (e) => {
        if (this.dragMoved > 7) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (this.onPhotoClick) {
          this.onPhotoClick(idx);
        }
      });

      this.cards.push({ el: card, photo, idx });
      frag.appendChild(card);
    });

    this.stageEl.appendChild(frag);
  }

  setMode(mode, instant = false) {
    this.mode = mode;
    const n = this.photos.length;
    if (!n) return;

    const vw = this.viewportEl.clientWidth || window.innerWidth;
    const isNarrow = vw < 540;
    const isMobile = vw < 768;
    const sizeScale = isNarrow
      ? clamp(vw / 640, 0.52, 0.65)
      : isMobile
        ? 0.72
        : vw < 1100
          ? 0.86
          : 1.0;

    if (instant) {
      this.stageEl.classList.add("no-morph");
    } else {
      this.stageEl.classList.remove("no-morph");
    }

    if (mode === "helix") {
      const radius = isNarrow
        ? clamp(vw * 0.50, 180, 225)
        : isMobile
          ? 340
          : clamp(vw * 0.44, 520, 740);
      this.helixAngleStep = isNarrow ? 36 : isMobile ? 34 : 28;
      this.helixPitchY = isNarrow ? 30 : isMobile ? 34 : 38;
      this.helixBaseY = isNarrow ? -165 : 0;
      this.maxScrollY = Math.max(0, (n - 1) * this.helixPitchY);

      this.cards.forEach(({ el, photo, idx }) => {
        const { width, height } = calcCardSize(photo, sizeScale);
        el.style.width = `${width}px`;
        el.style.height = `${height}px`;
        el.style.marginLeft = `${-width / 2}px`;
        el.style.marginTop = `${-height / 2}px`;

        const angle = idx * this.helixAngleStep;
        const y = idx * this.helixPitchY;
        el.style.transform = `rotateY(${angle}deg) translateY(${y}px) translateZ(${radius}px)`;
      });

      this.targetScrollY = clamp(this.targetScrollY, 0, this.maxScrollY);
      this.scrollY = instant ? this.targetScrollY : this.scrollY;
      this.rotX = -4;
      this.targetZoomZ = isNarrow ? -260 : isMobile ? -190 : -110;
    } else if (mode === "sphere") {
      const radius = isNarrow
        ? clamp(Math.sqrt(n) * 33, 205, 305)
        : isMobile
          ? clamp(Math.sqrt(n) * 44, 290, 440)
          : clamp(Math.sqrt(n) * 66, 440, 680);
      const goldenAngle = Math.PI * (3 - Math.sqrt(5));
      const sphereScale = sizeScale * (n > 65 ? 0.78 : 0.9);

      this.cards.forEach(({ el, photo, idx }) => {
        const { width, height } = calcCardSize(photo, sphereScale);
        el.style.width = `${width}px`;
        el.style.height = `${height}px`;
        el.style.marginLeft = `${-width / 2}px`;
        el.style.marginTop = `${-height / 2}px`;

        const yNorm = n === 1 ? 0 : 1 - ((2 * idx + 1) / n);
        const latDeg = (Math.asin(clamp(yNorm, -0.96, 0.96)) * 180) / Math.PI;
        const lonDeg = ((goldenAngle * idx) * 180) / Math.PI;
        el.style.transform = `rotateY(${lonDeg}deg) rotateX(${latDeg}deg) translateZ(${radius}px)`;
      });

      this.maxScrollY = 0;
      this.targetScrollY = 0;
      this.scrollY = 0;
      this.rotX = -8;
      this.targetZoomZ = isNarrow ? -350 : isMobile ? -300 : -220;
    } else if (mode === "cylinder") {
      // Multi-row museum cylinder so even 90+ photos never overlap
      const perRing = isNarrow ? 8 : isMobile ? 10 : clamp(Math.min(n, 16), 8, 18);
      const rows = Math.ceil(n / perRing);
      const cylScale = sizeScale * (rows > 3 ? 0.78 : 0.92);
      const radius = isNarrow
        ? clamp(vw * 0.68, 240, 320)
        : isMobile
          ? 380
          : clamp(perRing * 46, 540, 820);
      const rowGap = isNarrow ? 155 : isMobile ? 210 : 255 * (rows > 3 ? 0.84 : 1);
      const totalH = (rows - 1) * rowGap;
      this.maxScrollY = totalH;

      this.cards.forEach(({ el, photo, idx }) => {
        const { width, height } = calcCardSize(photo, cylScale);
        el.style.width = `${width}px`;
        el.style.height = `${height}px`;
        el.style.marginLeft = `${-width / 2}px`;
        el.style.marginTop = `${-height / 2}px`;

        const row = Math.floor(idx / perRing);
        const col = idx % perRing;
        const rowCount = Math.min(perRing, n - row * perRing);
        const angle = (col / rowCount) * 360 + (row % 2 === 1 ? 180 / rowCount : 0);
        const y = row * rowGap - totalH / 2;
        el.style.transform = `rotateY(${angle}deg) translateY(${y}px) translateZ(${radius}px)`;
      });

      this.targetScrollY = 0;
      this.scrollY = 0;
      this.rotX = -3;
      this.targetZoomZ = isNarrow ? -290 : isMobile ? -240 : -150;
    }

    if (instant) {
      this.zoomZ = this.targetZoomZ;
      requestAnimationFrame(() => this.stageEl.classList.remove("no-morph"));
    }
  }

  resetView() {
    this.targetScrollY = 0;
    this.rotY = 0;
    this.rotX = this.mode === "sphere" ? -8 : -4;
    this.velY = 0;
    this.velX = 0;
  }

  _bindEvents() {
    // 1. Mouse wheel drives smooth 3D rotation & spiral traversal
    this._onWheel = (e) => {
      // Allow normal scroll when lightbox is open
      if (document.getElementById("lightbox")?.classList.contains("open")) return;
      e.preventDefault();
      this.idleFrames = 0;

      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (e.ctrlKey) {
        this.targetZoomZ = clamp(this.targetZoomZ - delta * 0.6, -700, 180);
        return;
      }

      if (this.mode === "helix") {
        // Halved scroll speed for calm, gallery-paced traversal
        const stepPx = delta * 0.24;
        this.targetScrollY = clamp(this.targetScrollY + stepPx, 0, this.maxScrollY);
        this.velY -= delta * 0.009;
      } else if (this.mode === "sphere") {
        this.velY -= delta * 0.021;
        this.velX += (e.deltaX || 0) * 0.0075;
      } else if (this.mode === "cylinder") {
        this.velY -= delta * 0.022;
        if (this.maxScrollY > 0) {
          this.targetScrollY = clamp(
            this.targetScrollY + delta * 0.07,
            -this.maxScrollY * 0.55,
            this.maxScrollY * 0.55
          );
        }
      }
    };

    // 2. Pointer drag to orbit freely
    this._onPointerDown = (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      this.isDragging = true;
      this.dragMoved = 0;
      this.idleFrames = 0;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.velX = 0;
      this.velY = 0;
      this.viewportEl.classList.add("dragging");
    };

    this._onPointerMove = (e) => {
      if (e.pointerType !== "touch") {
        const rect = this.viewportEl.getBoundingClientRect();
        if (rect.width && rect.height) {
          const nx = (e.clientX - rect.left) / rect.width - 0.5;
          const ny = (e.clientY - rect.top) / rect.height - 0.5;
          this.targetParallaxX = nx * 5.5;
          this.targetParallaxY = -ny * 4.5;
        }
      }

      if (!this.isDragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.dragMoved += Math.hypot(dx, dy);

      if (this.mode === "helix") {
        this.rotY += dx * 0.24;
        this.velY = dx * 0.16;
        this.targetScrollY = clamp(this.targetScrollY - dy * 1.15, 0, this.maxScrollY);
        this.rotX = clamp(this.rotX - dy * 0.05, -24, 18);
      } else if (this.mode === "sphere") {
        this.rotY += dx * 0.28;
        this.rotX = clamp(this.rotX - dy * 0.24, -68, 68);
        this.velY = dx * 0.22;
        this.velX = -dy * 0.16;
      } else {
        this.rotY += dx * 0.26;
        this.velY = dx * 0.2;
        if (this.maxScrollY > 0) {
          this.targetScrollY = clamp(
            this.targetScrollY - dy * 0.9,
            -this.maxScrollY * 0.55,
            this.maxScrollY * 0.55
          );
        }
      }
    };

    this._onPointerUp = () => {
      if (!this.isDragging) return;
      this.isDragging = false;
      this.viewportEl.classList.remove("dragging");
      // Reset dragMoved shortly after click event fires
      setTimeout(() => {
        this.dragMoved = 0;
      }, 60);
    };

    this._onMouseEnter = () => {
      this.isHovered = true;
    };
    this._onMouseLeave = () => {
      this.isHovered = false;
      this.targetParallaxX = 0;
      this.targetParallaxY = 0;
    };

    this._onResize = () => {
      clearTimeout(this._resizeTimer);
      this._resizeTimer = setTimeout(() => this.setMode(this.mode, true), 120);
    };

    this.viewportEl.addEventListener("wheel", this._onWheel, { passive: false });
    this.viewportEl.addEventListener("pointerdown", this._onPointerDown);
    window.addEventListener("pointermove", this._onPointerMove);
    window.addEventListener("pointerup", this._onPointerUp);
    this.viewportEl.addEventListener("mouseenter", this._onMouseEnter);
    this.viewportEl.addEventListener("mouseleave", this._onMouseLeave);
    window.addEventListener("resize", this._onResize);
  }

  _startLoop() {
    // Pace smoothly at 60fps even on 120Hz/144Hz monitors
    const FRAME_INTERVAL = 1000 / 60;
    let lastFrameTime = 0;

    const tick = (now) => {
      this.rafId = requestAnimationFrame(tick);

      if (lastFrameTime && now - lastFrameTime < FRAME_INTERVAL - 1.5) {
        return;
      }
      lastFrameTime = now;

      // Smooth spring damping
      if (!this.isDragging) {
        this.rotY += this.velY;
        this.velY *= 0.91;
        if (Math.abs(this.velY) < 0.004) this.velY = 0;

        if (this.mode === "sphere") {
          this.rotX = clamp(this.rotX + this.velX, -68, 68);
          this.velX *= 0.91;
          if (Math.abs(this.velX) < 0.004) this.velX = 0;
        }

        // Subtle ambient drift when idle so the 3D sculpture feels alive
        this.idleFrames++;
        if (this.idleFrames > 140 && !this.isHovered && Math.abs(this.velY) < 0.02) {
          this.rotY -= 0.045;
        }
      }

      const prevScrollY = this.scrollY;
      this.scrollY += (this.targetScrollY - this.scrollY) * 0.085;
      const scrollDelta = this.scrollY - prevScrollY;

      // In helix mode, tie rotation directly to vertical spiral travel
      if (this.mode === "helix" && Math.abs(scrollDelta) > 0.001) {
        const degPerPx = this.helixAngleStep / this.helixPitchY;
        this.rotY -= scrollDelta * degPerPx;
      }

      this.zoomZ += (this.targetZoomZ - this.zoomZ) * 0.1;
      this.parallaxX += (this.targetParallaxX - this.parallaxX) * 0.08;
      this.parallaxY += (this.targetParallaxY - this.parallaxY) * 0.08;

      const finalRotX = this.rotX + this.parallaxY;
      const finalRotY = this.rotY + this.parallaxX;
      const translateY = -this.scrollY + (this.mode === "helix" ? this.helixBaseY : 0);

      this.stageEl.style.transform =
        `translate3d(0, 0, ${this.zoomZ.toFixed(1)}px) ` +
        `rotateX(${finalRotX.toFixed(2)}deg) ` +
        `rotateY(${finalRotY.toFixed(2)}deg) ` +
        `translate3d(0, ${translateY.toFixed(1)}px, 0)`;
    };

    this.rafId = requestAnimationFrame(tick);
  }

  destroy() {
    cancelAnimationFrame(this.rafId);
    clearTimeout(this._resizeTimer);
    this.viewportEl.removeEventListener("wheel", this._onWheel);
    this.viewportEl.removeEventListener("pointerdown", this._onPointerDown);
    window.removeEventListener("pointermove", this._onPointerMove);
    window.removeEventListener("pointerup", this._onPointerUp);
    this.viewportEl.removeEventListener("mouseenter", this._onMouseEnter);
    this.viewportEl.removeEventListener("mouseleave", this._onMouseLeave);
    window.removeEventListener("resize", this._onResize);
  }
}
