/**
 * Lightweight Pure-JS Browser EXIF Parser & Multi-Tier WebP/JPEG Compressor
 * Zero external dependencies — runs cleanly on iPhone Safari, Android Chrome, and Desktop browsers.
 */

function readUint16(view, off, le) {
  return view.getUint16(off, le);
}

function readUint32(view, off, le) {
  return view.getUint32(off, le);
}

function readAscii(view, off, len) {
  let s = "";
  for (let i = 0; i < len && off + i < view.byteLength; i++) {
    const c = view.getUint8(off + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

function readRational(view, off, le) {
  const num = readUint32(view, off, le);
  const den = readUint32(view, off + 4, le);
  return den ? num / den : 0;
}

function dmsToDecimal(d, m, s, ref) {
  let val = d + m / 60 + s / 3600;
  if (ref === "S" || ref === "W") val = -val;
  return Number.isFinite(val) ? Number(val.toFixed(6)) : null;
}

function parseIfd(view, tiffStart, ifdOffset, le) {
  const map = new Map();
  const base = tiffStart + ifdOffset;
  if (base + 2 > view.byteLength) return map;
  const count = readUint16(view, base, le);
  for (let i = 0; i < count; i++) {
    const entry = base + 2 + i * 12;
    if (entry + 12 > view.byteLength) break;
    const tag = readUint16(view, entry, le);
    const type = readUint16(view, entry + 2, le);
    const numValues = readUint32(view, entry + 4, le);
    const valueOffsetField = entry + 8;
    map.set(tag, { type, numValues, valueOffsetField });
  }
  return map;
}

function readIfdString(view, tiffStart, info) {
  if (!info || info.type !== 2) return "";
  const off = info.numValues <= 4 ? info.valueOffsetField : tiffStart + readUint32(view, info.valueOffsetField, false);
  return readAscii(view, off, info.numValues);
}

function readIfdStringEndian(view, tiffStart, info, le) {
  if (!info || info.type !== 2) return "";
  const off = info.numValues <= 4 ? info.valueOffsetField : tiffStart + readUint32(view, info.valueOffsetField, le);
  return readAscii(view, off, info.numValues);
}

/**
 * Extract DateTimeOriginal and GPS coordinates from a JPEG ArrayBuffer.
 */
export function extractJpegExif(arrayBuffer) {
  const result = { taken_at: null, lat: null, lng: null };
  const view = new DataView(arrayBuffer);
  if (view.byteLength < 12 || view.getUint16(0, false) !== 0xffd8) {
    return result;
  }

  let pos = 2;
  while (pos + 4 < view.byteLength) {
    const marker = view.getUint16(pos, false);
    pos += 2;
    if (marker === 0xffda || marker === 0xffd9) break;
    if ((marker & 0xff00) !== 0xff00) break;
    const segLen = view.getUint16(pos, false);
    if (marker === 0xffe1 && pos + 8 < view.byteLength) {
      if (readAscii(view, pos + 2, 4) === "Exif") {
        const tiffStart = pos + 8;
        const byteOrder = readUint16(view, tiffStart, false);
        const le = byteOrder === 0x4949;
        const firstIfd = readUint32(view, tiffStart + 4, le);
        const ifd0 = parseIfd(view, tiffStart, firstIfd, le);

        // DateTime from IFD0 fallback
        const dt0 = readIfdStringEndian(view, tiffStart, ifd0.get(0x0132), le);

        // ExifIFD (0x8769)
        let dtOrig = "";
        const exifPtr = ifd0.get(0x8769);
        if (exifPtr) {
          const exifOff = readUint32(view, exifPtr.valueOffsetField, le);
          const exifIfd = parseIfd(view, tiffStart, exifOff, le);
          dtOrig =
            readIfdStringEndian(view, tiffStart, exifIfd.get(0x9003), le) ||
            readIfdStringEndian(view, tiffStart, exifIfd.get(0x9004), le);
        }
        const rawDt = (dtOrig || dt0 || "").trim();
        const m = rawDt.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
        if (m) {
          result.taken_at = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`;
        }

        // GPS IFD (0x8825)
        const gpsPtr = ifd0.get(0x8825);
        if (gpsPtr) {
          const gpsOff = readUint32(view, gpsPtr.valueOffsetField, le);
          const gpsIfd = parseIfd(view, tiffStart, gpsOff, le);
          const latRef = readIfdStringEndian(view, tiffStart, gpsIfd.get(0x0001), le).trim().toUpperCase();
          const latInfo = gpsIfd.get(0x0002);
          const lngRef = readIfdStringEndian(view, tiffStart, gpsIfd.get(0x0003), le).trim().toUpperCase();
          const lngInfo = gpsIfd.get(0x0004);
          if (latInfo && lngInfo && latInfo.numValues >= 3 && lngInfo.numValues >= 3) {
            const latBase = tiffStart + readUint32(view, latInfo.valueOffsetField, le);
            const lngBase = tiffStart + readUint32(view, lngInfo.valueOffsetField, le);
            if (latBase + 24 <= view.byteLength && lngBase + 24 <= view.byteLength) {
              const lat = dmsToDecimal(
                readRational(view, latBase, le),
                readRational(view, latBase + 8, le),
                readRational(view, latBase + 16, le),
                latRef || "N"
              );
              const lng = dmsToDecimal(
                readRational(view, lngBase, le),
                readRational(view, lngBase + 8, le),
                readRational(view, lngBase + 16, le),
                lngRef || "E"
              );
              if (lat !== null && lng !== null && (Math.abs(lat) > 0.0001 || Math.abs(lng) > 0.0001)) {
                result.lat = lat;
                result.lng = lng;
              }
            }
          }
        }
        return result;
      }
    }
    pos += segLen;
  }
  return result;
}

async function computeSha256Hex(buffer, fallbackStr) {
  if (window.crypto?.subtle) {
    const digest = await window.crypto.subtle.digest("SHA-256", buffer);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  // Simple fallback hash for plain HTTP LAN testing on iOS
  let h = 2166136261;
  const bytes = new Uint8Array(buffer);
  const step = Math.max(1, Math.floor(bytes.length / 4096));
  for (let i = 0; i < bytes.length; i += step) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return `${(h >>> 0).toString(16).padStart(8, "0")}-${fallbackStr.replace(/[^a-z0-9]/gi, "").slice(0, 16)}`;
}

async function loadBitmap(file) {
  if (typeof window.createImageBitmap === "function") {
    try {
      return await window.createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      return await window.createImageBitmap(file);
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function canvasToBlob(canvas, mime, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mime, quality);
  });
}

async function encodeScaled(source, maxEdge, qualityWebp, qualityJpeg) {
  const sw = source.width || source.naturalWidth;
  const sh = source.height || source.naturalHeight;
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, w, h);

  let blob = await canvasToBlob(canvas, "image/webp", qualityWebp);
  let ext = "webp";
  // Safari on older iOS may silently return image/png when encoding image/webp
  if (!blob || blob.type !== "image/webp") {
    blob = await canvasToBlob(canvas, "image/jpeg", qualityJpeg);
    ext = "jpg";
  }
  return { blob, ext, width: w, height: h };
}

function makeLqipDataUrl(source) {
  const sw = source.width || source.naturalWidth;
  const sh = source.height || source.naturalHeight;
  const scale = Math.min(1, 24 / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(source, 0, 0, w, h);
  const webp = canvas.toDataURL("image/webp", 0.55);
  if (webp.startsWith("data:image/webp")) return webp;
  return canvas.toDataURL("image/jpeg", 0.6);
}

/**
 * Process a phone photo entirely in the browser:
 * - Parses EXIF shooting date + GPS coordinates
 * - Computes SHA-256 deduplication hash
 * - Compresses 560px thumb + 1280px medium + 24px LQIP
 */
export async function processImageInBrowser(file) {
  const rawBuffer = await file.arrayBuffer();
  const fileHash = await computeSha256Hex(rawBuffer, `${file.size}_${file.lastModified}_${file.name}`);
  const exif = extractJpegExif(rawBuffer);

  // Fallback to file lastModified if no EXIF DateTimeOriginal
  let takenAt = exif.taken_at;
  if (!takenAt && file.lastModified) {
    takenAt = new Date(file.lastModified).toISOString().slice(0, 19);
  }

  const bitmap = await loadBitmap(file);
  try {
    const [thumbRes, mediumRes] = await Promise.all([
      encodeScaled(bitmap, 560, 0.82, 0.82),
      encodeScaled(bitmap, 1280, 0.86, 0.85),
    ]);
    const lqip = makeLqipDataUrl(bitmap);

    return {
      thumbBlob: thumbRes.blob,
      mediumBlob: mediumRes.blob,
      meta: {
        filename: file.name || "photo.jpg",
        file_hash: fileHash,
        width: mediumRes.width,
        height: mediumRes.height,
        lqip,
        taken_at: takenAt,
        lat: exif.lat,
        lng: exif.lng,
        coord_source: exif.lat !== null && exif.lng !== null ? "exif" : "none",
        ext: mediumRes.ext,
      },
    };
  } finally {
    if (typeof bitmap.close === "function") {
      bitmap.close();
    }
  }
}
