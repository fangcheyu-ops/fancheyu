import { formatChineseDate } from "./lightbox.js";

/**
 * Embedded 3D Satellite Earth Widget (MapLibre GL JS v5 Globe + ArcGIS World Imagery ONLY)
 * with glowing glacial-cyan geodesic travel arcs connecting all expedition footprints.
 */

function buildSatelliteGlobeStyle() {
  return {
    version: 8,
    sources: {
      satellite: {
        type: "raster",
        tiles: [
          "https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        ],
        tileSize: 256,
        maxzoom: 18,
      },
    },
    layers: [
      {
        id: "satellite-layer",
        type: "raster",
        source: "satellite",
      },
    ],
  };
}

function groupFootprintSpots(points) {
  const buckets = new Map();
  for (const p of points) {
    const key = p.album_slug || p.album_title || `${Math.round(p.lat * 4) / 4},${Math.round(p.lng * 4) / 4}`;
    if (!buckets.has(key)) {
      buckets.set(key, { lats: [], lngs: [], photos: [] });
    }
    const b = buckets.get(key);
    b.lats.push(Number(p.lat));
    b.lngs.push(Number(p.lng));
    b.photos.push(p);
  }

  return [...buckets.values()].map((b) => {
    const count = b.photos.length;
    const sortedLats = [...b.lats].sort((a, c) => a - c);
    const sortedLngs = [...b.lngs].sort((a, c) => a - c);
    const mid = Math.floor(count / 2);
    const cover = b.photos.find((x) => x.width >= x.height) || b.photos[0];
    const titles = [...new Set(b.photos.map((x) => x.album_title).filter(Boolean))];
    const locs = [...new Set(b.photos.map((x) => x.location_name).filter(Boolean))];
    const dates = b.photos.map((x) => x.taken_at).filter(Boolean).sort();
    return {
      lat: sortedLats[mid],
      lng: sortedLngs[mid],
      count,
      cover,
      earliest: dates[0] || "",
      label: titles[0] || locs[0] || "拍摄足迹",
      photos: b.photos,
    };
  });
}

/**
 * Build smooth curved great-circle / parabolic GeoJSON arcs connecting expedition spots chronologically.
 */
function buildTravelArcsGeoJSON(spots) {
  if (spots.length < 2) {
    return { type: "FeatureCollection", features: [] };
  }
  const ordered = [...spots].sort((a, b) => (a.earliest || "").localeCompare(b.earliest || ""));
  const features = [];

  for (let i = 0; i < ordered.length - 1; i++) {
    const a = ordered[i];
    const b = ordered[i + 1];
    const steps = 40;
    const coords = [];
    const midLat = (a.lat + b.lat) / 2;
    const dist = Math.hypot(b.lng - a.lng, b.lat - a.lat);
    const arcLift = Math.min(12, dist * 0.16);

    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const lng = a.lng + (b.lng - a.lng) * t;
      const lat = a.lat + (b.lat - a.lat) * t + Math.sin(t * Math.PI) * arcLift;
      coords.push([lng, Math.max(-85, Math.min(85, lat))]);
    }

    features.push({
      type: "Feature",
      geometry: { type: "LineString", coordinates: coords },
      properties: { from: a.label, to: b.label },
    });
  }

  return { type: "FeatureCollection", features };
}

export class SatelliteEarthWidget {
  constructor(mapContainerEl, { lightbox, onOpenAlbum }) {
    this.containerEl = mapContainerEl;
    this.lightbox = lightbox;
    this.onOpenAlbum = onOpenAlbum;
    this.points = [];
    this.markers = [];
    this.map = null;
    this.resizeObserver = null;

    this.drawer = document.getElementById("global-map-drawer");
    this.drawerTitle = document.getElementById("drawer-title");
    this.drawerSub = document.getElementById("drawer-sub");
    this.drawerBody = document.getElementById("drawer-body");
    this.drawerFooter = document.getElementById("drawer-footer");
    this.drawerCloseBtn = document.getElementById("drawer-close");

    this._onDrawerClose = () => this.closeDrawer();
    this.drawerCloseBtn?.addEventListener("click", this._onDrawerClose);
  }

  _calcIdealZoom() {
    const size = Math.min(this.containerEl.clientWidth || 420, this.containerEl.clientHeight || 420);
    return Math.max(0.15, Math.min(1.78, Math.log2((size * 0.94 * Math.PI) / 512)));
  }

  async mount() {
    if (typeof window.maplibregl === "undefined") {
      this.containerEl.innerHTML = `<div class="empty-state">3D 卫星地球引擎未加载，请刷新重试</div>`;
      return;
    }

    try {
      const resp = await fetch("/api/map/points");
      const data = await resp.json();
      this.points = data.points || [];
    } catch {
      this.points = [];
    }

    // Center across Eurasia so Turkey, Egypt, Changbai & Greater Khingan are all visible cleanly!
    const initialCenter = [84.0, 38.0];
    const initialZoom = this._calcIdealZoom();

    this.map = new window.maplibregl.Map({
      container: this.containerEl,
      style: buildSatelliteGlobeStyle(),
      center: initialCenter,
      zoom: initialZoom,
      pitch: 0,
      bearing: 0,
      attributionControl: false,
      antialias: true,
      scrollZoom: false,
      canvasContextAttributes: { alpha: true },
    });

    this.map.on("style.load", () => {
      try {
        this.map.setProjection({ type: "globe" });
      } catch (err) {
        console.warn("Globe projection warning:", err);
      }
      this._renderTravelArcs();
      this._renderMarkers();
    });

    this.map.on("load", () => {
      this.map.resize();
      this._renderTravelArcs();
      this._renderMarkers();
    });

    this.resizeObserver = new ResizeObserver(() => {
      if (this.map) this.map.resize();
    });
    this.resizeObserver.observe(this.containerEl);
  }

  _renderTravelArcs() {
    if (!this.map) return;
    const spots = groupFootprintSpots(this.points);
    const geojson = buildTravelArcsGeoJSON(spots);

    if (this.map.getSource("travel-arcs")) {
      this.map.getSource("travel-arcs").setData(geojson);
      return;
    }

    this.map.addSource("travel-arcs", {
      type: "geojson",
      data: geojson,
    });

    // Soft outer glacial cyan glow
    this.map.addLayer({
      id: "travel-arcs-glow",
      type: "line",
      source: "travel-arcs",
      paint: {
        "line-color": "#5ce1e6",
        "line-width": 4.5,
        "line-opacity": 0.28,
        "line-blur": 3,
      },
    });

    // Crisp luminous core trajectory line
    this.map.addLayer({
      id: "travel-arcs-core",
      type: "line",
      source: "travel-arcs",
      paint: {
        "line-color": "#b8f6ff",
        "line-width": 1.6,
        "line-opacity": 0.88,
      },
    });
  }

  _clearMarkers() {
    for (const m of this.markers) m.remove();
    this.markers = [];
  }

  _renderMarkers() {
    if (!this.map) return;
    this._clearMarkers();

    const spots = groupFootprintSpots(this.points);
    const size = Math.min(this.containerEl.clientWidth || 420, this.containerEl.clientHeight || 420);
    const compact = size < 280;
    const offsets = spots.map(() => [0, 0]);
    if (spots.length > 1) {
      // Iterative 2D screen-space bounding-box repulsion so all 9 pins (esp. Northeast China) stay clickable
      const pts = spots.map((s) => {
        const p = this.map.project([s.lng, s.lat]);
        return { x: p.x, y: p.y, ox: 0, oy: 0 };
      });
      const minW = compact ? 54 : 86;
      const minH = compact ? 22 : 38;
      const maxShift = compact ? 30 : 34;
      for (let iter = 0; iter < 8; iter++) {
        for (let i = 0; i < pts.length; i++) {
          for (let j = i + 1; j < pts.length; j++) {
            const dx = (pts[j].x + pts[j].ox) - (pts[i].x + pts[i].ox);
            const dy = (pts[j].y + pts[j].oy) - (pts[i].y + pts[i].oy);
            if (Math.abs(dx) < minW && Math.abs(dy) < minH) {
              const pushY = (minH - Math.abs(dy)) * 0.55;
              const dirY = dy >= 0 ? 1 : -1;
              pts[i].oy -= dirY * pushY;
              pts[j].oy += dirY * pushY;
              const pushX = (minW - Math.abs(dx)) * 0.16;
              const dirX = dx >= 0 ? 1 : -1;
              pts[i].ox -= dirX * pushX;
              pts[j].ox += dirX * pushX;
            }
          }
        }
      }
      pts.forEach((p, idx) => {
        offsets[idx] = [
          Math.max(-maxShift, Math.min(maxShift, Math.round(p.ox))),
          Math.max(-maxShift, Math.min(maxShift, Math.round(p.oy))),
        ];
      });
    }

    spots.forEach((spot, idx) => {
      const el = document.createElement("div");
      el.className = "globe-pin";
      el.innerHTML = `
        <img class="globe-pin-thumb" src="${spot.cover.url_thumb}" alt="" />
        <div class="globe-pin-info">
          <span class="globe-pin-title">${spot.label}</span>
          <span class="globe-pin-count">${spot.count} 幅作品</span>
        </div>
      `;

      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const curSize = Math.min(this.containerEl.clientWidth || 420, this.containerEl.clientHeight || 420);
        this.map.flyTo({
          center: [spot.lng, spot.lat],
          zoom: Math.max(this.map.getZoom(), curSize < 260 ? 2.4 : 3.6),
          pitch: 22,
          duration: 950,
        });
        this._openDrawer(spot.photos);
      });

      const marker = new window.maplibregl.Marker({
        element: el,
        anchor: "center",
        offset: offsets[idx],
      })
        .setLngLat([spot.lng, spot.lat])
        .addTo(this.map);
      this.markers.push(marker);
    });
  }

  zoomIn() {
    if (!this.map) return;
    this.map.zoomIn({ duration: 360 });
  }

  zoomOut() {
    if (!this.map) return;
    this.map.zoomOut({ duration: 360 });
  }

  resetGlobe() {
    if (!this.map) return;
    this.map.flyTo({
      center: [84.0, 38.0],
      zoom: this._calcIdealZoom(),
      pitch: 0,
      bearing: 0,
      duration: 900,
    });
  }

  _openDrawer(photos) {
    if (!photos.length || !this.drawer) return;
    const locations = [...new Set(photos.map((p) => p.location_name).filter(Boolean))];
    const albums = [...new Set(photos.map((p) => p.album_slug))];

    this.drawerTitle.textContent = locations.slice(0, 2).join(" / ") || photos[0].album_title;
    const dates = photos.map((p) => p.taken_at).filter(Boolean).sort();
    const dateRange = dates.length
      ? `${formatChineseDate(dates[0])}${
          dates.length > 1 && dates[0].slice(0, 10) !== dates[dates.length - 1].slice(0, 10)
            ? " – " + formatChineseDate(dates[dates.length - 1])
            : ""
        }`
      : "";
    this.drawerSub.textContent = `${photos.length} 幅作品${dateRange ? " · " + dateRange : ""}`;

    this.drawerBody.innerHTML = "";
    photos.forEach((p, i) => {
      const item = document.createElement("div");
      item.className = "drawer-thumb";
      if (p.lqip) item.style.backgroundImage = `url("${p.lqip}")`;
      item.innerHTML = `<img src="${p.url_thumb}" loading="lazy" alt="" />`;
      item.addEventListener("click", () => {
        this.lightbox.open(photos, i, p.album_slug);
      });
      this.drawerBody.appendChild(item);
    });

    if (albums.length === 1) {
      this.drawerFooter.innerHTML = `
        <span>来自相册「${photos[0].album_title}」</span>
        <button class="drawer-album-link" id="drawer-go-album">进入 3D 相册</button>
      `;
      this.drawerFooter.querySelector("#drawer-go-album").addEventListener("click", () => {
        this.closeDrawer();
        this.onOpenAlbum(albums[0]);
      });
    } else {
      this.drawerFooter.innerHTML = `<span>包含 ${albums.length} 组行程作品</span><span></span>`;
    }

    this.drawer.classList.add("open");
    this.drawer.setAttribute("aria-hidden", "false");
  }

  closeDrawer() {
    if (!this.drawer) return;
    this.drawer.classList.remove("open");
    this.drawer.setAttribute("aria-hidden", "true");
  }

  destroy() {
    this.resizeObserver?.disconnect();
    this.closeDrawer();
    this.drawerCloseBtn?.removeEventListener("click", this._onDrawerClose);
    this._clearMarkers();
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
  }
}
