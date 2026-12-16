/**
 * PhotoGlobe 2.5D Depth Parallax & Ice-Crystal Stardust Engine (60fps GPU-composited)
 *
 * - Hero 3-layer alpine cutout parallax (Sky L0 / Twin Snow Peaks L1 / Floating Editorial & 3D Earth L2 / Foreground Snowy Valley L3)
 * - 360° Orbital Compass clockwise scroll rotation (0 -> 35deg) + 3D Earth depth recession
 * - Lightweight Canvas floating ice-crystal / stardust particles (auto-pauses when hero leaves viewport)
 * - Desktop subtle spring-damped pointer depth parallax (fine pointer only; zero mobile gyroscope prompts)
 * - Timeline dual-speed column stagger (desktop only) + Liquid Glass Parallax-in-Frame (desktop & mobile)
 * - Supports live enable/disable toggle and honors prefers-reduced-motion
 */

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export class Parallax25DEngine {
  constructor(rootEl = document) {
    this.root = rootEl;
    this.enabled = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.isFinePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

    this.heroEl = null;
    this.layers = {};
    this.canvas = null;
    this.ctx = null;
    this.particles = [];
    this.cards = [];

    // Smoothed scroll & pointer state
    this.scrollY = window.scrollY || 0;
    this.smoothScrollY = this.scrollY;
    this.lastScrollY = this.scrollY;
    this.scrollVel = 0;

    this.targetPtrX = 0;
    this.targetPtrY = 0;
    this.ptrX = 0;
    this.ptrY = 0;

    this.heroHeight = window.innerHeight || 800;
    this.viewportH = window.innerHeight || 800;
    this.viewportW = window.innerWidth || 1280;

    this.rafId = null;
    this.lastFrameTime = 0;
    this.revealObserver = null;

    this._onScroll = this._onScroll.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerLeave = this._onPointerLeave.bind(this);
    this._onResize = this._onResize.bind(this);
    this._tick = this._tick.bind(this);
  }

  mount({ instantVisible = false } = {}) {
    this.scrollY = window.scrollY || 0;
    this.smoothScrollY = this.scrollY;
    this.lastScrollY = this.scrollY;

    this.heroEl = this.root.querySelector("#hero-cover");
    if (this.heroEl) {
      this.layers = {
        sky: this.heroEl.querySelector('[data-p25d="sky"]'),
        peaks: this.heroEl.querySelector('[data-p25d="peaks"]'),
        grid: this.heroEl.querySelector('[data-p25d="grid"]'),
        rulers: this.heroEl.querySelector('[data-p25d="rulers"]'),
        editorial: this.heroEl.querySelector('[data-p25d="editorial"]'),
        orb: this.heroEl.querySelector('[data-p25d="orb"]'),
        compass: this.heroEl.querySelector('[data-p25d="compass"]'),
        fg: this.heroEl.querySelector('[data-p25d="fg"]'),
      };
      this.canvas = this.heroEl.querySelector("#hero-stardust-canvas");
      if (this.canvas) {
        this.ctx = this.canvas.getContext("2d");
      }
    }

    this.refreshCards({ instantVisible });
    this._measure();
    this._initParticles();

    window.addEventListener("scroll", this._onScroll, { passive: true });
    window.addEventListener("resize", this._onResize, { passive: true });
    if (this.isFinePointer && this.heroEl) {
      this.heroEl.addEventListener("pointermove", this._onPointerMove, { passive: true });
      this.heroEl.addEventListener("pointerleave", this._onPointerLeave, { passive: true });
    }

    this._applyTransforms();
    this._startLoop();
  }

  refreshCards({ instantVisible = false } = {}) {
    const cardEls = [...this.root.querySelectorAll(".album-card")];
    this.cards = cardEls.map((el, idx) => ({
      el,
      img: el.querySelector(".album-cover"),
      colParity: idx % 2 === 0 ? -1 : 1,
      top: 0,
      height: 300,
    }));

    this.revealObserver?.disconnect();
    if (instantVisible) {
      for (const c of this.cards) {
        c.el.classList.add("p25d-reveal", "p25d-visible");
      }
    } else {
      this.revealObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.classList.add("p25d-visible");
            }
          }
        },
        { threshold: 0.08, rootMargin: "0px 0px -30px 0px" }
      );
      for (const c of this.cards) {
        c.el.classList.add("p25d-reveal");
        this.revealObserver.observe(c.el);
      }
    }
    this._measureCards();
  }

  setEnabled(flag) {
    this.enabled = Boolean(flag);
    if (!this.enabled) {
      this._resetAllStyles();
      if (this.ctx && this.canvas) {
        this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
      }
    } else {
      this._measure();
      this._applyTransforms();
    }
  }

  _resetAllStyles() {
    for (const el of Object.values(this.layers)) {
      if (!el) continue;
      el.style.transform = "";
      el.style.opacity = "";
    }
    for (const c of this.cards) {
      c.el.style.transform = "";
      if (c.img) c.img.style.transform = "";
    }
  }

  _measure() {
    this.viewportW = window.innerWidth || 1280;
    this.viewportH = window.innerHeight || 800;
    if (this.heroEl) {
      this.heroHeight = this.heroEl.offsetHeight || this.viewportH;
    }
    if (this.canvas && this.heroEl) {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const cw = this.heroEl.clientWidth || this.viewportW;
      const ch = this.heroEl.clientHeight || this.viewportH;
      this.canvas.width = Math.round(cw * dpr);
      this.canvas.height = Math.round(ch * dpr);
      if (this.ctx) {
        this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      this.canvasW = cw;
      this.canvasH = ch;
    }
    this._measureCards();
  }

  _measureCards() {
    const sy = window.scrollY || 0;
    for (const c of this.cards) {
      // Measure natural un-transformed top position cleanly
      const prevT = c.el.style.transform;
      c.el.style.transform = "none";
      const rect = c.el.getBoundingClientRect();
      c.top = rect.top + sy;
      c.height = rect.height || 300;
      c.el.style.transform = prevT;
    }
  }

  _initParticles() {
    const isMobile = this.viewportW <= 768;
    const count = isMobile ? 28 : 48;
    const w = this.canvasW || this.viewportW;
    const h = this.canvasH || this.viewportH;
    this.particles = [];
    for (let i = 0; i < count; i++) {
      // 3 depth strata: 0 = far starlight, 1 = mid ice crystal, 2 = near bokeh glint
      const depth = i % 5 === 0 ? 2 : i % 2 === 0 ? 1 : 0;
      const depthFactor = depth === 2 ? 1.35 : depth === 1 ? 0.85 : 0.4;
      this.particles.push({
        x: Math.random() * w,
        y: Math.random() * h,
        r: depth === 2 ? 1.8 + Math.random() * 1.4 : depth === 1 ? 1.1 + Math.random() * 0.9 : 0.7 + Math.random() * 0.6,
        vx: (Math.random() - 0.5) * 0.14 * depthFactor,
        vy: -(0.12 + Math.random() * 0.24) * depthFactor,
        alpha: depth === 2 ? 0.45 + Math.random() * 0.35 : depth === 1 ? 0.35 + Math.random() * 0.35 : 0.22 + Math.random() * 0.25,
        phase: Math.random() * Math.PI * 2,
        twinkleSpeed: 0.012 + Math.random() * 0.022,
        depth,
        depthFactor,
        diamond: depth >= 1 && Math.random() > 0.45,
      });
    }
  }

  _onScroll() {
    this.scrollY = window.scrollY || 0;
  }

  _onPointerMove(e) {
    if (!this.heroEl) return;
    const nx = (e.clientX / (this.viewportW || 1) - 0.5) * 2; // -1 .. +1
    const ny = (e.clientY / (this.viewportH || 1) - 0.5) * 2;
    this.targetPtrX = clamp(nx, -1, 1);
    this.targetPtrY = clamp(ny, -1, 1);
  }

  _onPointerLeave() {
    this.targetPtrX = 0;
    this.targetPtrY = 0;
  }

  _onResize() {
    clearTimeout(this._resizeTimer);
    this._resizeTimer = setTimeout(() => {
      this._measure();
      this._initParticles();
      if (this.enabled) this._applyTransforms();
    }, 120);
  }

  _startLoop() {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame(this._tick);
  }

  _tick(now) {
    this.rafId = requestAnimationFrame(this._tick);
    if (!this.enabled) return;

    // Cap smoothly at 60fps
    if (this.lastFrameTime && now - this.lastFrameTime < 15) return;
    this.lastFrameTime = now;

    const prevSmooth = this.smoothScrollY;
    this.smoothScrollY += (this.scrollY - this.smoothScrollY) * 0.18;
    if (Math.abs(this.scrollY - this.smoothScrollY) < 0.25) {
      this.smoothScrollY = this.scrollY;
    }
    this.scrollVel = this.smoothScrollY - prevSmooth;

    this.ptrX += (this.targetPtrX - this.ptrX) * 0.07;
    this.ptrY += (this.targetPtrY - this.ptrY) * 0.07;

    this._applyTransforms();

    // Only draw ice-crystal stardust when hero is visible on screen
    if (this.ctx && this.smoothScrollY < this.heroHeight * 1.15) {
      this._drawParticles();
    }
  }

  _applyTransforms() {
    const sy = this.smoothScrollY;
    const isMobile = this.viewportW <= 768;
    const h = this.heroHeight || this.viewportH;
    const p = clamp(sy / h, 0, 1.2); // 0 at top -> 1 at hero exit
    const scrollFactor = isMobile ? 0.52 : 1.0;

    // Desktop pointer depth amplitude (0 on mobile)
    const px = this.isFinePointer && !isMobile ? this.ptrX : 0;
    const py = this.isFinePointer && !isMobile ? this.ptrY : 0;

    // Update Hero 2.5D Layers while hero is in/near viewport
    if (sy < h * 1.25) {
      const L = this.layers;

      // L0: Distant Starry Milky Way (slowest scroll, subtle scale)
      if (L.sky) {
        const tx = px * -7;
        const ty = py * -5 + sy * 0.14 * scrollFactor;
        L.sky.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(1.07)`;
      }

      // L1: Twin Snow Peaks (mid-back scroll + gentle cinematic push-in)
      if (L.peaks) {
        const tx = px * -15;
        const ty = py * -10 + sy * 0.34 * scrollFactor;
        const sc = 1.05 + p * 0.055 * scrollFactor;
        L.peaks.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${sc.toFixed(4)})`;
      }

      // L1.5: Blueprint HUD Grid
      if (L.grid) {
        const tx = px * -19;
        const ty = py * -12 + sy * 0.42 * scrollFactor;
        L.grid.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
      }

      // L1.6: Cyan HUD Altitude Depth Rulers (foreground HUD speed)
      if (L.rulers) {
        const tx = px * -22;
        const ty = -sy * 0.16 * scrollFactor;
        const op = clamp(1 - p * 1.15, 0, 1);
        L.rulers.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
        L.rulers.style.opacity = op.toFixed(3);
      }

      // L2a: Floating Editorial Title (sandwiched behind foreground snow valley ridge!)
      if (L.editorial) {
        const tx = px * 8;
        const ty = py * 5 + sy * 0.48 * scrollFactor;
        const op = clamp(1 - p * 0.92, 0.08, 1);
        L.editorial.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0)`;
        L.editorial.style.opacity = op.toFixed(3);
      }

      // L2b: 3D Satellite Earth Orb (depth recession scale 1 -> 0.86 + soft fade)
      if (L.orb) {
        const tx = px * 11;
        const ty = py * 7 + sy * 0.36 * scrollFactor;
        const sc = 1 - clamp(p, 0, 1) * 0.14;
        const op = clamp(1 - p * 0.58, 0.35, 1);
        L.orb.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${sc.toFixed(4)})`;
        L.orb.style.opacity = op.toFixed(3);
      }

      // L2c: 360° Orbital Compass clockwise scroll rotation (0deg -> 35deg)
      if (L.compass) {
        const deg = clamp(p, 0, 1.1) * 35;
        L.compass.style.transform = `rotate(${deg.toFixed(2)}deg)`;
      }

      // L3: Foreground Snowy Valley & Pine Slope (sweeps upward FASTER for true 2.5D occlusion!)
      if (L.fg) {
        const tx = px * -26;
        const ty = py * -16 - sy * 0.12 * scrollFactor;
        const sc = 1.06 + p * 0.045 * scrollFactor;
        L.fg.style.transform = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(${sc.toFixed(4)})`;
      }
    }

    // Update Timeline Album Cards:
    // - Desktop: even/odd column +-24px stagger + Liquid Glass Parallax-in-Frame
    // - Mobile: zero column stagger (keeps 2-col crisp), retains Liquid Glass Parallax-in-Frame
    const vh = this.viewportH;
    for (const c of this.cards) {
      const cardCenter = c.top + c.height * 0.5 - sy;
      // Normalized position relative to viewport center: -1 (top) .. 0 (center) .. +1 (bottom)
      const norm = (cardCenter - vh * 0.5) / (vh * 0.72);
      if (norm < -1.6 || norm > 1.6) continue;

      const clampedNorm = clamp(norm, -1, 1);

      if (!isMobile) {
        const staggerY = clampedNorm * c.colParity * 24;
        c.el.style.transform = `translate3d(0, ${staggerY.toFixed(1)}px, 0)`;
      } else if (c.el.style.transform) {
        c.el.style.transform = "";
      }

      if (c.img) {
        // Photo scaled to 1.16 inside overflow:hidden glass frame, gliding smoothly -7% .. +7%
        const imgShiftPct = clampedNorm * (isMobile ? -5.8 : -7.2);
        c.img.style.transform = `translate3d(0, ${imgShiftPct.toFixed(2)}%, 0) scale(1.16)`;
      }
    }
  }

  _drawParticles() {
    const ctx = this.ctx;
    const w = this.canvasW || this.viewportW;
    const h = this.canvasH || this.viewportH;
    ctx.clearRect(0, 0, w, h);

    const pFade = clamp(1 - this.smoothScrollY / (this.heroHeight * 0.95), 0, 1);
    if (pFade <= 0.02) return;

    const pxOff = this.isFinePointer && this.viewportW > 768 ? this.ptrX * -20 : 0;
    const pyOff = this.isFinePointer && this.viewportW > 768 ? this.ptrY * -14 : 0;

    for (const pt of this.particles) {
      pt.x += pt.vx;
      pt.y += pt.vy - this.scrollVel * 0.18 * pt.depthFactor;
      pt.phase += pt.twinkleSpeed;

      if (pt.y < -12) pt.y = h + 12;
      if (pt.y > h + 12) pt.y = -12;
      if (pt.x < -12) pt.x = w + 12;
      if (pt.x > w + 12) pt.x = -12;

      const drawX = pt.x + pxOff * pt.depthFactor;
      const drawY = pt.y + pyOff * pt.depthFactor;
      const twinkle = 0.58 + 0.42 * Math.sin(pt.phase);
      const a = pt.alpha * twinkle * pFade;

      if (pt.diamond) {
        // Crisp tiny arctic ice-crystal 4-point glint
        const r = pt.r * 1.45;
        ctx.save();
        ctx.translate(drawX, drawY);
        ctx.fillStyle = `rgba(186, 245, 255, ${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(0, -r);
        ctx.lineTo(r * 0.36, -r * 0.36);
        ctx.lineTo(r, 0);
        ctx.lineTo(r * 0.36, r * 0.36);
        ctx.lineTo(0, r);
        ctx.lineTo(-r * 0.36, r * 0.36);
        ctx.lineTo(-r, 0);
        ctx.lineTo(-r * 0.36, -r * 0.36);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(drawX, drawY, pt.r, 0, Math.PI * 2);
        ctx.fillStyle =
          pt.depth === 2
            ? `rgba(146, 238, 255, ${a.toFixed(3)})`
            : `rgba(224, 244, 255, ${a.toFixed(3)})`;
        ctx.fill();
      }
    }
  }

  destroy() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.revealObserver?.disconnect();
    window.removeEventListener("scroll", this._onScroll);
    window.removeEventListener("resize", this._onResize);
    if (this.heroEl) {
      this.heroEl.removeEventListener("pointermove", this._onPointerMove);
      this.heroEl.removeEventListener("pointerleave", this._onPointerLeave);
    }
  }
}
