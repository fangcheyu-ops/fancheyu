import { initTheme, getResolvedTheme } from "./theme.js?v=20261213g";
import { processImageInBrowser } from "./client-exif.js?v=20261213g";

const root = document.getElementById("admin-root");
const tabsNav = document.getElementById("admin-tabs");
const logoutBtn = document.getElementById("btn-logout");
const gpsBadge = document.getElementById("missing-gps-badge");
const toastEl = document.getElementById("toast");

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove("show"), 2400);
}

const state = {
  tab: "albums",
  albums: [],
  selectedSlug: null,
  currentAlbum: null,
  missingPhotos: [],
  selectedPhotoIds: new Set(),
  pickedLat: null,
  pickedLng: null,
  pickerMap: null,
  pickerMarker: null,
};

function basemapStyle(theme) {
  const tiles = [
    "https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
    "https://webrd02.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}",
  ];
  return {
    version: 8,
    sources: {
      gaode: {
        type: "raster",
        tiles,
        tileSize: 256,
      },
    },
    layers: [{ id: "gaode", type: "raster", source: "gaode" }],
  };
}

function renderLogin() {
  tabsNav.style.display = "none";
  logoutBtn.style.display = "none";
  root.innerHTML = `
    <div class="login-card">
      <h1>管理员登录</h1>
      <p>手机端或电脑端登录后即可直接新建相册、选图压缩上传，并实时同步到线上网站。</p>
      <form id="login-form">
        <div class="field">
          <label for="admin-pwd">管理员密码</label>
          <input class="input" id="admin-pwd" type="password" placeholder="请输入密码" required autofocus />
        </div>
        <button class="btn btn-primary" type="submit" style="width:100%;">进入上传工作台</button>
      </form>
    </div>
  `;
  root.querySelector("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const password = root.querySelector("#admin-pwd").value;
    const resp = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (!resp.ok) {
      showToast("密码错误");
      return;
    }
    showToast("登录成功");
    await enterAdmin();
  });
}

async function refreshSummaryCounts() {
  const [albRes, gpsRes] = await Promise.all([
    fetch("/api/admin/albums"),
    fetch("/api/admin/photos/missing-gps"),
  ]);
  const albData = await albRes.json();
  const gpsData = await gpsRes.json();
  state.albums = albData.albums || [];
  state.missingPhotos = gpsData.photos || [];
  gpsBadge.textContent = state.missingPhotos.length ? `(${state.missingPhotos.length})` : "";
}

async function enterAdmin() {
  tabsNav.style.display = "inline-flex";
  logoutBtn.style.display = "inline-flex";
  await refreshSummaryCounts();
  if (!state.selectedSlug && state.albums.length) {
    state.selectedSlug = state.albums[0].slug;
  }
  renderActiveTab();
}

function destroyPickerMap() {
  if (state.pickerMap) {
    state.pickerMap.remove();
    state.pickerMap = null;
    state.pickerMarker = null;
  }
}

async function renderAlbumsTab() {
  destroyPickerMap();
  if (state.selectedSlug) {
    const res = await fetch(`/api/admin/albums/${encodeURIComponent(state.selectedSlug)}`);
    state.currentAlbum = res.ok ? await res.json() : null;
  } else {
    state.currentAlbum = null;
  }

  root.innerHTML = `
    <div class="admin-layout">
      <aside class="panel">
        <h2 class="panel-title">
          <span>所有相册 (${state.albums.length})</span>
          <button class="btn btn-sm btn-primary" id="btn-toggle-new">+ 新建</button>
        </h2>

        <form id="new-album-form" style="display:none; margin-bottom:16px; padding-bottom:16px; border-bottom:1px solid var(--border);">
          <div class="field">
            <label>相册标题 *</label>
            <input class="input" name="title" placeholder="例如：川西秋色" required />
          </div>
          <div class="field">
            <label>地点展示名</label>
            <input class="input" name="location_name" placeholder="例如：四川 · 甘孜" />
          </div>
          <div class="form-grid">
            <div class="field">
              <label>省/区域筛选标签</label>
              <input class="input" name="region" placeholder="四川" />
            </div>
            <div class="field">
              <label>起始日期</label>
              <input class="input" name="start_date" type="date" />
            </div>
            <div class="field">
              <label>默认纬度（可选）</label>
              <input class="input" name="default_lat" type="number" step="any" placeholder="点击下方一键定位" />
            </div>
            <div class="field">
              <label>默认经度（可选）</label>
              <input class="input" name="default_lng" type="number" step="any" />
            </div>
          </div>
          <div class="gps-locate-row">
            <button class="btn btn-sm" id="btn-new-geoloc" type="button">📍 获取当前手机定位</button>
          </div>
          <button class="btn btn-primary btn-sm" type="submit" style="width:100%;">创建相册</button>
        </form>

        <div class="album-list" id="album-list"></div>
      </aside>

      <section class="panel" id="album-editor"></section>
    </div>
  `;

  const newForm = root.querySelector("#new-album-form");
  root.querySelector("#btn-toggle-new").addEventListener("click", () => {
    newForm.style.display = newForm.style.display === "none" ? "block" : "none";
  });

  root.querySelector("#btn-new-geoloc")?.addEventListener("click", () => {
    if (!navigator.geolocation) {
      showToast("当前浏览器不支持获取定位");
      return;
    }
    showToast("正在读取手机定位...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        newForm.default_lat.value = pos.coords.latitude.toFixed(6);
        newForm.default_lng.value = pos.coords.longitude.toFixed(6);
        showToast("已自动填入当前经纬度");
      },
      () => showToast("定位未授权或获取失败，可上传后再补标"),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  newForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(newForm);
    const payload = Object.fromEntries(fd.entries());
    const resp = await fetch("/api/admin/albums", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      showToast("创建失败");
      return;
    }
    const { album } = await resp.json();
    state.selectedSlug = album.slug;
    await refreshSummaryCounts();
    showToast(`已创建相册「${album.title}」`);
    renderAlbumsTab();
  });

  const listEl = root.querySelector("#album-list");
  state.albums.forEach((alb) => {
    const item = document.createElement("button");
    item.className = `album-list-item ${alb.slug === state.selectedSlug ? "active" : ""}`;
    item.innerHTML = `
      <strong>${alb.title} ${alb.is_published ? "" : "(未公开)"}</strong>
      <span>${alb.location_name || "未填地点"} · ${alb.photo_count}/${alb.total_photo_count} 幅</span>
    `;
    item.addEventListener("click", () => {
      state.selectedSlug = alb.slug;
      renderAlbumsTab();
    });
    listEl.appendChild(item);
  });

  const editor = root.querySelector("#album-editor");
  const alb = state.currentAlbum;
  if (!alb) {
    editor.innerHTML = `<div class="empty-state">请在左侧选择或新建一个相册</div>`;
    return;
  }

  const isMobile = window.innerWidth <= 768;
  editor.innerHTML = `
    <div class="panel-title">
      <span>编辑相册：${alb.title}</span>
      <a class="btn btn-sm" href="/albums/${alb.slug}" target="_blank">前台预览 ↗</a>
    </div>

    <div class="dropzone" id="upload-dropzone">
      <input type="file" id="file-input" multiple accept="image/*" style="display:none;" />
      <strong>📱 点击从手机相册选图（或拖拽）批量上传</strong><br/>
      <span style="font-size:12px; color:rgba(216, 240, 255, 0.78);">浏览器本地自动读取拍摄日期与 GPS 并压缩为 WebP，直传云端立刻上线</span>
    </div>
    <div class="upload-progress-wrap" id="upload-progress-wrap" style="display:none;">
      <div id="upload-status">准备上传...</div>
      <div class="upload-progress-bar"><div class="upload-progress-fill" id="upload-progress-fill"></div></div>
    </div>

    <details class="meta-collapse-details" ${isMobile ? "" : "open"}>
      <summary>
        <span>⚙️ 相册地点、默认 GPS 与公开设置</span>
        <span style="font-size:11px; color:var(--text-muted);">点击展开/收起</span>
      </summary>
      <form id="edit-album-form">
        <div class="form-grid">
          <div class="field">
            <label>相册标题</label>
            <input class="input" name="title" value="${alb.title.replace(/"/g, "&quot;")}" />
          </div>
          <div class="field">
            <label>地点展示名</label>
            <input class="input" name="location_name" value="${(alb.location_name || "").replace(/"/g, "&quot;")}" />
          </div>
          <div class="field">
            <label>相册默认纬度 (兜底坐标)</label>
            <input class="input" name="default_lat" type="number" step="any" value="${alb.default_lat ?? ""}" placeholder="如 30.052" />
          </div>
          <div class="field">
            <label>相册默认经度 (兜底坐标)</label>
            <input class="input" name="default_lng" type="number" step="any" value="${alb.default_lng ?? ""}" placeholder="如 101.491" />
          </div>
        </div>
        <div class="gps-locate-row">
          <button class="btn btn-sm" id="btn-edit-geoloc" type="button">📍 用当前位置设为默认坐标</button>
        </div>
        <div class="field">
          <label>极简引言（可选，前台可留空）</label>
          <textarea class="textarea" name="description">${alb.description || ""}</textarea>
        </div>
        <div class="row-between">
          <label style="font-size:13px; display:flex; align-items:center; gap:8px;">
            <input type="checkbox" name="is_published" ${alb.is_published ? "checked" : ""} />
            对外公开展示此相册
          </label>
          <button class="btn btn-primary btn-sm" type="submit">保存相册信息</button>
        </div>
      </form>
    </details>

    <div class="admin-photo-grid" id="album-photos"></div>
  `;

  editor.querySelector("#btn-edit-geoloc")?.addEventListener("click", () => {
    if (!navigator.geolocation) {
      showToast("当前浏览器不支持获取定位");
      return;
    }
    const form = editor.querySelector("#edit-album-form");
    showToast("正在读取手机定位...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        form.default_lat.value = pos.coords.latitude.toFixed(6);
        form.default_lng.value = pos.coords.longitude.toFixed(6);
        showToast("已填入当前经纬度，请点击保存相册信息");
      },
      () => showToast("定位未授权或获取失败"),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  });

  editor.querySelector("#edit-album-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = e.target;
    const payload = {
      title: form.title.value.trim(),
      location_name: form.location_name.value.trim(),
      description: form.description.value.trim(),
      default_lat: form.default_lat.value === "" ? null : parseFloat(form.default_lat.value),
      default_lng: form.default_lng.value === "" ? null : parseFloat(form.default_lng.value),
      is_published: form.is_published.checked,
    };
    const res = await fetch(`/api/admin/albums/${alb.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      await refreshSummaryCounts();
      showToast("相册信息已更新");
      renderAlbumsTab();
    }
  });

  // Client-side EXIF + WebP compression -> direct upload to /upload-client
  const dz = editor.querySelector("#upload-dropzone");
  const fileInput = editor.querySelector("#file-input");
  const progressWrap = editor.querySelector("#upload-progress-wrap");
  const statusEl = editor.querySelector("#upload-status");
  const progressFill = editor.querySelector("#upload-progress-fill");

  async function uploadFiles(fileList) {
    const files = [...(fileList || [])].filter((f) => !f.type || f.type.startsWith("image/"));
    if (!files.length) return;
    progressWrap.style.display = "block";
    progressFill.style.width = "0%";

    let okCount = 0;
    let dupCount = 0;
    let errCount = 0;

    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      statusEl.textContent = `正在手机本地压缩并上传 (${i + 1}/${files.length}) · ${file.name}`;
      try {
        const processed = await processImageInBrowser(file);
        const fd = new FormData();
        fd.append("thumb", processed.thumbBlob, `thumb.${processed.meta.ext}`);
        fd.append("medium", processed.mediumBlob, `medium.${processed.meta.ext}`);
        fd.append("meta", JSON.stringify(processed.meta));

        const resp = await fetch(`/api/admin/albums/${encodeURIComponent(alb.slug)}/upload-client`, {
          method: "POST",
          body: fd,
        });
        if (!resp.ok) {
          errCount++;
        } else {
          const data = await resp.json();
          if (data.status === "uploaded") okCount++;
          else if (data.status === "duplicate") dupCount++;
        }
      } catch (err) {
        console.error("Upload failed:", err);
        errCount++;
      }
      progressFill.style.width = `${Math.round(((i + 1) / files.length) * 100)}%`;
    }

    statusEl.textContent = `上传完成：新增 ${okCount} 张，跳过重复 ${dupCount} 张${errCount ? `，失败 ${errCount} 张` : ""}`;
    await refreshSummaryCounts();
    showToast(`上传完成：新增 ${okCount} 张`);
    renderAlbumsTab();
  }

  dz.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => uploadFiles(fileInput.files));
  dz.addEventListener("dragover", (e) => {
    e.preventDefault();
    dz.classList.add("dragover");
  });
  dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
  dz.addEventListener("drop", (e) => {
    e.preventDefault();
    dz.classList.remove("dragover");
    uploadFiles(e.dataTransfer.files);
  });

  // Render album photos
  const grid = editor.querySelector("#album-photos");
  for (const p of alb.photos) {
    const isCover = alb.cover_photo_id === p.id;
    const gpsLabel =
      p.coord_source === "exif"
        ? "GPS: EXIF"
        : p.coord_source === "manual"
        ? "GPS: 手动补标"
        : p.coord_source === "folder_shared"
        ? "GPS: 同文件夹共用"
        : p.coord_source === "album_inherited"
        ? "GPS: 同文件夹共用"
        : "无坐标";

    const card = document.createElement("div");
    card.className = `admin-photo-card ${p.is_visible ? "" : "hidden-photo"}`;
    card.innerHTML = `
      <img src="${p.url_thumb}" loading="lazy" alt="" />
      <div class="photo-card-meta">
        <div class="row-between">
          <span>${(p.taken_at || "").slice(0, 10) || p.filename}</span>
          <span class="badge">${isCover ? "封面" : gpsLabel}</span>
        </div>
        <div class="photo-card-actions">
          <button class="btn btn-sm" data-act="cover" ${isCover ? "disabled" : ""}>设为封面</button>
          <button class="btn btn-sm" data-act="toggle">${p.is_visible ? "隐藏" : "恢复"}</button>
          <button class="btn btn-sm btn-danger" data-act="delete">删除</button>
        </div>
      </div>
    `;

    card.querySelector('[data-act="cover"]').addEventListener("click", async () => {
      await fetch(`/api/admin/albums/${alb.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cover_photo_id: p.id }),
      });
      await refreshSummaryCounts();
      showToast("已更新相册封面");
      renderAlbumsTab();
    });

    card.querySelector('[data-act="toggle"]').addEventListener("click", async () => {
      await fetch(`/api/admin/photos/${p.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_visible: !p.is_visible }),
      });
      await refreshSummaryCounts();
      showToast(p.is_visible ? "已隐藏照片" : "已恢复展示");
      renderAlbumsTab();
    });

    card.querySelector('[data-act="delete"]').addEventListener("click", async () => {
      if (!confirm("确定从云端永久删除这张照片？")) return;
      const res = await fetch(`/api/admin/photos/${p.id}`, { method: "DELETE" });
      if (res.ok) {
        await refreshSummaryCounts();
        showToast("已删除照片");
        renderAlbumsTab();
      } else {
        showToast("删除失败");
      }
    });

    grid.appendChild(card);
  }
}

async function renderGpsWorkbench() {
  destroyPickerMap();
  state.selectedPhotoIds.clear();
  state.pickedLat = null;
  state.pickedLng = null;

  root.innerHTML = `
    <div class="gps-workbench">
      <section class="panel">
        <div class="panel-title">
          <span>待补标 GPS 照片 (${state.missingPhotos.length})</span>
          <div style="display:flex; gap:8px;">
            <button class="btn btn-sm" id="btn-select-all">全选</button>
            <button class="btn btn-sm" id="btn-select-none">清空</button>
          </div>
        </div>
        <p class="picker-hint">勾选同一拍摄地点的一张或多张照片，然后在右侧地图上点击实际拍摄位置即可一键批量写入。</p>
        <div class="admin-photo-grid" id="missing-grid"></div>
      </section>

      <section class="panel">
        <h2 class="panel-title">地图点选坐标</h2>
        <p class="picker-hint" id="picked-coords-label">点击地图任意位置放置图钉（WGS-84）</p>
        <div id="picker-map"></div>
        <div class="form-grid" style="margin-top:14px;">
          <div class="field">
            <label>地点展示名（可选，留空继承相册）</label>
            <input class="input" id="batch-loc-name" placeholder="例如：四川 · 稻城牛奶海" />
          </div>
          <div class="field" style="justify-content:flex-end;">
            <button class="btn btn-primary" id="btn-apply-coords" style="height:36px;">一键写入选中照片</button>
          </div>
        </div>
      </section>
    </div>
  `;

  const grid = root.querySelector("#missing-grid");
  if (!state.missingPhotos.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">所有照片都已具备独立 GPS 坐标！</div>`;
  } else {
    state.missingPhotos.forEach((p) => {
      const card = document.createElement("div");
      card.className = "admin-photo-card";
      card.style.cursor = "pointer";
      card.dataset.id = p.id;
      card.innerHTML = `
        <img src="${p.url_thumb}" loading="lazy" alt="" />
        <div class="photo-card-meta">
          <strong>${p.album_title}</strong>
          <span>${(p.taken_at || "").slice(0, 10)} · ${p.filename}</span>
        </div>
      `;
      card.addEventListener("click", () => {
        if (state.selectedPhotoIds.has(p.id)) {
          state.selectedPhotoIds.delete(p.id);
          card.classList.remove("selected");
        } else {
          state.selectedPhotoIds.add(p.id);
          card.classList.add("selected");
        }
      });
      grid.appendChild(card);
    });
  }

  root.querySelector("#btn-select-all").addEventListener("click", () => {
    grid.querySelectorAll(".admin-photo-card").forEach((c) => {
      state.selectedPhotoIds.add(c.dataset.id);
      c.classList.add("selected");
    });
  });

  root.querySelector("#btn-select-none").addEventListener("click", () => {
    state.selectedPhotoIds.clear();
    grid.querySelectorAll(".admin-photo-card").forEach((c) => c.classList.remove("selected"));
  });

  if (typeof window.maplibregl !== "undefined") {
    state.pickerMap = new window.maplibregl.Map({
      container: "picker-map",
      style: basemapStyle(getResolvedTheme()),
      center: [104.0, 32.0],
      zoom: 4,
      attributionControl: false,
    });
    state.pickerMap.addControl(new window.maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

    state.pickerMap.on("click", (e) => {
      state.pickedLat = Number(e.lngLat.lat.toFixed(6));
      state.pickedLng = Number(e.lngLat.lng.toFixed(6));
      root.querySelector("#picked-coords-label").textContent = `已选坐标：纬度 ${state.pickedLat}，经度 ${state.pickedLng}`;

      if (!state.pickerMarker) {
        state.pickerMarker = new window.maplibregl.Marker({ color: "#e11d48" })
          .setLngLat([state.pickedLng, state.pickedLat])
          .addTo(state.pickerMap);
      } else {
        state.pickerMarker.setLngLat([state.pickedLng, state.pickedLat]);
      }
    });
  }

  root.querySelector("#btn-apply-coords").addEventListener("click", async () => {
    const ids = [...state.selectedPhotoIds];
    if (!ids.length) {
      showToast("请先勾选至少一张照片");
      return;
    }
    if (state.pickedLat === null || state.pickedLng === null) {
      showToast("请先在右侧地图上点击选择坐标");
      return;
    }
    const location_name = root.querySelector("#batch-loc-name").value.trim();
    const res = await fetch("/api/admin/photos/batch-coords", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        photo_ids: ids,
        lat: state.pickedLat,
        lng: state.pickedLng,
        location_name,
      }),
    });
    if (res.ok) {
      const data = await res.json();
      showToast(`已成功为 ${data.updated} 张照片写入 GPS 坐标`);
      await refreshSummaryCounts();
      renderGpsWorkbench();
    }
  });
}

function renderActiveTab() {
  tabsNav.querySelectorAll(".view-tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === state.tab);
  });
  if (state.tab === "gps") {
    renderGpsWorkbench();
  } else {
    renderAlbumsTab();
  }
}

async function bootstrap() {
  initTheme();

  tabsNav.querySelectorAll(".view-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tab = btn.dataset.tab;
      renderActiveTab();
    });
  });

  logoutBtn.addEventListener("click", async () => {
    await fetch("/api/admin/logout", { method: "POST" });
    destroyPickerMap();
    renderLogin();
  });

  const sess = await (await fetch("/api/admin/session")).json();
  if (sess.authenticated) {
    await enterAdmin();
  } else {
    renderLogin();
  }
}

bootstrap();
