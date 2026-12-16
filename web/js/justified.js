/**
 * Exact-aspect-ratio Justified Grid styled in Apple Style B Liquid Glass:
 * - Translucent optical glass bezel + zero cropping
 * - Cursor-sized 28px crystal water droplet lens + gentle damped 3D spring tilt
 */
function attachTileApplePhysics(tileEl, glassEl) {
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
    st.vx = (st.vx + (st.tx - st.rx) * 0.12) * 0.78;
    st.vy = (st.vy + (st.ty - st.ry) * 0.12) * 0.78;
    st.rx += st.vx;
    st.ry += st.vy;

    st.scale += (st.tScale - st.scale) * 0.14;
    st.gx += (st.tGx - st.gx) * 0.16;
    st.gy += (st.tGy - st.gy) * 0.16;
    st.px += (st.tPx - st.px) * 0.14;
    st.py += (st.tPy - st.py) * 0.14;
    st.lx += (st.tLx - st.lx) * 0.28;
    st.ly += (st.tLy - st.ly) * 0.28;

    glassEl.style.transform = `rotateX(${st.rx.toFixed(2)}deg) rotateY(${st.ry.toFixed(2)}deg) scale(${st.scale.toFixed(4)})`;
    glassEl.style.setProperty("--gx", `${st.gx.toFixed(1)}%`);
    glassEl.style.setProperty("--gy", `${st.gy.toFixed(1)}%`);
    glassEl.style.setProperty("--g-angle", `${(125 + st.ry * 2.2).toFixed(1)}deg`);
    glassEl.style.setProperty("--px", `${st.px.toFixed(1)}px`);
    glassEl.style.setProperty("--py", `${st.py.toFixed(1)}px`);
    glassEl.style.setProperty("--lx", `${st.lx.toFixed(1)}%`);
    glassEl.style.setProperty("--ly", `${st.ly.toFixed(1)}%`);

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
      glassEl.style.transform = "";
      rafId = null;
    }
  }

  function ensureRunning() {
    if (rafId === null) rafId = requestAnimationFrame(step);
  }

  tileEl.addEventListener("pointermove", (e) => {
    st.active = true;
    const r = tileEl.getBoundingClientRect();
    const nx = (e.clientX - r.left) / r.width - 0.5;
    const ny = (e.clientY - r.top) / r.height - 0.5;
    st.tx = -ny * 12;
    st.ty = nx * 14;
    st.tScale = 1.022;
    st.tGx = (nx + 0.5) * 100;
    st.tGy = (ny + 0.5) * 100;
    st.tPx = -nx * 9;
    st.tPy = -ny * 7;
    st.tLx = Math.max(4, Math.min(96, ((e.clientX - r.left) / r.width) * 100));
    st.tLy = Math.max(5, Math.min(95, ((e.clientY - r.top) / r.height) * 100));
    ensureRunning();
  });

  tileEl.addEventListener("pointerleave", () => {
    st.active = false;
    st.tx = 0;
    st.ty = 0;
    st.tScale = 1;
    st.tGx = 50;
    st.tGy = 28;
    st.tPx = 0;
    st.tPy = 0;
    ensureRunning();
  });
}

export function renderJustifiedGrid(container, photos, onPhotoClick) {
  const isTouch = window.matchMedia("(hover: none)").matches;

  function layout() {
    const containerWidth = container.clientWidth;
    if (!containerWidth || !photos.length) return;

    const GAP = containerWidth < 600 ? 8 : 16;
    const targetRowHeight =
      containerWidth < 480 ? 142 : containerWidth < 680 ? 175 : containerWidth < 1024 ? 270 : 330;
    const rows = [];
    let currentRow = [];
    let ratioSum = 0;

    for (let i = 0; i < photos.length; i++) {
      const p = photos[i];
      const ratio = p.width && p.height ? p.width / p.height : 1.5;
      currentRow.push({ photo: p, index: i, ratio });
      ratioSum += ratio;

      const availableW = containerWidth - GAP * (currentRow.length - 1);
      const estimatedH = availableW / ratioSum;

      if (estimatedH <= targetRowHeight) {
        rows.push({ items: currentRow, height: estimatedH });
        currentRow = [];
        ratioSum = 0;
      }
    }

    if (currentRow.length) {
      const availableW = containerWidth - GAP * (currentRow.length - 1);
      const naturalH = availableW / ratioSum;
      const finalH = Math.min(targetRowHeight * 1.15, naturalH);
      rows.push({ items: currentRow, height: finalH });
    }

    container.innerHTML = "";
    const frag = document.createDocumentFragment();

    for (const row of rows) {
      const rowEl = document.createElement("div");
      rowEl.className = "justified-row";
      rowEl.style.height = `${Math.round(row.height)}px`;

      for (const item of row.items) {
        const tile = document.createElement("div");
        tile.className = "photo-tile";
        const w = item.ratio * row.height;
        tile.style.width = `${w}px`;
        tile.style.height = `${Math.round(row.height)}px`;

        const glass = document.createElement("div");
        glass.className = "photo-tile-glass";

        const inner = document.createElement("div");
        inner.className = "photo-tile-inner";
        if (item.photo.lqip) {
          inner.style.backgroundImage = `url("${item.photo.lqip}")`;
        }

        const img = document.createElement("img");
        img.src = w > 520 ? item.photo.url_medium : item.photo.url_thumb;
        img.loading = "lazy";
        img.decoding = "async";
        img.alt = item.photo.location_name || "";
        img.addEventListener("load", () => img.classList.add("loaded"));
        if (img.complete) img.classList.add("loaded");

        const glare = document.createElement("div");
        glare.className = "album-apple-glare";

        const droplet = document.createElement("div");
        droplet.className = "album-droplet-lens";

        inner.appendChild(img);
        inner.appendChild(glare);
        inner.appendChild(droplet);
        glass.appendChild(inner);
        tile.appendChild(glass);

        if (!isTouch) {
          attachTileApplePhysics(tile, glass);
        }
        tile.addEventListener("click", () => onPhotoClick(item.index));
        rowEl.appendChild(tile);
      }

      frag.appendChild(rowEl);
    }

    container.appendChild(frag);
  }

  layout();

  if (container._resizeObserver) {
    container._resizeObserver.disconnect();
  }
  let rafId = null;
  const ro = new ResizeObserver(() => {
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(layout);
  });
  ro.observe(container);
  container._resizeObserver = ro;
}
