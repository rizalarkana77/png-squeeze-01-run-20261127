// png-squeeze: lossless PNG recompressor for make.fun png-squeeze-01-run-20261127.
//
// Reads every instance under /input/<id>/image.png (1280x720 RGBA screenshots)
// and writes a smaller, pixel-identical PNG to /output/<id>/image.png.
//
// Method:
//   1. Decode the input PNG fully (any colour type, bit depth 8).
//   2. Analyse the pixels: distinct colours, opacity, greyness, transparent
//      colour structure.
//   3. Pick the most compact lossless representation the scorer accepts:
//      palette (type 3, <=256 colours, optional tRNS alphas), grey (type 0,
//      optional tRNS), grey+alpha (type 4), RGB (type 2, optional tRNS for a
//      single transparent colour) or RGBA (type 6). A fully transparent
//      pixel keeps its exact colour in every representation used.
//   4. Filter each row adaptively: try all five PNG filters and keep the one
//      with the smallest sum of absolute signed byte values (MSAD).
//   5. Compress with zlib at level 9 under two strategies and keep the
//      smallest stream.
//
// The program is deterministic: every choice depends only on the input
// pixels, never on the clock, the environment or randomness, so two runs
// over the same set write byte-identical answers.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { inflateSync, deflateSync, constants as zc } from "node:zlib";

// ---------------------------------------------------------------- CRC32 ----
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

// --------------------------------------------------------------- decode ----
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function decodePng(buf) {
  if (!buf.subarray(0, 8).equals(PNG_SIG)) throw new Error("not a PNG");
  let width = 0, height = 0, bitDepth = 0, colorType = 0;
  let palette = null, trns = null;
  const idat = [];
  let off = 8;
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error("interlaced input unsupported");
    } else if (type === "PLTE") palette = Buffer.from(data);
    else if (type === "tRNS") trns = Buffer.from(data);
    else if (type === "IDAT") idat.push(Buffer.from(data));
    else if (type === "IEND") break;
    off += 12 + len;
  }
  if (bitDepth !== 8) throw new Error("only bit depth 8 supported");
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error("bad colour type " + colorType);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(stride * height);
  // Unfilter.
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const up = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? px[dst + x - channels] : 0;
      const b = y > 0 ? px[up + x] : 0;
      const c = y > 0 && x >= channels ? px[up + x - channels] : 0;
      let v = raw[src + x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[dst + x] = v & 0xff;
    }
  }
  // Expand to RGBA.
  const rgba = Buffer.alloc(width * height * 4);
  const n = width * height;
  if (colorType === 6) {
    px.copy(rgba);
  } else if (colorType === 2) {
    let tr = -1, tg = -1, tb = -1;
    if (trns && trns.length >= 6) {
      tr = trns.readUInt16BE(0); tg = trns.readUInt16BE(2); tb = trns.readUInt16BE(4);
    }
    for (let i = 0; i < n; i++) {
      const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2];
      rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b;
      rgba[i * 4 + 3] = r === tr && g === tg && b === tb ? 0 : 255;
    }
  } else if (colorType === 0) {
    let tg = -1;
    if (trns && trns.length >= 2) tg = trns.readUInt16BE(0);
    for (let i = 0; i < n; i++) {
      const g = px[i];
      rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = g === tg ? 0 : 255;
    }
  } else if (colorType === 4) {
    for (let i = 0; i < n; i++) {
      const g = px[i * 2];
      rgba[i * 4] = g; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = g;
      rgba[i * 4 + 3] = px[i * 2 + 1];
    }
  } else if (colorType === 3) {
    for (let i = 0; i < n; i++) {
      const idx = px[i];
      rgba[i * 4] = palette[idx * 3];
      rgba[i * 4 + 1] = palette[idx * 3 + 1];
      rgba[i * 4 + 2] = palette[idx * 3 + 2];
      rgba[i * 4 + 3] = trns && idx < trns.length ? trns[idx] : 255;
    }
  }
  return { width, height, rgba };
}

// --------------------------------------------------------------- encode ----
function filterRows(data, width, height, bpp, mode) {
  // data: packed rows of width*bpp bytes. Returns filtered stream with one
  // filter byte per row, each row's filter chosen by the given heuristic
  // over all 5 filters: "msad" = smallest sum of absolute signed byte
  // values; "entropy" = smallest sum of c*log2(c) over the row histogram.
  const stride = width * bpp;
  const out = Buffer.alloc((stride + 1) * height);
  const cand = new Uint8Array(stride);
  const hist = new Int32Array(256);
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const up = row - stride;
    let bestType = 0, bestScore = Infinity;
    let bestRow = null;
    for (let f = 0; f <= 4; f++) {
      let score = 0;
      if (mode === "entropy") hist.fill(0);
      for (let x = 0; x < stride; x++) {
        const a = x >= bpp ? data[row + x - bpp] : 0;
        const b = y > 0 ? data[up + x] : 0;
        const c = y > 0 && x >= bpp ? data[up + x - bpp] : 0;
        let pred = 0;
        if (f === 1) pred = a;
        else if (f === 2) pred = b;
        else if (f === 3) pred = (a + b) >> 1;
        else if (f === 4) {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        const v = (data[row + x] - pred) & 0xff;
        cand[x] = v;
        if (mode === "entropy") hist[v]++;
        else {
          score += v < 128 ? v : 256 - v;
          if (score >= bestScore) break; // early exit: cannot win
        }
      }
      if (mode === "entropy") {
        score = 0;
        for (let i = 0; i < 256; i++) {
          const cnt = hist[i];
          if (cnt > 1) score += cnt * Math.log2(cnt);
        }
      }
      if (score < bestScore) {
        bestScore = score;
        bestType = f;
        bestRow = Buffer.from(cand);
        if (score === 0) break;
      }
    }
    const dst = y * (stride + 1);
    out[dst] = bestType;
    bestRow.copy(out, dst + 1);
  }
  return out;
}

function deflateBest(buf) {
  let best = deflateSync(buf, { level: 9, memLevel: 9, strategy: zc.Z_DEFAULT_STRATEGY });
  const b = deflateSync(buf, { level: 9, memLevel: 9, strategy: zc.Z_FILTERED });
  if (b.length < best.length) best = b;
  const c = deflateSync(buf, { level: 9, memLevel: 9, strategy: zc.Z_RLE });
  if (c.length < best.length) best = c;
  return best;
}

function buildPng(width, height, colorType, extraChunks, rawData, bpp) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  let best = null;
  for (const mode of ["msad", "entropy"]) {
    const filtered = filterRows(rawData, width, height, bpp, mode);
    const idat = deflateBest(filtered);
    const png = Buffer.concat([
      PNG_SIG,
      chunk("IHDR", ihdr),
      ...extraChunks,
      chunk("IDAT", idat),
      chunk("IEND", Buffer.alloc(0)),
    ]);
    if (!best || png.length < best.length) best = png;
  }
  return best;
}

// ------------------------------------------------------------ compress -----
function compressImage(img) {
  const { width, height, rgba } = img;
  const n = width * height;

  // --- analysis ------------------------------------------------------------
  const colorIndex = new Map(); // packed RGBA -> count
  let allOpaque = true;
  let allGrey = true;
  // For RGB/grey tRNS: track colours used with alpha 0 and with alpha 255.
  let transparentColors = new Set(); // packed RGB seen with alpha 0
  let opaqueColors = new Set();      // packed RGB seen with alpha 255
  let hasPartialAlpha = false;
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2], a = rgba[i * 4 + 3];
    const packed = ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
    colorIndex.set(packed, (colorIndex.get(packed) || 0) + 1);
    if (a !== 255) allOpaque = false;
    if (r !== g || g !== b) allGrey = false;
    if (a === 0) transparentColors.add((r << 16) | (g << 8) | b);
    else if (a === 255) opaqueColors.add((r << 16) | (g << 8) | b);
    else hasPartialAlpha = true;
  }
  const distinct = colorIndex.size;

  const candidates = [];

  // --- palette (type 3) ------------------------------------------------------
  if (distinct <= 256) {
    // Two orderings are tried and the smaller file wins: by packed (a,r,g,b)
    // value, so similar colours sit near each other and index deltas under
    // Sub/Paeth stay small; and by descending frequency.
    const byValue = [...colorIndex.keys()].sort((x, y) => x - y);
    const byFreq = [...colorIndex.entries()]
      .sort((x, y) => y[1] - x[1] || x[0] - y[0])
      .map((e) => e[0]);
    for (const entries of [byValue, byFreq]) {
      const indexOf = new Map(entries.map((p, i) => [p, i]));
      const idx = Buffer.alloc(n);
      for (let i = 0; i < n; i++) {
        const packed = ((rgba[i * 4 + 3] << 24) | (rgba[i * 4] << 16) |
          (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2]) >>> 0;
        idx[i] = indexOf.get(packed);
      }
      const plte = Buffer.alloc(entries.length * 3);
      const alphas = Buffer.alloc(entries.length);
      let lastNonOpaque = -1;
      entries.forEach((p, i) => {
        plte[i * 3] = (p >>> 16) & 0xff;
        plte[i * 3 + 1] = (p >>> 8) & 0xff;
        plte[i * 3 + 2] = p & 0xff;
        alphas[i] = (p >>> 24) & 0xff;
        if (alphas[i] !== 255) lastNonOpaque = i;
      });
      const extra = [chunk("PLTE", plte)];
      if (lastNonOpaque >= 0) extra.push(chunk("tRNS", alphas.subarray(0, lastNonOpaque + 1)));
      candidates.push(buildPng(width, height, 3, extra, idx, 1));
    }
  }

  // --- grey family -----------------------------------------------------------
  if (allGrey) {
    if (allOpaque) {
      const g = Buffer.alloc(n);
      for (let i = 0; i < n; i++) g[i] = rgba[i * 4];
      candidates.push(buildPng(width, height, 0, [], g, 1));
    } else if (!hasPartialAlpha && transparentColors.size === 1) {
      const tc = [...transparentColors][0];
      const greyVal = (tc >>> 16) & 0xff;
      if (!opaqueColors.has(tc)) {
        const g = Buffer.alloc(n);
        for (let i = 0; i < n; i++) g[i] = rgba[i * 4];
        const trns = Buffer.alloc(2);
        trns.writeUInt16BE(greyVal, 0);
        candidates.push(buildPng(width, height, 0, [chunk("tRNS", trns)], g, 1));
      }
    }
    if (!allOpaque) {
      const ga = Buffer.alloc(n * 2);
      for (let i = 0; i < n; i++) {
        ga[i * 2] = rgba[i * 4];
        ga[i * 2 + 1] = rgba[i * 4 + 3];
      }
      candidates.push(buildPng(width, height, 4, [], ga, 2));
    }
  }

  // --- RGB (type 2), plain or with tRNS --------------------------------------
  if (allOpaque) {
    const rgb = Buffer.alloc(n * 3);
    for (let i = 0; i < n; i++) {
      rgb[i * 3] = rgba[i * 4];
      rgb[i * 3 + 1] = rgba[i * 4 + 1];
      rgb[i * 3 + 2] = rgba[i * 4 + 2];
    }
    candidates.push(buildPng(width, height, 2, [], rgb, 3));
  } else if (!hasPartialAlpha && transparentColors.size === 1) {
    const tc = [...transparentColors][0];
    if (!opaqueColors.has(tc)) {
      const rgb = Buffer.alloc(n * 3);
      for (let i = 0; i < n; i++) {
        rgb[i * 3] = rgba[i * 4];
        rgb[i * 3 + 1] = rgba[i * 4 + 1];
        rgb[i * 3 + 2] = rgba[i * 4 + 2];
      }
      const trns = Buffer.alloc(6);
      trns.writeUInt16BE((tc >>> 16) & 0xff, 0);
      trns.writeUInt16BE((tc >>> 8) & 0xff, 2);
      trns.writeUInt16BE(tc & 0xff, 4);
      candidates.push(buildPng(width, height, 2, [chunk("tRNS", trns)], rgb, 3));
    }
  }

  // --- RGBA fallback ---------------------------------------------------------
  if (!allOpaque && candidates.length === 0) {
    candidates.push(buildPng(width, height, 6, [], rgba, 4));
  }
  if (candidates.length === 0) {
    // Opaque but somehow no candidate (defensive): plain RGBA.
    candidates.push(buildPng(width, height, 6, [], rgba, 4));
  }

  candidates.sort((a, b) => a.length - b.length);
  return candidates[0];
}

// ----------------------------------------------------------------- main ----
function main() {
  const inputDir = process.argv[2] || "/input";
  const outputDir = process.argv[3] || "/output";
  let ids = [];
  try {
    ids = readdirSync(inputDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    ids = [];
  }
  if (ids.length === 0) {
    for (let i = 1; i <= 8; i++) ids.push("i" + String(i).padStart(3, "0"));
  }
  for (const id of ids) {
    const inPath = join(inputDir, id, "image.png");
    if (!existsSync(inPath)) continue;
    const img = decodePng(readFileSync(inPath));
    const out = compressImage(img);
    const outDir = join(outputDir, id);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "image.png"), out);
  }
}

main();
