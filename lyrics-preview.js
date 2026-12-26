// ── Full Lyrics Preview (fullscreen) for LyricsEditor ──
// Canvas renderer ported from the clip maker "Full Lyrics" layout, driven live by the editor's
// playback state (lines / currentTime / audio). Preview only: it never modifies the lyrics data.
// Needs: window.getLyricsPreviewContext() (script.js), togglePlay(), seekMs(), jumpLines() (script.js)

(function(){
  'use strict';

  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ───────────────────────── Settings ─────────────────────────
  const LS_KEY = 'lyricseditor_lyricspreview';
  const DEFAULTS = {
    themeId: 'amber',
    customAccent: '#E8A33D',
    customBg: '#14121A',
    textSize: 'md',        // sm | md | lg
    textAlign: 'center',   // left | center | right
    edgeBlur: true,        // soft blur on inactive lines away from the focus line
    wordHighlight: true,   // word-by-word sweep on the current line
    songPart: true,        // Verse / Chorus labels above the first line of a section
    showHeader: true,      // cover + title + artist at the top
    bgBlur: 50,            // 0..100 blurred cover backdrop
    fontPreset: 'space'    // space | inter | mono | serif
  };
  const PERSIST_KEYS = Object.keys(DEFAULTS);
  const S = Object.assign({}, DEFAULTS);
  S.offset = 0; // seconds, session only
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
    if (raw && typeof raw === 'object') PERSIST_KEYS.forEach(k => { if (raw[k] !== undefined && typeof raw[k] === typeof DEFAULTS[k]) S[k] = raw[k]; });
  } catch (e) {}
  function saveSettings() {
    try {
      const o = {}; PERSIST_KEYS.forEach(k => o[k] = S[k]);
      localStorage.setItem(LS_KEY, JSON.stringify(o));
    } catch (e) {}
  }

  // ───────────────────────── Themes ─────────────────────────
  const THEMES = {
    amber:    { name: 'Amber Glow',   bgTop: '#131215', bgBottom: '#0c0b0d', accentFromCover: true, accent: '#E8A33D', cardBg: '#1c1b20', coverFallbackTo: '#232227', titleColor: '#F3F0EA', artistColor: '#9C9AA5', barIdleColor: '#3A3A42' },
    midnight: { name: 'Midnight Blue', bgTop: '#0d1220', bgBottom: '#070a12', accentFromCover: false, accent: '#4D8FE8', cardBg: '#151b2b', coverFallbackTo: '#1b2438', titleColor: '#EAF1FC', artistColor: '#8FA0C2', barIdleColor: '#28324a' },
    mono:     { name: 'Mono Noir',    bgTop: '#141414', bgBottom: '#0a0a0a', accentFromCover: false, accent: '#D8D8D8', cardBg: '#1c1c1c', coverFallbackTo: '#262626', titleColor: '#F5F5F5', artistColor: '#A8A8A8', barIdleColor: '#333333' },
    sunset:   { name: 'Sunset Punch', bgTop: '#1c1013', bgBottom: '#0f0708', accentFromCover: false, accent: '#FF6B5F', cardBg: '#241416', coverFallbackTo: '#2c1a1c', titleColor: '#FFF3EE', artistColor: '#E8ADA3', barIdleColor: '#3d2523' },
    neon:     { name: 'Neon Pulse',   bgTop: '#08120d', bgBottom: '#050a07', accentFromCover: false, accent: '#39FF88', cardBg: '#0f1b14', coverFallbackTo: '#122318', titleColor: '#EAFFF2', artistColor: '#8FCBA5', barIdleColor: '#1f3327' }
  };
  function parseHex6(h) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(h || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function buildCustomTheme(bgHex, accHex) {
    const bg = parseHex6(bgHex) || [20, 18, 26];
    const mix = (a, b, k) => a.map((v, i) => Math.round(v + (b[i] - v) * k));
    const css = c => `rgb(${c[0]},${c[1]},${c[2]})`;
    const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    const lum = 0.2126 * lin(bg[0]) + 0.7152 * lin(bg[1]) + 0.0722 * lin(bg[2]);
    const light = lum > 0.42;
    const WHITE = [255, 255, 255], BLACK = [0, 0, 0];
    const fg = light ? [22, 21, 27] : [244, 242, 238];
    const bgBottom = mix(bg, BLACK, light ? 0.10 : 0.38);
    return {
      name: 'Custom', custom: true, light,
      bgTop: css(bg), bgBottom: css(bgBottom),
      accentFromCover: false, accent: parseHex6(accHex) ? ('#' + String(accHex).replace('#', '')) : '#E8A33D',
      cardBg: css(mix(bg, light ? BLACK : WHITE, light ? 0.06 : 0.07)),
      coverFallbackTo: css(mix(bg, light ? BLACK : WHITE, 0.12)),
      titleColor: css(fg),
      artistColor: css(mix(fg, bg, 0.38)),
      barIdleColor: css(mix(bg, light ? BLACK : WHITE, light ? 0.16 : 0.18)),
      fgRGB: fg.join(','),
      vignette: light ? `rgba(${bgBottom.join(',')},0.72)` : 'rgba(6,6,9,0.72)'
    };
  }
  let _customTheme = null;
  function getTheme() {
    if (S.themeId === 'custom') {
      const key = S.customBg + '|' + S.customAccent;
      if (!_customTheme || _customTheme.key !== key) _customTheme = { key, theme: buildCustomTheme(S.customBg, S.customAccent) };
      return _customTheme.theme;
    }
    return THEMES[S.themeId] || THEMES.amber;
  }
  const fgRgba = (theme, a) => `rgba(${theme.fgRGB || '255,255,255'},${a})`;

  function hexToRgba(color, a) {
    if (!color) return `rgba(232,163,61,${a})`;
    if (color.startsWith('rgb(')) return color.replace('rgb(', 'rgba(').replace(')', ',' + a + ')');
    let c = color.replace('#', '');
    if (c.length === 3) c = c[0] + c[0] + c[1] + c[1] + c[2] + c[2];
    const num = parseInt(c, 16);
    return `rgba(${(num >> 16) & 255},${(num >> 8) & 255},${num & 255},${a})`;
  }

  // ───────────────────────── Fonts ─────────────────────────
  let fontEpoch = 0;
  const customFont = { family: null, face: null, name: '' };
  function fontFamily(role) {
    if (S.fontPreset === 'custom' && customFont.family) return `'${customFont.family}', 'Space Grotesk', 'Inter', sans-serif`;
    if (S.fontPreset === 'inter') return `'Inter', system-ui, sans-serif`;
    if (S.fontPreset === 'mono') return `'JetBrains Mono', monospace`;
    if (S.fontPreset === 'serif') return `Georgia, 'Times New Roman', serif`;
    if (role === 'body') return `'Inter', system-ui, sans-serif`;
    if (role === 'mono') return `'JetBrains Mono', monospace`;
    return `'Space Grotesk', sans-serif`;
  }
  function loadFonts() {
    if (!document.fonts || !document.fonts.load) return;
    const specs = ['700 32px "Space Grotesk"', '600 32px "Space Grotesk"', '500 20px "Inter"', '700 32px "Inter"', '600 32px "Inter"', '500 20px "JetBrains Mono"', '700 32px "JetBrains Mono"'];
    Promise.all(specs.map(s => document.fonts.load(s).catch(() => null))).then(() => { fontEpoch++; invalidate(); });
  }
  if (document.fonts && document.fonts.addEventListener) {
    document.fonts.addEventListener('loadingdone', () => { fontEpoch++; invalidate(); });
  }
  // Custom font file: loaded with the FontFace API, remembered in IndexedDB between sessions
  const FONT_DB = 'LyricsPreviewDB', FONT_STORE = 'kv', FONT_KEY = 'customFont', MAX_FONT_BYTES = 15 * 1024 * 1024;
  function fontDb() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open(FONT_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(FONT_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function fontDbOp(mode, fn) {
    const db = await fontDb();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(FONT_STORE, mode);
        const r = fn(tx.objectStore(FONT_STORE));
        tx.oncomplete = () => resolve(r && r.result);
        tx.onerror = tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }
  function setFontStatus(msg, isError) {
    const el = $('lp-font-status');
    if (!el) return;
    el.textContent = msg || '';
    el.style.color = isError ? '#ff7875' : '';
    el.style.display = msg ? '' : 'none';
  }
  function updateFontUI() {
    const has = !!customFont.family;
    const chip = $('lp-font-custom-chip');
    if (chip) {
      chip.style.display = has ? '' : 'none';
      chip.textContent = has ? customFont.name : '';
      if (has) chip.style.fontFamily = `'${customFont.family}', sans-serif`;
    }
    const rm = $('lp-font-remove');
    if (rm) rm.style.display = has ? '' : 'none';
  }
  async function applyCustomFont(buf, name, makeActive) {
    if (!window.FontFace || !document.fonts) throw new Error('This browser does not support custom fonts.');
    const family = 'LyricsPreviewUserFont_' + Date.now();
    const face = new FontFace(family, buf);
    await face.load();
    if (customFont.face) { try { document.fonts.delete(customFont.face); } catch (e) {} }
    document.fonts.add(face);
    customFont.family = family; customFont.face = face; customFont.name = name;
    if (makeActive) { S.fontPreset = 'custom'; saveSettings(); }
    fontEpoch++; invalidate(); updateFontUI(); syncSettingsUI();
  }
  async function loadCustomFontFile(file) {
    if (!file) return;
    if (file.size > MAX_FONT_BYTES) { setFontStatus('Font file is too large (max 15 MB).', true); return; }
    try {
      const buf = await file.arrayBuffer();
      await applyCustomFont(buf.slice(0), file.name.replace(/\.[^.]+$/, ''), true);
      setFontStatus('Loaded: ' + file.name, false);
      fontDbOp('readwrite', st => st.put({ name: customFont.name, buf }, FONT_KEY)).catch(() => {});
    } catch (e) {
      setFontStatus('Could not load this font file. Use a valid TTF, OTF, WOFF or WOFF2.', true);
    }
  }
  function removeCustomFont() {
    if (customFont.face) { try { document.fonts.delete(customFont.face); } catch (e) {} }
    customFont.family = null; customFont.face = null; customFont.name = '';
    if (S.fontPreset === 'custom') { S.fontPreset = 'space'; saveSettings(); }
    fontEpoch++; invalidate(); updateFontUI(); syncSettingsUI(); setFontStatus('', false);
    fontDbOp('readwrite', st => st.delete(FONT_KEY)).catch(() => {});
  }
  async function restoreCustomFont() {
    try {
      const rec = await fontDbOp('readonly', st => st.get(FONT_KEY));
      if (rec && rec.buf) await applyCustomFont(rec.buf, rec.name || 'Custom font', false);
    } catch (e) { /* nothing stored, or storage unavailable */ }
  }

  const textScale = () => S.textSize === 'sm' ? 0.84 : S.textSize === 'lg' ? 1.18 : 1.0;
  const alignedX = (W, padX, rowW, align) => align === 'left' ? padX : align === 'right' ? W - padX - rowW : (W - rowW) / 2;

  // ───────────────────────── Lyrics data (editor lines → preview lines) ─────────────────────────
  const CLOSE_PUNCT = /^[,.;:!?)\]}%…'"”’»]+$/;
  const OPEN_PUNCT = /^[(\[{“‘«¿¡]+$/;

  function finalizeWords(ws) {
    return ws.map((w, i) => {
      const next = ws[i + 1];
      const noSpace = !next || CLOSE_PUNCT.test(next.text) || OPEN_PUNCT.test(w.text);
      return { text: w.text + (noSpace ? '' : ' '), start: w.start, end: w.end };
    });
  }

  // Contiguous BG words (end→start gap <= 15ms) appear together as one phrase while highlighting per-word;
  // BG words separated by a time gap (> 15ms) split into separate timed blocks so they appear only at their own timestamps.
  const BG_CONTIGUOUS_TOLERANCE = 0.015; // seconds (15ms)

  function buildBgBlocks(bgWords) {
    if (!bgWords || !bgWords.length) return [];
    const sortedBg = bgWords.slice().sort((a, b) => a.start - b.start || a.end - b.end);
    const groups = [];
    let curGroup = [sortedBg[0]];
    let curEnd = sortedBg[0].end;

    for (let i = 1; i < sortedBg.length; i++) {
      const w = sortedBg[i];
      if (w.start - curEnd > BG_CONTIGUOUS_TOLERANCE) {
        groups.push(curGroup);
        curGroup = [w];
        curEnd = w.end;
      } else {
        curGroup.push(w);
        if (w.end > curEnd) curEnd = w.end;
      }
    }
    groups.push(curGroup);

    return groups.map(grp => ({
      start: Math.min(...grp.map(w => w.start)),
      end: Math.max(...grp.map(w => w.end)),
      words: finalizeWords(grp),
      isBg: true,
      bgLines: []
    }));
  }

  function buildData(src) {
    const sorted = (src || []).slice().sort((a, b) => a.startMs - b.startMs);
    const built = [];
    let lastPart = '';
    for (const l of sorted) {
      const lineBg = !!(l.isBackground || l.role === 'x-bg');
      let ws = [];
      if (l.words && l.words.length) {
        for (const w of l.words) {
          const t = (w.text == null ? '' : String(w.text)).trim();
          if (!t || t === '\\') continue;
          ws.push({ text: t, start: w.startMs / 1000, end: w.endMs / 1000, bg: lineBg || !!(w.isBackground || w.role === 'x-bg') });
        }
      } else if ((l.text || '').trim()) {
        // No word blocks: estimate the timing by letter count (long words get more time)
        const rawToks = l.text.trim().split(/\s+/);
        let inParen = false;
        const parsedToks = [];
        for (const rawT of rawToks) {
          let t = rawT;
          let opens = 0, closes = 0;
          while (t.startsWith('(')) { opens++; t = t.slice(1); }
          while (t.endsWith(')')) { closes++; t = t.slice(0, -1); }
          if (opens > 0) inParen = true;
          const isTokBg = lineBg || inParen;
          if (t) parsedToks.push({ text: t, bg: isTokBg });
          if (closes > 0) inParen = false;
        }
        if (parsedToks.length) {
          const s = l.startMs / 1000, e = Math.max(l.endMs / 1000, s + 0.2);
          const wt = parsedToks.map(tk => { let n; try { n = (tk.text.match(/[\p{L}\p{N}]/gu) || []).length; } catch (err) { n = tk.text.length; } return Math.max(1, n); });
          const total = wt.reduce((a, b) => a + b, 0);
          let acc = 0;
          parsedToks.forEach((tk, i) => {
            const ws0 = s + (e - s) * acc / total;
            acc += wt[i];
            ws.push({ text: tk.text, start: ws0, end: s + (e - s) * acc / total, bg: tk.bg });
          });
        }
      }
      if (!ws.length) continue; // empty lines only mark gaps
      ws.forEach(w => { if (!(w.end > w.start)) w.end = w.start + 0.08; });

      const mainW = ws.filter(w => !w.bg);
      const bgW = ws.filter(w => w.bg).map(w => Object.assign({}, w, { text: w.text.replace(/^\(+/, '').replace(/\)+$/, '') })).filter(w => w.text);
      const bgBlocks = buildBgBlocks(bgW);

      if (mainW.length) {
        const start = Math.min(l.startMs / 1000, mainW[0].start);
        const end = Math.max(l.endMs / 1000, mainW[mainW.length - 1].end);
        const line = { start, end, words: finalizeWords(mainW), isBg: false, bgLines: [], part: '' };
        const part = (l.songPart || '').trim();
        if (part && part !== lastPart) line.part = part;
        lastPart = part;
        for (const bgBlock of bgBlocks) {
          line.bgLines.push(bgBlock);
          line.start = Math.min(line.start, bgBlock.start);
          line.end = Math.max(line.end, bgBlock.end);
        }
        built.push(line);
      } else if (bgBlocks.length) {
        for (const bgBlock of bgBlocks) built.push(bgBlock); // standalone background-vocal block(s)
      }
    }
    built.sort((a, b) => a.start - b.start);

    // Attach standalone bg lines to the overlapping main line (same rule as the reference)
    const merged = [];
    for (const cur of built) {
      const prev = merged[merged.length - 1];
      if (cur.isBg && prev && !prev.isBg && cur.start <= prev.end + 0.35) {
        prev.bgLines.push(cur);
        prev.start = Math.min(prev.start, cur.start);
        prev.end = Math.max(prev.end, cur.end);
        continue;
      }
      merged.push(cur);
    }
    for (let i = 0; i < merged.length; i++) {
      const cur = merged[i], next = merged[i + 1];
      if (cur.bgLines && cur.bgLines.length > 1) {
        cur.bgLines.sort((a, b) => a.start - b.start || a.end - b.end);
      }
      if (next && cur.end > next.start + 0.25 && (cur.end - cur.start > 15)) cur.end = next.start;
    }
    return merged;
  }

  // ───────────────────────── Cover (embedded ID3 APIC or uploaded) ─────────────────────────
  const cover = { img: null, accent: '#E8A33D', source: 'none', url: null, audioFile: null, custom: false };

  function averageColor(img) {
    try {
      const c = document.createElement('canvas');
      c.width = 24; c.height = 24;
      const cx = c.getContext('2d');
      cx.drawImage(img, 0, 0, 24, 24);
      const data = cx.getImageData(0, 0, 24, 24).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < data.length; i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
      r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
      const boost = v => clamp(Math.round(v * 1.15 + 10), 0, 255);
      return `rgb(${boost(r)},${boost(g)},${boost(b)})`;
    } catch (e) { return '#E8A33D'; }
  }

  // Embedded cover art. The container is detected from its magic bytes (never from the file extension):
  //   MP3 / ID3v2 (also WAV & AIFF 'ID3 ' chunks, FLAC with a leading ID3 tag) · FLAC · OGG Vorbis / Opus · M4A / MP4
  const MAX_PIC_BYTES = 32 * 1024 * 1024, MAX_MOOV_BYTES = 96 * 1024 * 1024, MAX_OGG_BYTES = 64 * 1024 * 1024;
  const latin1 = new TextDecoder('latin1');
  const u32be = (u, o) => ((u[o] << 24) | (u[o + 1] << 16) | (u[o + 2] << 8) | u[o + 3]) >>> 0;
  const u32le = (u, o) => ((u[o + 3] << 24) | (u[o + 2] << 16) | (u[o + 1] << 8) | u[o]) >>> 0;
  const ascii = (u, o, n) => latin1.decode(u.subarray(o, o + n));
  const syncsafe4 = (u, o) => ((u[o] & 0x7f) << 21) | ((u[o + 1] & 0x7f) << 14) | ((u[o + 2] & 0x7f) << 7) | (u[o + 3] & 0x7f);
  async function readBytes(blob, start, len) { return new Uint8Array(await blob.slice(start, start + len).arrayBuffer()); }
  function concatBytes(parts) {
    let n = 0; for (const p of parts) n += p.length;
    const out = new Uint8Array(n); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function imageBlob(bytes, hintType) {
    if (!bytes || bytes.length < 8) return null;
    let type = /^image\//.test(hintType || '') ? hintType : '';
    if (bytes[0] === 0xFF && bytes[1] === 0xD8) type = 'image/jpeg';
    else if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) type = 'image/png';
    else if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) type = 'image/gif';
    else if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') type = 'image/webp';
    else if (bytes[0] === 0x42 && bytes[1] === 0x4D) type = 'image/bmp';
    return type ? new Blob([bytes], { type }) : null;
  }
  // Prefer the "front cover" picture (type 3), otherwise the first one found
  const pickPicture = list => list.find(x => x.picType === 3) || list[0] || null;

  // ID3v2 (MP3, and WAV/AIFF ID3 chunks) — `blob` must start with the 'ID3' header
  async function coverFromId3(blob) {
    const head = await readBytes(blob, 0, 10);
    if (head.length < 10 || ascii(head, 0, 3) !== 'ID3') return null;
    const ver = head[3], flags = head[5];
    const size = syncsafe4(head, 6);
    const u8 = await readBytes(blob, 10, size);
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let off = 0;
    if (ver >= 3 && (flags & 0x40) && u8.length > 4) off += (ver === 4 ? syncsafe4(u8, 0) : dv.getUint32(0, false) + 4);
    const pics = [];
    while (off + (ver === 2 ? 6 : 10) <= u8.length) {
      let id, fsz, hdr;
      if (ver === 2) { id = ascii(u8, off, 3); fsz = (u8[off + 3] << 16) | (u8[off + 4] << 8) | u8[off + 5]; hdr = 6; }
      else { id = ascii(u8, off, 4); fsz = ver === 4 ? syncsafe4(u8, off + 4) : dv.getUint32(off + 4, false); hdr = 10; }
      if (!id || id.charCodeAt(0) === 0 || fsz <= 0 || off + hdr + fsz > u8.length) break;
      if (id === 'APIC' || id === 'PIC') {
        const end = off + hdr + fsz;
        let p = off + hdr;
        const enc = u8[p++];
        let mime = '';
        if (ver === 2) { mime = 'image/' + (ascii(u8, p, 3) === 'PNG' ? 'png' : 'jpeg'); p += 3; }
        else { const m0 = p; while (p < end && u8[p] !== 0) p++; mime = ascii(u8, m0, p - m0); p++; }
        const picType = u8[p++];
        if (enc === 1 || enc === 2) { while (p + 1 < end && !(u8[p] === 0 && u8[p + 1] === 0)) p += 2; p += 2; }
        else { while (p < end && u8[p] !== 0) p++; p++; }
        if (p < end) pics.push({ picType, mime, data: u8.subarray(p, end) });
      }
      off += hdr + fsz;
    }
    const best = pickPicture(pics);
    return best ? imageBlob(best.data, best.mime) : null;
  }

  // FLAC "PICTURE" structure — shared by FLAC metadata blocks and Ogg METADATA_BLOCK_PICTURE comments
  function parseFlacPicture(u) {
    try {
      let p = 0;
      const picType = u32be(u, p); p += 4;
      const mimeLen = u32be(u, p); p += 4;
      const mime = ascii(u, p, mimeLen); p += mimeLen;
      const descLen = u32be(u, p); p += 4 + descLen;
      p += 16; // width, height, colour depth, indexed colours
      const dataLen = u32be(u, p); p += 4;
      if (dataLen <= 0 || p + dataLen > u.length) return null;
      return { picType, mime, data: u.subarray(p, p + dataLen) };
    } catch (e) { return null; }
  }
  async function coverFromFlac(file, start) {
    let o = start + 4;
    const pics = [];
    for (let n = 0; n < 256; n++) {
      const h = await readBytes(file, o, 4);
      if (h.length < 4) break;
      const last = !!(h[0] & 0x80), type = h[0] & 0x7f, len = (h[1] << 16) | (h[2] << 8) | h[3];
      if (type === 6 && len > 32 && len < MAX_PIC_BYTES) {
        const pic = parseFlacPicture(await readBytes(file, o + 4, len));
        if (pic) pics.push(pic);
      }
      o += 4 + len;
      if (last) break;
    }
    const best = pickPicture(pics);
    return best ? imageBlob(best.data, best.mime) : null;
  }

  // Ogg Vorbis / Opus: the 2nd logical packet holds the Vorbis comments (it may span many pages)
  async function coverFromOgg(file) {
    let o = 0, pages = 0, cur = [];
    const packets = [];
    while (packets.length < 2 && pages++ < 20000 && o < MAX_OGG_BYTES) {
      const h = await readBytes(file, o, 27);
      if (h.length < 27 || ascii(h, 0, 4) !== 'OggS') break;
      const nseg = h[26];
      const segs = await readBytes(file, o + 27, nseg);
      let bodyLen = 0; for (const v of segs) bodyLen += v;
      const body = await readBytes(file, o + 27 + nseg, bodyLen);
      let p = 0;
      for (const lace of segs) {
        cur.push(body.subarray(p, p + lace)); p += lace;
        if (lace < 255) { packets.push(concatBytes(cur)); cur = []; if (packets.length >= 2) break; }
      }
      o += 27 + nseg + bodyLen;
    }
    if (packets.length < 2) return null;
    const pk = packets[1];
    let p;
    if (pk[0] === 3 && ascii(pk, 1, 6) === 'vorbis') p = 7;
    else if (ascii(pk, 0, 8) === 'OpusTags') p = 8;
    else return null;
    p += 4 + u32le(pk, p);            // vendor string
    const count = u32le(pk, p); p += 4;
    const pics = [];
    for (let i = 0; i < count && p + 4 <= pk.length; i++) {
      const len = u32le(pk, p); p += 4;
      if (p + len > pk.length) break;
      let eq = -1;
      for (let k = p, lim = Math.min(p + len, p + 40); k < lim; k++) { if (pk[k] === 0x3D) { eq = k; break; } }
      if (eq > p) {
        const key = ascii(pk, p, eq - p).toUpperCase();
        if (key === 'METADATA_BLOCK_PICTURE' || key === 'COVERART') {
          try {
            const bin = atob(ascii(pk, eq + 1, p + len - eq - 1).replace(/\s+/g, ''));
            const bytes = new Uint8Array(bin.length);
            for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
            if (key === 'COVERART') pics.push({ picType: 3, mime: '', data: bytes });
            else { const pic = parseFlacPicture(bytes); if (pic) pics.push(pic); }
          } catch (e) { /* malformed base64 — ignore this comment */ }
        }
      }
      p += len;
    }
    const best = pickPicture(pics);
    return best ? imageBlob(best.data, best.mime) : null;
  }

  // MP4 / M4A: moov → udta → meta → ilst → covr → data
  function mp4Find(u, start, end, path) {
    const [first, ...rest] = path;
    let o = start;
    while (o + 8 <= end) {
      let size = u32be(u, o), hdr = 8;
      const type = ascii(u, o + 4, 4);
      if (size === 1) { size = u32be(u, o + 8) * 4294967296 + u32be(u, o + 12); hdr = 16; }
      else if (size === 0) size = end - o;
      if (size < hdr || o + size > end) break;
      if (type === first) {
        let bs = o + hdr;
        const be = o + size;
        if (type === 'meta' && ascii(u, bs + 8, 4) === 'hdlr') bs += 4; // iTunes-style meta is a FullBox
        if (!rest.length) return [bs, be];
        const r = mp4Find(u, bs, be, rest);
        if (r) return r;
      }
      o += size;
    }
    return null;
  }
  async function coverFromMp4(file) {
    let o = 0;
    const total = file.size;
    while (o + 8 <= total) {
      const h = await readBytes(file, o, 16);
      let size = u32be(h, 0), hdr = 8;
      const type = ascii(h, 4, 4);
      if (size === 1) { size = u32be(h, 8) * 4294967296 + u32be(h, 12); hdr = 16; }
      else if (size === 0) size = total - o;
      if (size < hdr) break;
      if (type === 'moov') {
        if (size > MAX_MOOV_BYTES) return null;
        const u = await readBytes(file, o + hdr, size - hdr);
        const covr = mp4Find(u, 0, u.length, ['udta', 'meta', 'ilst', 'covr']) || mp4Find(u, 0, u.length, ['meta', 'ilst', 'covr']);
        if (!covr) return null;
        const data = mp4Find(u, covr[0], covr[1], ['data']);
        if (!data) return null;
        return imageBlob(u.subarray(data[0] + 8, data[1]), ''); // skip the 8-byte type/locale prefix of a 'data' box
      }
      o += size;
    }
    return null;
  }

  // WAV (RIFF, little-endian) and AIFF (FORM, big-endian) can carry an 'ID3 ' chunk
  async function coverFromRiffLike(file, bigEndian) {
    let o = 12;
    for (let n = 0; n < 1000 && o + 8 <= file.size; n++) {
      const h = await readBytes(file, o, 8);
      const id = ascii(h, 0, 4).toLowerCase();
      const len = bigEndian ? u32be(h, 4) : u32le(h, 4);
      if (id === 'id3 ') return coverFromId3(file.slice(o + 8, o + 8 + len));
      o += 8 + len + (len & 1);
    }
    return null;
  }

  async function extractEmbeddedCover(file) {
    try {
      const head = await readBytes(file, 0, 12);
      const tag = ascii(head, 0, 4);
      if (tag.slice(0, 3) === 'ID3') {
        const viaId3 = await coverFromId3(file);
        if (viaId3) return viaId3;
        // Some FLAC / other streams are prefixed with an ID3v2 tag that holds no picture
        const tagEnd = 10 + syncsafe4(head, 6) + ((head[5] & 0x10) ? 10 : 0);
        const after = await readBytes(file, tagEnd, 12);
        return ascii(after, 0, 4) === 'fLaC' ? coverFromFlac(file, tagEnd) : null;
      }
      if (tag === 'fLaC') return await coverFromFlac(file, 0);
      if (tag === 'OggS') return await coverFromOgg(file);
      if (ascii(head, 4, 4) === 'ftyp') return await coverFromMp4(file);
      if (tag === 'RIFF' && ascii(head, 8, 4) === 'WAVE') return await coverFromRiffLike(file, false);
      if (tag === 'FORM' && /^AIF[FC]$/.test(ascii(head, 8, 4))) return await coverFromRiffLike(file, true);
    } catch (e) { console.warn('Cover extraction failed', e); }
    return null;
  }

  function setCoverFromBlob(blob, source) {
    return new Promise(resolve => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        if (cover.url) URL.revokeObjectURL(cover.url);
        cover.url = url; cover.img = img; cover.accent = averageColor(img); cover.source = source;
        invalidate(); updateCoverUI(); resolve(true);
      };
      img.onerror = () => { URL.revokeObjectURL(url); resolve(false); };
      img.src = url;
    });
  }
  function clearCover() {
    if (cover.url) URL.revokeObjectURL(cover.url);
    cover.url = null; cover.img = null; cover.source = 'none'; cover.accent = '#E8A33D';
    invalidate(); updateCoverUI();
  }
  async function syncEmbeddedCover(file) {
    if (cover.custom || file === cover.audioFile) return;
    cover.audioFile = file;
    if (!file) { clearCover(); return; }
    const blob = await extractEmbeddedCover(file);
    if (cover.audioFile !== file || cover.custom) return;
    if (blob) { if (!(await setCoverFromBlob(blob, 'embedded'))) clearCover(); }
    else clearCover();
  }
  function updateCoverUI() {
    const el = $('lp-cover-status');
    if (el) el.textContent = cover.source === 'custom' ? 'Custom image' : cover.source === 'embedded' ? 'Embedded in audio file' : 'None';
    const rm = $('lp-cover-remove');
    if (rm) rm.style.display = cover.source === 'none' ? 'none' : '';
  }

  // ───────────────────────── Waveform peaks (from the editor's decoded audio) ─────────────────────────
  const BUCKETS = 56;
  let _peaks = { buf: null, data: new Float32Array(BUCKETS) };
  function getPeaks(audioBuffer) {
    if (!audioBuffer) return _peaks.buf ? (_peaks = { buf: null, data: new Float32Array(BUCKETS) }).data : _peaks.data;
    if (_peaks.buf === audioBuffer) return _peaks.data;
    const ch = audioBuffer.getChannelData(0);
    const per = Math.floor(ch.length / BUCKETS) || 1;
    const stride = Math.max(1, Math.floor(per / 600));
    const out = new Float32Array(BUCKETS);
    let max = 0;
    for (let b = 0; b < BUCKETS; b++) {
      let m = 0;
      for (let i = b * per, e = Math.min(ch.length, i + per); i < e; i += stride) { const v = Math.abs(ch[i]); if (v > m) m = v; }
      out[b] = m; if (m > max) max = m;
    }
    for (let b = 0; b < BUCKETS; b++) out[b] = max > 0 ? Math.pow(out[b] / max, 0.7) : 0;
    _peaks = { buf: audioBuffer, data: out };
    return out;
  }

  // ───────────────────────── Canvas helpers ─────────────────────────
  const easeOutCubic = x => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
  const easeInOutQuad = x => { x = clamp(x, 0, 1); return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; };
  const easeSine = x => 0.5 - 0.5 * Math.cos(Math.PI * clamp(x, 0, 1));

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function drawEllipsisText(ctx, text, x, y, maxW) {
    if (!text) return;
    if (ctx.measureText(text).width <= maxW) { ctx.fillText(text, x, y); return; }
    let lo = 0, hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid; else hi = mid - 1;
    }
    ctx.fillText(text.slice(0, lo) + '…', x, y);
  }

  function bgBlurPx(W, H) { return (clamp(Number(S.bgBlur) || 0, 0, 100) / 100) * 140 * (Math.max(W, H) / 1920); }
  function bgFilter(W, H, brightness, saturate) {
    const b = bgBlurPx(W, H);
    return (b > 0.4 ? `blur(${b.toFixed(1)}px) ` : '') + `brightness(${brightness}) saturate(${saturate})`;
  }
  function drawBlurBackdrop(ctx, W, H, img, brightness, saturate, alpha) {
    ctx.save();
    const maxDim = Math.max(W, H) * 1.45;
    const ir = img.width / img.height;
    let gw = maxDim, gh = maxDim;
    if (ir > 1) gw = maxDim * ir; else if (ir < 1) gh = maxDim / ir;
    ctx.filter = bgFilter(W, H, brightness, saturate);
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, (W - gw) / 2, (H - gh) / 2, gw, gh);
    ctx.filter = 'none';
    ctx.restore();
  }

  let _backdrop = null;
  function getBackdrop(W, H, theme, accent) {
    const key = [W, H, S.themeId, S.customBg, accent, S.bgBlur, cover.url || ''].join('|');
    if (_backdrop && _backdrop.key === key) return _backdrop.canvas;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const x = c.getContext('2d');
    const bg = x.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, theme.bgTop);
    bg.addColorStop(1, theme.bgBottom);
    x.fillStyle = bg;
    x.fillRect(0, 0, W, H);
    if (cover.img) {
      if (theme.light) drawBlurBackdrop(x, W, H, cover.img, 1.05, 1.0, 0.32);
      else drawBlurBackdrop(x, W, H, cover.img, 0.42, 1.35, 0.85);
    }
    const rad = x.createRadialGradient(W * 0.5, H * 0.42, Math.min(W, H) * 0.08, W * 0.5, H * 0.42, Math.max(W, H) * 0.85);
    rad.addColorStop(0, hexToRgba(accent, 0.22));
    rad.addColorStop(1, theme.vignette || 'rgba(6,6,9,0.72)');
    x.fillStyle = rad;
    x.fillRect(0, 0, W, H);
    _backdrop = { key, canvas: c };
    return c;
  }

  function wordMetrics(ctx, w, fontKey) {
    if (w._ck !== fontKey || w._ep !== fontEpoch) {
      ctx.font = fontKey;
      w._cw = ctx.measureText(w.text).width;
      w._ct = ctx.measureText(w.text.replace(/\s+$/, '')).width;
      w._ck = fontKey; w._ep = fontEpoch;
    }
    return w;
  }
  function wrapWords(ctx, words, maxWidth, fontKey) {
    const rows = [];
    let cur = [], curW = 0;
    for (const w of words) {
      const ww = fontKey ? wordMetrics(ctx, w, fontKey)._cw : ctx.measureText(w.text).width;
      if (cur.length > 0 && (curW + ww) > maxWidth) { rows.push({ words: cur, width: curW }); cur = [w]; curW = ww; }
      else { cur.push(w); curW += ww; }
    }
    if (cur.length) rows.push({ words: cur, width: curW });
    return rows;
  }

  let _layer = null;
  function getLayer(W, h) {
    if (!_layer || _layer.c.width !== W || _layer.c.height !== h) {
      const c = document.createElement('canvas');
      c.width = W; c.height = h;
      _layer = { c, x: c.getContext('2d') };
    }
    return _layer;
  }
  let _scratch = null;
  function getScratch(W, h) {
    if (!_scratch || _scratch.c.width !== W || _scratch.c.height < h) {
      const c = document.createElement('canvas');
      c.width = W; c.height = Math.max(h, 256);
      _scratch = { c, x: c.getContext('2d'), top: 0, h: 0 };
    }
    _scratch.x.clearRect(0, 0, W, h);
    return _scratch;
  }

  // ───────────────────────── Renderer ─────────────────────────
  let layout = { footer: null };

  function renderFrame(ctx, W, H, o) {
    const trackTime = o.trackTime + (S.offset || 0);
    const tGlobal = o.tGlobal || 0;
    const theme = getTheme();
    const accent = theme.accentFromCover ? cover.accent : theme.accent;
    const displayFont = fontFamily('display'), bodyFont = fontFamily('body'), monoFont = fontFamily('mono');
    const scale = textScale();
    const align = S.textAlign || 'center';

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(getBackdrop(W, H, theme, accent), 0, 0);

    // Header: cover + title + artist
    const landscape = (W / H) > 1.2;
    const padX = W * (landscape ? 0.065 : 0.075);
    const topY = H * (landscape ? 0.065 : 0.052);
    const thumbSize = Math.round(Math.min(W, H) * (landscape ? 0.095 : 0.078));

    if (S.showHeader) {
      ctx.save();
      roundRectPath(ctx, padX, topY, thumbSize, thumbSize, thumbSize * 0.18);
      ctx.fillStyle = theme.cardBg;
      ctx.fill();
      ctx.clip();
      if (cover.img) {
        const img = cover.img, ir = img.width / img.height;
        let dw = thumbSize, dh = thumbSize, dx = padX, dy = topY;
        if (ir > 1) { dw = thumbSize * ir; dx = padX - (dw - thumbSize) / 2; }
        else if (ir < 1) { dh = thumbSize / ir; dy = topY - (dh - thumbSize) / 2; }
        ctx.drawImage(img, dx, dy, dw, dh);
      } else {
        ctx.fillStyle = hexToRgba(accent, 0.85);
        ctx.fillRect(padX, topY, thumbSize, thumbSize);
        ctx.fillStyle = '#fff';
        ctx.font = `${Math.round(thumbSize * 0.46)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('♪', padX + thumbSize / 2, topY + thumbSize / 2 + 1);
      }
      ctx.restore();

      const metaX = padX + thumbSize + thumbSize * 0.28;
      const metaMaxW = Math.max(40, W - metaX - padX);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.font = `700 ${Math.round(Math.min(W, H) * (landscape ? 0.036 : 0.030))}px ${displayFont}`;
      ctx.fillStyle = theme.titleColor;
      drawEllipsisText(ctx, o.title || 'Untitled', metaX, topY + thumbSize * 0.44, metaMaxW);
      ctx.font = `500 ${Math.round(Math.min(W, H) * (landscape ? 0.027 : 0.023))}px ${bodyFont}`;
      ctx.fillStyle = theme.artistColor;
      drawEllipsisText(ctx, o.artist || '', metaX, topY + thumbSize * 0.84, metaMaxW);
    }

    // Lyrics viewport (rounded to integer pixels so offscreen layer compositing stays crisp)
    const lyricsTop = Math.round(S.showHeader ? topY + thumbSize + H * 0.035 : H * 0.07);
    const lyricsBottom = Math.round(H - H * (landscape ? 0.155 : 0.135));
    const lyricsAreaH = Math.max(80, lyricsBottom - lyricsTop);
    const focalY = lyricsTop + lyricsAreaH * 0.44;
    const maxLineW = W - padX * 2;
    const baseLyricSize = Math.max(18, Math.round(Math.min(W, H) * (landscape ? 0.064 : 0.054) * scale));
    const lines = o.lines;

    if (!lines || !lines.length) {
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `600 ${Math.round(baseLyricSize * 0.65)}px ${displayFont}`;
      ctx.fillStyle = fgRgba(theme, 0.45);
      ctx.fillText('No lyrics loaded yet', W / 2, focalY);
      ctx.restore();
    } else {
      const LEAD = 0.4, SCROLL_DUR = 0.8, INTERLUDE_GAP = 2.6;
      const nLines = lines.length;
      const stopOf = i => lines[i].end;

      let activeIdx = 0;
      for (let i = 0; i < nLines; i++) { if (trackTime >= lines[i].start) activeIdx = i; else break; }

      let scrollAnchor = 0;
      for (let j = 1; j < nLines; j++) {
        const gapBefore = lines[j].start - lines[j - 1].end;
        const glideStart = gapBefore > INTERLUDE_GAP ? (lines[j - 1].end + 0.4) : (lines[j].start - LEAD);
        const x = (trackTime - glideStart) / SCROLL_DUR;
        if (x <= 0) break;
        scrollAnchor += easeSine(x);
      }

      let interludeAmt = 0, interludeProgress = 0, isIntro = false;
      if (trackTime < lines[0].start) {
        if (lines[0].start > 2.2) {
          isIntro = true;
          interludeAmt = easeSine(trackTime / 0.45) * easeSine((lines[0].start - LEAD - trackTime) / 0.45);
          interludeProgress = clamp(trackTime / Math.max(0.5, lines[0].start - LEAD), 0, 1);
        }
      } else {
        const cur = lines[activeIdx], next = lines[activeIdx + 1];
        if (next) {
          const gapDur = next.start - cur.end;
          if (gapDur > INTERLUDE_GAP) {
            interludeAmt = easeSine((trackTime - (cur.end + 0.4)) / 0.5) * easeSine((next.start - LEAD - trackTime) / 0.45);
            interludeProgress = clamp((trackTime - cur.end) / gapDur, 0, 1);
          }
        }
      }
      const isInterlude = interludeAmt > 0.01;
      const nextIdx = isIntro ? 0 : activeIdx + 1;
      const lineGap = baseLyricSize * 0.72;

      // Lyrics are drawn on their own layer so top/bottom edges fade instead of being cut off
      const outCtx = ctx;
      const lyrLayer = getLayer(W, Math.ceil(lyricsAreaH));
      const lctx = lyrLayer.x;
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.clearRect(0, 0, W, lyrLayer.c.height);
      lctx.save();
      lctx.translate(0, -lyricsTop);
      lctx.beginPath();
      lctx.rect(0, lyricsTop, W, lyricsAreaH);
      lctx.clip();
      ctx = lctx;

      const startWin = Math.max(0, activeIdx - 6);
      const endWin = Math.min(lines.length - 1, activeIdx + 7);
      const measured = [];
      for (let i = startWin; i <= endWin; i++) {
        const lineObj = lines[i];
        const lineStop = stopOf(i);
        const isCurrent = trackTime >= lineObj.start && trackTime < lineStop;
        let act;
        if (trackTime < lineObj.start) act = easeSine((trackTime - (lineObj.start - 0.3)) / 0.3);
        else if (trackTime < lineStop) act = 1;
        else act = 1 - easeSine((trackTime - lineStop) / 0.3);

        let standaloneBgVis = 1;
        if (lineObj.isBg) {
          let fadeIn = 0.24, fadeOut = 0.28;
          const prevL = i > 0 ? lines[i - 1] : null;
          const nextL = i + 1 < lines.length ? lines[i + 1] : null;
          if (prevL && prevL.isBg && lineObj.start >= prevL.end) {
            fadeIn = Math.min(fadeIn, Math.max(0.03, (lineObj.start - prevL.end) * 0.48));
          }
          if (nextL && nextL.isBg && nextL.start >= lineObj.end) {
            fadeOut = Math.min(fadeOut, Math.max(0.03, (nextL.start - lineObj.end) * 0.48));
          }
          if (trackTime >= lineObj.start - fadeIn && trackTime <= lineObj.end + fadeOut) {
            if (trackTime < lineObj.start) standaloneBgVis = easeOutCubic((trackTime - (lineObj.start - fadeIn)) / fadeIn);
            else if (trackTime > lineObj.end) standaloneBgVis = 1 - easeInOutQuad((trackTime - lineObj.end) / fadeOut);
            else standaloneBgVis = 1;
          } else standaloneBgVis = 0;
          if (standaloneBgVis <= 0.01) continue;
        }

        const wrapSize = lineObj.isBg ? Math.max(11, Math.round(baseLyricSize * 0.5)) : baseLyricSize;
        const fSize = lineObj.isBg ? wrapSize : baseLyricSize * (0.86 + 0.14 * act);
        const wScale = fSize / wrapSize;
        const wrapFont = `${lineObj.isBg ? 600 : 700} ${wrapSize}px ${displayFont}`;
        ctx.font = wrapFont;
        const rows = wrapWords(ctx, lineObj.words, maxLineW, wrapFont);
        let blockH = rows.length * (fSize * 1.24) * (lineObj.isBg ? standaloneBgVis : 1);

        const partText = (S.songPart && !lineObj.isBg && lineObj.part) ? String(lineObj.part).toUpperCase() : '';
        const partSize = Math.max(11, Math.round(baseLyricSize * 0.34));
        const partH = partText ? partSize * 1.25 + partSize * 0.45 : 0;
        blockH += partH;

        const measuredBg = [];
        if (lineObj.bgLines && lineObj.bgLines.length > 0) {
          const bgSize = Math.max(11, Math.round(baseLyricSize * 0.5));
          const bgRowStep = bgSize * 1.22;
          ctx.font = `600 ${bgSize}px ${displayFont}`;
          const bgs = lineObj.bgLines;
          for (let bi = 0; bi < bgs.length; bi++) {
            const bgLine = bgs[bi];
            const prevBg = bi > 0 ? bgs[bi - 1] : null;
            const nextBg = bi + 1 < bgs.length ? bgs[bi + 1] : null;
            let fadeIn = 0.24, fadeOut = 0.28;
            if (prevBg && bgLine.start >= prevBg.end) {
              fadeIn = Math.min(fadeIn, Math.max(0.03, (bgLine.start - prevBg.end) * 0.48));
            }
            if (nextBg && nextBg.start >= bgLine.end) {
              fadeOut = Math.min(fadeOut, Math.max(0.03, (nextBg.start - bgLine.end) * 0.48));
            }
            let vis = 0;
            if (trackTime >= bgLine.start - fadeIn && trackTime <= bgLine.end + fadeOut) {
              if (trackTime < bgLine.start) vis = easeOutCubic((trackTime - (bgLine.start - fadeIn)) / fadeIn);
              else if (trackTime > bgLine.end) vis = 1 - easeInOutQuad((trackTime - bgLine.end) / fadeOut);
              else vis = 1;
            }
            if (vis > 0.01) {
              const bgRows = wrapWords(ctx, bgLine.words, maxLineW * 0.92);
              const bgH = bgRows.length * bgRowStep;
              const bgGap = bgSize * 0.35;
              blockH += (bgH + bgGap) * vis;
              measuredBg.push({ bgLine, bgRows, bgSize, bgRowStep, bgH, bgGap, vis });
            }
          }
        }
        measured.push({ idx: i, line: lineObj, rows, fSize, wScale, wrapFont, act, partText, partSize, partH, blockH, isCurrent, measuredBg, standaloneBgVis });
      }

      let anchorEntryPos = -1;
      const aFloor = Math.floor(scrollAnchor);
      for (let k = 0; k < measured.length; k++) { if (measured[k].idx <= aFloor) anchorEntryPos = k; else break; }
      if (anchorEntryPos < 0) anchorEntryPos = 0;
      let fracAnchor = 0;
      if (anchorEntryPos + 1 < measured.length) {
        const span = measured[anchorEntryPos + 1].idx - measured[anchorEntryPos].idx;
        fracAnchor = clamp((scrollAnchor - measured[anchorEntryPos].idx) / span, 0, 1);
      }

      if (measured.length > 0) {
        const yCenters = new Array(measured.length);
        yCenters[anchorEntryPos] = focalY;
        for (let k = anchorEntryPos - 1; k >= 0; k--) yCenters[k] = yCenters[k + 1] - (measured[k + 1].blockH / 2 + lineGap + measured[k].blockH / 2);
        for (let k = anchorEntryPos + 1; k < measured.length; k++) yCenters[k] = yCenters[k - 1] + (measured[k - 1].blockH / 2 + lineGap + measured[k].blockH / 2);
        if (fracAnchor > 0 && anchorEntryPos + 1 < measured.length) {
          const shift = (yCenters[anchorEntryPos + 1] - yCenters[anchorEntryPos]) * fracAnchor;
          for (let k = 0; k < measured.length; k++) yCenters[k] -= shift;
        }

        // Instrumental pulsing dots right above the upcoming line
        if (isInterlude) {
          const dotR = Math.max(4, baseLyricSize * 0.14);
          const dotSpacing = dotR * 3.4;
          let nk = -1;
          for (let k = 0; k < measured.length; k++) { if (measured[k].idx >= nextIdx) { nk = k; break; } }
          const makeRoom = (dotR * 2 + lineGap * 0.3) * interludeAmt;
          for (let k = 0; k < measured.length; k++) { if (measured[k].idx < nextIdx) yCenters[k] -= makeRoom; }
          if (nk >= 0) {
            const dotY = yCenters[nk] - measured[nk].blockH / 2 - lineGap * 0.5 - dotR;
            const dotCx = align === 'left' ? padX + dotR + dotSpacing : (align === 'right' ? W - padX - dotR - dotSpacing : W / 2);
            for (let d = 0; d < 3; d++) {
              const pulse = 0.5 + 0.5 * Math.sin(tGlobal * 3.2 - d * 0.65);
              const filled = interludeProgress >= (d / 3);
              ctx.save();
              ctx.globalAlpha = interludeAmt;
              ctx.beginPath();
              ctx.arc(dotCx + (d - 1) * dotSpacing, dotY, dotR * (0.85 + 0.25 * pulse), 0, Math.PI * 2);
              ctx.fillStyle = filled ? accent : fgRgba(theme, 0.28);
              if (filled) { ctx.shadowColor = hexToRgba(accent, 0.45); ctx.shadowBlur = dotR * 1.6; }
              ctx.fill();
              ctx.restore();
            }
          }
        }

        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        for (let k = 0; k < measured.length; k++) {
          const item = measured[k];
          const cy = yCenters[k];
          if (cy + item.blockH / 2 < lyricsTop - 20 || cy - item.blockH / 2 > lyricsBottom + 20) continue;

          const distFrac = clamp(Math.abs(cy - focalY) / (lyricsAreaH * 0.52), 0, 1);
          const edgeAlpha = (1 - Math.pow(distFrac, 1.8) * 0.85) * (item.line.isBg ? item.standaloneBgVis : 1);
          if (edgeAlpha <= 0.01) continue;

          const inactiveBlurPx = (!item.isCurrent && S.edgeBlur)
            ? Math.min(7, (1.2 + Math.pow(distFrac, 1.25) * 4.8) * (baseLyricSize / 48)) * (1 - item.act)
            : 0;

          const rowStep = item.fSize * 1.24;
          let rowY = cy - item.blockH / 2 + item.partH + rowStep / 2;

          if (item.partText) {
            ctx.save();
            ctx.font = `700 ${item.partSize}px ${displayFont}`;
            if ('letterSpacing' in ctx) ctx.letterSpacing = (item.partSize * 0.16).toFixed(2) + 'px';
            const pw = ctx.measureText(item.partText).width;
            const px = alignedX(W, padX, pw, align);
            if (inactiveBlurPx > 0.15) ctx.filter = `blur(${inactiveBlurPx.toFixed(1)}px)`;
            ctx.globalAlpha = edgeAlpha * (0.5 + 0.45 * item.act);
            ctx.fillStyle = accent;
            ctx.fillText(item.partText, px, cy - item.blockH / 2 + item.partSize * 0.62);
            ctx.restore();
          }

          // Blurred inactive lines: drawn once into a scratch layer and blurred in a single pass
          let scr = null;
          if (!item.isCurrent && inactiveBlurPx > 0.15) {
            const pad = Math.ceil(inactiveBlurPx * 3 + 4);
            const top = Math.floor(cy - item.blockH / 2 - pad);
            const sh = Math.ceil(item.blockH + pad * 2);
            scr = getScratch(W, sh);
            scr.top = top; scr.h = sh;
            scr.x.font = `${item.line.isBg ? 600 : 700} ${item.fSize}px ${displayFont}`;
            scr.x.fillStyle = theme.titleColor;
            scr.x.textAlign = 'left';
            scr.x.textBaseline = 'middle';
          }

          for (const row of item.rows) {
            ctx.font = `${item.line.isBg ? 600 : 700} ${item.fSize}px ${displayFont}`;
            let curX = alignedX(W, padX, row.width * item.wScale, align);

            for (const w of row.words) {
              wordMetrics(ctx, w, item.wrapFont);
              const wWidth = w._cw * item.wScale;
              const trimmedW = w._ct * item.wScale;

              if (!item.isCurrent) {
                if (scr) {
                  scr.x.fillText(w.text, curX, rowY - scr.top);
                } else {
                  const isPast = trackTime >= item.line.start;
                  ctx.save();
                  ctx.globalAlpha = edgeAlpha * (isPast ? (0.38 + 0.58 * item.act) : 0.32) * (item.line.isBg ? 0.85 : 1);
                  ctx.fillStyle = theme.titleColor;
                  ctx.fillText(w.text, curX, rowY);
                  ctx.restore();
                }
              } else {
                if (!S.wordHighlight) {
                  ctx.save();
                  ctx.globalAlpha = edgeAlpha;
                  ctx.fillStyle = theme.titleColor;
                  ctx.fillText(w.text, curX, rowY);
                  ctx.restore();
                  curX += wWidth;
                  continue;
                }
                const wDur = Math.max(0.04, w.end - w.start);
                const wProg = clamp((trackTime - w.start) / wDur, 0, 1);
                const isSinging = (trackTime >= w.start && trackTime <= w.end);
                const isSung = (trackTime > w.end);

                let liftY = 0, popScale = 1;
                if (isSinging) {
                  const env = Math.sin(wProg * Math.PI);
                  liftY = -item.fSize * 0.075 * env;
                  popScale = 1 + 0.05 * env;
                } else if (isSung) {
                  const settle = clamp((trackTime - w.end) / 0.18, 0, 1);
                  popScale = 1 + 0.012 * (1 - settle);
                }

                ctx.save();
                const cx = curX + trimmedW / 2;
                ctx.translate(cx, rowY + liftY);
                ctx.scale(popScale, popScale);
                ctx.translate(-cx, -(rowY + liftY));

                ctx.globalAlpha = edgeAlpha * (isSung ? 0.96 : 0.34);
                ctx.fillStyle = theme.titleColor;
                ctx.fillText(w.text, curX, rowY + liftY);

                if (isSung || isSinging) {
                  ctx.save();
                  if (isSinging) {
                    const glowPad = Math.max(18, item.fSize * 0.55);
                    const sweepRight = curX + trimmedW * easeOutCubic(wProg) + glowPad * 0.45;
                    ctx.beginPath();
                    ctx.rect(curX - glowPad, rowY + liftY - item.fSize * 1.3, (sweepRight - (curX - glowPad)), item.fSize * 2.6);
                    ctx.clip();
                  }
                  ctx.globalAlpha = edgeAlpha;
                  ctx.fillStyle = isSinging ? accent : theme.titleColor;
                  if (isSinging) { ctx.shadowColor = hexToRgba(accent, 0.36); ctx.shadowBlur = item.fSize * 0.18; }
                  ctx.fillText(w.text, curX, rowY + liftY);
                  ctx.restore();
                }
                ctx.restore();
              }
              curX += wWidth;
            }
            rowY += rowStep;
          }

          if (scr) {
            const isPast = trackTime >= item.line.start;
            ctx.save();
            ctx.filter = `blur(${inactiveBlurPx.toFixed(1)}px)`;
            ctx.globalAlpha = edgeAlpha * (isPast ? (0.38 + 0.58 * item.act) : 0.32) * (item.line.isBg ? 0.85 : 1);
            ctx.drawImage(scr.c, 0, 0, W, scr.h, 0, scr.top, W, scr.h);
            ctx.restore();
          }

          // Background vocals attached to this line (auto show / hide, never blurred)
          if (item.measuredBg && item.measuredBg.length > 0) {
            let bgY = rowY - rowStep / 2;
            for (const bgItem of item.measuredBg) {
              bgY += bgItem.bgGap * bgItem.vis + (bgItem.bgRowStep * bgItem.vis) / 2;
              const bgAlphaBase = edgeAlpha * bgItem.vis;
              const slideOffset = (1 - bgItem.vis) * (bgItem.bgSize * 0.32);
              ctx.font = `600 ${bgItem.bgSize}px ${displayFont}`;

              for (const bgRow of bgItem.bgRows) {
                let bx = alignedX(W, padX, bgRow.width, align);
                const by = bgY + slideOffset;
                for (const bw of bgRow.words) {
                  const bwWidth = ctx.measureText(bw.text).width;
                  if (!S.wordHighlight) {
                    ctx.save();
                    ctx.globalAlpha = bgAlphaBase * 0.85;
                    ctx.fillStyle = theme.titleColor;
                    ctx.fillText(bw.text, bx, by);
                    ctx.restore();
                    bx += bwWidth;
                    continue;
                  }
                  const bTrimmedW = ctx.measureText(bw.text.replace(/\s+$/, '')).width;
                  const bwDur = Math.max(0.04, bw.end - bw.start);
                  const bwProg = clamp((trackTime - bw.start) / bwDur, 0, 1);
                  const bSinging = (trackTime >= bw.start && trackTime <= bw.end);
                  const bSung = (trackTime > bw.end);
                  let bLift = 0, bScale = 1;
                  if (bSinging) {
                    const env = Math.sin(bwProg * Math.PI);
                    bLift = -bgItem.bgSize * 0.06 * env;
                    bScale = 1 + 0.04 * env;
                  }
                  ctx.save();
                  const bcx = bx + bTrimmedW / 2;
                  ctx.translate(bcx, by + bLift);
                  ctx.scale(bScale, bScale);
                  ctx.translate(-bcx, -(by + bLift));

                  ctx.globalAlpha = bgAlphaBase * (bSung ? 0.85 : 0.34);
                  ctx.fillStyle = theme.artistColor;
                  ctx.fillText(bw.text, bx, by + bLift);

                  if (bSung || bSinging) {
                    ctx.save();
                    if (bSinging) {
                      const bGlowPad = Math.max(12, bgItem.bgSize * 0.55);
                      const sweepRight = bx + bTrimmedW * easeOutCubic(bwProg) + bGlowPad * 0.45;
                      ctx.beginPath();
                      ctx.rect(bx - bGlowPad, by + bLift - bgItem.bgSize * 1.3, (sweepRight - (bx - bGlowPad)), bgItem.bgSize * 2.6);
                      ctx.clip();
                    }
                    ctx.globalAlpha = bgAlphaBase * 0.94;
                    ctx.fillStyle = bSinging ? accent : theme.titleColor;
                    if (bSinging) { ctx.shadowColor = hexToRgba(accent, 0.32); ctx.shadowBlur = bgItem.bgSize * 0.16; }
                    ctx.fillText(bw.text, bx, by + bLift);
                    ctx.restore();
                  }
                  ctx.restore();
                  bx += bwWidth;
                }
                bgY += bgItem.bgRowStep;
              }
              bgY -= bgItem.bgRowStep / 2;
            }
          }
        }
      }

      lctx.restore();
      ctx = outCtx;
      {
        const fz = Math.min(lyricsAreaH * 0.2, H * 0.1);
        const fr = fz / lyrLayer.c.height;
        lctx.save();
        lctx.setTransform(1, 0, 0, 1, 0, 0);
        lctx.globalCompositeOperation = 'destination-in';
        const mask = lctx.createLinearGradient(0, 0, 0, lyrLayer.c.height);
        mask.addColorStop(0, 'rgba(0,0,0,0)');
        mask.addColorStop(fr, 'rgba(0,0,0,1)');
        mask.addColorStop(1 - fr, 'rgba(0,0,0,1)');
        mask.addColorStop(1, 'rgba(0,0,0,0)');
        lctx.fillStyle = mask;
        lctx.fillRect(0, 0, W, lyrLayer.c.height);
        lctx.restore();
        outCtx.drawImage(lyrLayer.c, 0, lyricsTop);
      }
    }

    // Footer: waveform + progress strip (click / drag to seek)
    const footY = H - H * (landscape ? 0.088 : 0.075);
    const barTrackX = padX, barTrackW = W - padX * 2;
    const miniWaveH = Math.max(12, Math.min(W, H) * 0.032);
    const peaks = o.peaks;
    const srcBars = peaks.length;
    const nBars = landscape ? Math.round(srcBars * 1.7) : srcBars;
    const gap = barTrackW * (landscape ? 0.0042 : 0.008);
    const bW = (barTrackW - gap * (nBars - 1)) / nBars;
    const barAt = i => {
      if (nBars === srcBars) return peaks[i];
      const x = i * (srcBars - 1) / (nBars - 1);
      const i0 = Math.floor(x), i1 = Math.min(srcBars - 1, i0 + 1);
      return peaks[i0] + (peaks[i1] - peaks[i0]) * (x - i0);
    };
    ctx.save();
    for (let i = 0; i < nBars; i++) {
      const bh = Math.max(3, barAt(i) * 0.85 * miniWaveH);
      const bx = barTrackX + i * (bW + gap);
      const played = o.progress !== null && (i / (nBars - 1)) <= o.progress;
      ctx.fillStyle = played ? accent : fgRgba(theme, 0.22);
      roundRectPath(ctx, bx, footY - bh / 2, bW, bh, Math.min(bW / 2, 2));
      ctx.fill();
    }
    ctx.restore();
    layout.footer = { x0: barTrackX - 12, x1: barTrackX + barTrackW + 12, y0: footY - miniWaveH * 1.3 - 12, y1: footY + miniWaveH * 1.3 + 12, tx: barTrackX, tw: barTrackW };
  }

  // ───────────────────────── Controller ─────────────────────────
  let overlay, stage, canvas, c2d;
  let isOpen = false, rafId = 0, needsDraw = true, rev = 0, lastKey = '';
  let data = [], dataSrcRef = null, dataSrcLen = -1, tGlobalFrozen = 0;
  let uiTimer = 0, seeking = false, prevFocus = null, lastPlayIcon = null, lastTimeText = '';
  const MAX_CANVAS_DIM = 4096;
  const dpr = () => Math.min(3, window.devicePixelRatio || 1);

  function invalidate() { rev++; needsDraw = true; }
  const ctxBridge = () => (typeof window.getLyricsPreviewContext === 'function' ? window.getLyricsPreviewContext() : null);
  const fmtTime = s => { s = Math.max(0, s || 0); return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0'); };

  function trackMs(b) {
    return (b.audio && b.audio.src && b.isPlaying && !b.audio.paused) ? b.audio.currentTime * 1000 : b.currentTime;
  }

  let lastCW = 0, lastCH = 0, lastDpr = 0;
  let fsResizeTimers = [];
  let appliedBoxW = '', appliedBoxH = '';
  const nativeFsEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;

  function clearFsResizeTimers() {
    while (fsResizeTimers.length) clearTimeout(fsResizeTimers.pop());
  }
  function scheduleSettledResizes() {
    clearFsResizeTimers();
    [16, 60, 140, 280, 500, 850].forEach(ms => {
      fsResizeTimers.push(setTimeout(() => { if (isOpen) resize(true); }, ms));
    });
  }
  function stageRectSize() {
    const docEl = document.documentElement;
    const vv = window.visualViewport;
    const unzoomedVv = vv && (!vv.scale || Math.abs(vv.scale - 1) < 0.02);
    const r = stage ? stage.getBoundingClientRect() : { width: 0, height: 0 };
    const inStageFs = !!stage && nativeFsEl() === stage;
    let w = Math.max(
      window.innerWidth || 0,
      docEl ? (docEl.clientWidth || 0) : 0,
      unzoomedVv ? Math.round(vv.width) : 0,
      inStageFs ? Math.round(r.width || 0) : 0
    );
    let h = Math.max(
      window.innerHeight || 0,
      docEl ? (docEl.clientHeight || 0) : 0,
      unzoomedVv ? Math.round(vv.height) : 0,
      inStageFs ? Math.round(r.height || 0) : 0
    );
    if (inStageFs) {
      const ow = window.outerWidth || 0, oh = window.outerHeight || 0;
      const dprVal = window.devicePixelRatio || 1;
      const sw = (window.screen && window.screen.width) || 0;
      const sh = (window.screen && window.screen.height) || 0;
      if (ow > 0 && oh > h && Math.abs(ow - w) <= 4) {
        h = Math.max(h, oh);
      }
      if (sw > 0 && sh > h && Math.abs(sw - w) <= 4) {
        h = Math.max(h, sh);
      } else if (sw > 0 && sh > 0 && dprVal > 0 && Math.abs(Math.round(sw / dprVal) - w) <= 4) {
        h = Math.max(h, Math.round(sh / dprVal));
      }
    }
    if ((w <= 0 || h <= 0) && stage) {
      if (w <= 0) w = r.width || stage.clientWidth || 0;
      if (h <= 0) h = r.height || stage.clientHeight || 0;
    }
    return { w, h };
  }
  function syncViewportBox(w, h) {
    if (!stage || nativeFsEl() !== stage) {
      if (appliedBoxW || appliedBoxH) clearViewportBox();
      return;
    }
    if (w > 0 && h > 0) {
      const ws = Math.round(w) + 'px', hs = Math.round(h) + 'px';
      if (ws === appliedBoxW && hs === appliedBoxH) return;
      appliedBoxW = ws;
      appliedBoxH = hs;
      stage.style.setProperty('width', ws, 'important');
      stage.style.setProperty('height', hs, 'important');
    }
  }
  function clearViewportBox() {
    appliedBoxW = '';
    appliedBoxH = '';
    [overlay, stage].forEach(el => {
      if (el && el.style) {
        el.style.removeProperty('width');
        el.style.removeProperty('height');
      }
    });
  }
  function resize(drawImmediate = false) {
    if (!stage || !canvas) return false;
    const { w, h } = stageRectSize();
    if (isOpen) syncViewportBox(w, h);
    const curDpr = dpr();
    lastCW = Math.round(w * 100);
    lastCH = Math.round(h * 100);
    lastDpr = curDpr;
    if (w < 2 || h < 2) return false;
    let W = Math.max(2, Math.round(w * curDpr)), H = Math.max(2, Math.round(h * curDpr));
    const m = Math.max(W, H);
    if (m > MAX_CANVAS_DIM) { const k = MAX_CANVAS_DIM / m; W = Math.round(W * k); H = Math.round(H * k); }
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
      invalidate();
      if (drawImmediate && isOpen) drawCurrentFrame(true);
      return true;
    }
    return false;
  }

  function drawCurrentFrame(force = false) {
    const b = ctxBridge();
    if (!b || !c2d || !canvas.width || !canvas.height) return;

    if (b.lines !== dataSrcRef || b.lines.length !== dataSrcLen) {
      dataSrcRef = b.lines; dataSrcLen = b.lines.length;
      data = buildData(b.lines); invalidate();
    }
    syncEmbeddedCover(b.lastAudioFile || null);

    const ms = trackMs(b);
    const dur = b.duration > 0 ? b.duration : (b.lines.length ? b.lines[b.lines.length - 1].endMs + 2000 : 0);
    const playing = !!b.isPlaying;

    // Controls state
    const icon = playing ? 'fa-pause' : 'fa-play';
    if (icon !== lastPlayIcon) { $('lp-play').innerHTML = `<i class="fas ${icon}"></i>`; lastPlayIcon = icon; }
    const tt = `${fmtTime(ms / 1000)} / ${fmtTime(dur / 1000)}`;
    if (tt !== lastTimeText) { $('lp-time').textContent = tt; lastTimeText = tt; }

    const key = Math.round(ms) + '|' + canvas.width + 'x' + canvas.height + '|' + rev;
    if (!force && !playing && !needsDraw && key === lastKey) return;
    lastKey = key; needsDraw = false;

    if (playing) tGlobalFrozen = performance.now() / 1000;
    const meta = window.appMetadata || {};
    renderFrame(c2d, canvas.width, canvas.height, {
      trackTime: ms / 1000,
      tGlobal: tGlobalFrozen,
      progress: dur > 0 ? clamp(ms / dur, 0, 1) : null,
      lines: data,
      peaks: getPeaks(b.audioBuffer),
      title: meta.title || b.audioFilename || b.lyricsFilename || 'Untitled',
      artist: meta.artist || ''
    });
  }

  function frame() {
    if (!isOpen) return;
    rafId = requestAnimationFrame(frame);
    const { w, h } = stageRectSize();
    if (Math.round(w * 100) !== lastCW || Math.round(h * 100) !== lastCH || dpr() !== lastDpr) resize(false);
    drawCurrentFrame(false);
  }

  let previewOwnedFs = false;
  let closeTimer = 0, closeFsWaitTimer = 0, closeRafId = 0, activeExitFsHandler = null;
  function clearClosePending() {
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = 0; }
    if (closeFsWaitTimer) { clearTimeout(closeFsWaitTimer); closeFsWaitTimer = 0; }
    if (closeRafId) { cancelAnimationFrame(closeRafId); closeRafId = 0; }
    if (activeExitFsHandler) {
      document.removeEventListener('fullscreenchange', activeExitFsHandler);
      document.removeEventListener('webkitfullscreenchange', activeExitFsHandler);
      activeExitFsHandler = null;
    }
  }
  function syncStageBackground() {
    const th = getTheme();
    [overlay, stage].forEach(el => {
      if (el && el.style && typeof el.style.setProperty === 'function') {
        el.style.setProperty('--lp-bg-top', th.bgTop);
        el.style.setProperty('--lp-bg-bottom', th.bgBottom);
      }
    });
  }

  // Native fullscreen on #lp-stage so the main editor DOM behind the overlay is never mutated
  function syncFsButtonUI() {
    const on = !!nativeFsEl();
    const btn = $('lp-fs-btn');
    if (btn) { btn.innerHTML = `<i class="fas ${on ? 'fa-compress' : 'fa-expand'}"></i>`; btn.title = on ? 'Exit fullscreen' : 'Fullscreen'; }
  }
  function enterNativeFs() {
    const req = stage && (stage.requestFullscreen || stage.webkitRequestFullscreen);
    if (!req) return null;
    try {
      previewOwnedFs = true;
      const p = req.call(stage);
      return (p && typeof p.then === 'function') ? p : Promise.resolve();
    } catch (e) {
      previewOwnedFs = false;
      return null;
    }
  }
  function exitNativeFs() {
    const ex = document.exitFullscreen || document.webkitExitFullscreen;
    if (!ex || !nativeFsEl() || !previewOwnedFs) return null;
    previewOwnedFs = false;
    try {
      const p = ex.call(document);
      if (p && typeof p.then === 'function') {
        p.catch(() => {});
        return p;
      }
      return Promise.resolve();
    } catch (e) {
      return null;
    }
  }
  function requestPreviewFs() {
    const p = enterNativeFs();
    if (!p) {
      syncFsButtonUI();
      return;
    }
    p.then(() => {
      if (!isOpen) {
        previewOwnedFs = false;
        const ex = document.exitFullscreen || document.webkitExitFullscreen;
        if (ex && nativeFsEl() === stage) { try { ex.call(document); } catch (_) {} }
        return;
      }
      syncFsButtonUI();
      resize(true);
      scheduleSettledResizes();
    }).catch(() => {
      previewOwnedFs = false;
      syncFsButtonUI();
    });
  }
  function toggleNativeFs() {
    if (nativeFsEl()) {
      previewOwnedFs = false;
      clearViewportBox();
      const ex = document.exitFullscreen || document.webkitExitFullscreen;
      if (ex) { try { const p = ex.call(document); if (p && p.catch) p.catch(() => {}); } catch (e) {} }
    } else {
      requestPreviewFs();
    }
  }
  function onFsChange() {
    const fsEl = nativeFsEl();
    if (!fsEl) {
      previewOwnedFs = false;
      clearViewportBox();
    } else if (!isOpen && fsEl === stage) {
      previewOwnedFs = false;
      const ex = document.exitFullscreen || document.webkitExitFullscreen;
      if (ex) { try { ex.call(document); } catch (_) {} }
      return;
    }
    syncFsButtonUI();
    if (isOpen) { resize(true); invalidate(); scheduleSettledResizes(); }
  }
  document.addEventListener('fullscreenchange', onFsChange);
  document.addEventListener('webkitfullscreenchange', onFsChange);

  function showUI() {
    stage.classList.add('lp-ui');
    clearTimeout(uiTimer);
    uiTimer = setTimeout(() => {
      if (!$('lp-settings').classList.contains('open') && !seeking) stage.classList.remove('lp-ui');
    }, 2800);
  }

  function openPreview() {
    if (isOpen) return;
    const b = ctxBridge();
    if (!b) return;
    clearClosePending();
    isOpen = true;
    prevFocus = document.activeElement;
    syncStageBackground();

    const wasHidden = overlay.hidden;
    if (wasHidden) overlay.classList.remove('lp-visible');
    overlay.classList.remove('lp-closing');
    overlay.hidden = false;
    overlay.setAttribute('aria-hidden', 'false');
    document.documentElement.classList.add('lp-open');

    dataSrcRef = null; lastKey = ''; lastPlayIcon = null; lastTimeText = '';
    syncSettingsUI();
    updateCoverUI();
    loadFonts();

    // Draw initial frame synchronously before reveal & fullscreen so there is never an unpainted frame
    clearViewportBox();
    resize(false);
    invalidate();
    drawCurrentFrame(true);

    void overlay.offsetWidth;
    overlay.classList.add('lp-visible');
    stage.focus({ preventScroll: true });
    if (!b.lines.length && typeof window.showToast === 'function') window.showToast('No lyrics loaded yet — the preview will be empty.', 'info');

    syncFsButtonUI();
    showUI();
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(frame);

    if (nativeFsEl()) {
      previewOwnedFs = false;
      scheduleSettledResizes();
    } else {
      requestPreviewFs();
    }
  }

  function finalizeClosePreview() {
    clearClosePending();
    if (isOpen) return;
    overlay.classList.remove('lp-visible', 'lp-closing');
    clearViewportBox();
    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');
    document.documentElement.classList.remove('lp-open');
    if (typeof window.flushPendingTimelineResize === 'function') window.flushPendingTimelineResize();
    if (prevFocus && prevFocus.focus) { try { prevFocus.focus({ preventScroll: true }); } catch (e) {} }
  }
  function beginOverlayFadeOut() {
    if (isOpen) return;
    clearViewportBox();
    overlay.classList.remove('lp-visible');
    overlay.classList.add('lp-closing');
    closeTimer = setTimeout(finalizeClosePreview, 175);
  }

  function closePreview() {
    if (!isOpen) return;
    isOpen = false;
    clearClosePending();
    cancelAnimationFrame(rafId);
    clearTimeout(uiTimer);
    clearFsResizeTimers();
    stage.classList.remove('lp-ui');
    $('lp-settings').classList.remove('open');

    const exitingFs = !!(previewOwnedFs && nativeFsEl());
    if (!exitingFs) {
      beginOverlayFadeOut();
      return;
    }

    let done = false;
    const onFsExited = () => {
      if (done || isOpen) return;
      if (nativeFsEl()) return;
      done = true;
      if (activeExitFsHandler) {
        document.removeEventListener('fullscreenchange', activeExitFsHandler);
        document.removeEventListener('webkitfullscreenchange', activeExitFsHandler);
        activeExitFsHandler = null;
      }
      if (closeFsWaitTimer) { clearTimeout(closeFsWaitTimer); closeFsWaitTimer = 0; }
      clearViewportBox();
      closeRafId = requestAnimationFrame(() => {
        closeRafId = 0;
        if (!isOpen) beginOverlayFadeOut();
      });
    };
    activeExitFsHandler = onFsExited;
    document.addEventListener('fullscreenchange', onFsExited);
    document.addEventListener('webkitfullscreenchange', onFsExited);
    closeFsWaitTimer = setTimeout(() => {
      if (done || isOpen) return;
      done = true;
      if (activeExitFsHandler) {
        document.removeEventListener('fullscreenchange', activeExitFsHandler);
        document.removeEventListener('webkitfullscreenchange', activeExitFsHandler);
        activeExitFsHandler = null;
      }
      closeFsWaitTimer = 0;
      beginOverlayFadeOut();
    }, 240);

    const p = exitNativeFs();
    if (p && typeof p.then === 'function') {
      p.then(onFsExited, onFsExited);
    }
  }

  function seekFromPointer(e) {
    const f = layout.footer, b = ctxBridge();
    if (!f || !b) return;
    const r = canvas.getBoundingClientRect();
    const px = (e.clientX - r.left) * (canvas.width / r.width);
    const dur = b.duration > 0 ? b.duration : (b.lines.length ? b.lines[b.lines.length - 1].endMs + 2000 : 0);
    if (dur <= 0 || typeof window.seekMs !== 'function') return;
    window.seekMs(clamp((px - f.tx) / f.tw, 0, 1) * dur);
    invalidate();
  }
  function inFooter(e) {
    const f = layout.footer;
    if (!f) return false;
    const r = canvas.getBoundingClientRect();
    const sx = canvas.width / r.width, sy = canvas.height / r.height;
    const x = (e.clientX - r.left) * sx, y = (e.clientY - r.top) * sy;
    return x >= f.x0 && x <= f.x1 && y >= f.y0 && y <= f.y1;
  }

  // ───────────────────────── Settings UI ─────────────────────────
  function syncSettingsUI() {
    document.querySelectorAll('#lp-settings [data-key]').forEach(group => {
      const key = group.dataset.key;
      const cur = typeof S[key] === 'boolean' ? (S[key] ? 'on' : 'off') : String(S[key]);
      group.querySelectorAll('button[data-value]').forEach(btn => btn.setAttribute('aria-pressed', String(btn.dataset.value === cur)));
    });
    $('lp-bgblur').value = S.bgBlur;
    $('lp-bgblur-val').textContent = S.bgBlur + '%';
    $('lp-offset').value = (S.offset || 0).toFixed(2);
    $('lp-custom-theme').style.display = S.themeId === 'custom' ? '' : 'none';
    $('lp-accent-color').value = S.customAccent.toLowerCase();
    $('lp-accent-hex').value = S.customAccent;
    $('lp-bg-color').value = S.customBg.toLowerCase();
    $('lp-bg-hex').value = S.customBg;
    syncStageBackground();
  }
  function setOffset(v) {
    const n = clamp(Math.round((parseFloat(v) || 0) * 100) / 100, -5, 5);
    S.offset = n; $('lp-offset').value = n.toFixed(2); invalidate();
  }
  function wireSettings() {
    document.querySelectorAll('#lp-settings [data-key]').forEach(group => {
      group.addEventListener('click', e => {
        const btn = e.target.closest('button[data-value]');
        if (!btn) return;
        const key = group.dataset.key, v = btn.dataset.value;
        S[key] = typeof DEFAULTS[key] === 'boolean' ? (v === 'on') : v;
        saveSettings(); syncSettingsUI(); invalidate();
      });
    });
    $('lp-bgblur').addEventListener('input', e => {
      S.bgBlur = parseInt(e.target.value, 10) || 0;
      $('lp-bgblur-val').textContent = S.bgBlur + '%';
      saveSettings(); invalidate();
    });
    $('lp-offset-minus').addEventListener('click', () => setOffset((S.offset || 0) - 0.05));
    $('lp-offset-plus').addEventListener('click', () => setOffset((S.offset || 0) + 0.05));
    $('lp-offset').addEventListener('change', e => setOffset(e.target.value));

    const bindColor = (pickId, hexId, key) => {
      const apply = (val, fromText) => {
        const h = parseHex6(val);
        if (!h) return;
        S[key] = '#' + h.map(n => n.toString(16).padStart(2, '0')).join('').toUpperCase();
        $(pickId).value = S[key].toLowerCase();
        if (!fromText) $(hexId).value = S[key];
        syncStageBackground();
        saveSettings(); invalidate();
      };
      $(pickId).addEventListener('input', e => apply(e.target.value, false));
      $(hexId).addEventListener('input', e => apply(e.target.value, true));
      $(hexId).addEventListener('change', () => { $(hexId).value = S[key]; });
    };
    bindColor('lp-accent-color', 'lp-accent-hex', 'customAccent');
    bindColor('lp-bg-color', 'lp-bg-hex', 'customBg');

    $('lp-cover-upload').addEventListener('click', () => $('lp-cover-input').click());
    $('lp-cover-input').addEventListener('change', async e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      cover.custom = true;
      if (!(await setCoverFromBlob(f, 'custom'))) cover.custom = false;
    });
    $('lp-cover-remove').addEventListener('click', () => {
      cover.custom = false;
      cover.audioFile = null; // re-detect from the current audio file on the next frame
      clearCover();
      const b = ctxBridge();
      if (b && b.lastAudioFile) syncEmbeddedCover(b.lastAudioFile);
    });
    $('lp-font-upload').addEventListener('click', () => $('lp-font-input').click());
    $('lp-font-input').addEventListener('change', e => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      loadCustomFontFile(f);
    });
    $('lp-font-remove').addEventListener('click', removeCustomFont);
    $('lp-reset').addEventListener('click', () => {
      PERSIST_KEYS.forEach(k => S[k] = DEFAULTS[k]);
      S.offset = 0; saveSettings(); syncSettingsUI(); invalidate();
    });
    $('lp-settings-close').addEventListener('click', () => { $('lp-settings').classList.remove('open'); showUI(); });
  }

  // ───────────────────────── Init ─────────────────────────
  function init() {
    overlay = $('lp-overlay'); stage = $('lp-stage'); canvas = $('lp-canvas');
    if (!overlay || !stage || !canvas) return;
    c2d = canvas.getContext('2d', { alpha: false });

    const openBtn = $('btn-lyrics-preview');
    if (openBtn) openBtn.addEventListener('click', e => { e.stopPropagation(); openPreview(); });
    const toolBtn = $('tool-lyrics-preview');
    if (toolBtn) toolBtn.addEventListener('click', e => {
      e.stopPropagation();
      document.querySelectorAll('.dropdown-menu.open').forEach(m => m.classList.remove('open'));
      openPreview();
    });

    $('lp-close').addEventListener('click', closePreview);
    $('lp-fs-btn').addEventListener('click', toggleNativeFs);
    $('lp-settings-btn').addEventListener('click', () => { $('lp-settings').classList.toggle('open'); showUI(); });
    $('lp-play').addEventListener('click', () => { if (typeof window.togglePlay === 'function') window.togglePlay(); showUI(); });
    const lpStopBtn = $('lp-stop');
    if (lpStopBtn) lpStopBtn.addEventListener('click', () => { if (typeof window.stopPlay === 'function') window.stopPlay(); invalidate(); showUI(); });
    $('lp-prev').addEventListener('click', () => { if (typeof window.jumpLines === 'function') window.jumpLines(-1); invalidate(); showUI(); });
    $('lp-next').addEventListener('click', () => { if (typeof window.jumpLines === 'function') window.jumpLines(1); invalidate(); showUI(); });
    wireSettings();
    updateFontUI();
    restoreCustomFont();

    // Canvas interaction: footer = seek, elsewhere = play/pause (first tap only reveals the controls)
    canvas.addEventListener('pointerdown', e => {
      if (inFooter(e)) {
        seeking = true;
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        seekFromPointer(e); showUI();
      }
    });
    canvas.addEventListener('pointermove', e => { if (seeking) seekFromPointer(e); });
    const endSeek = () => { seeking = false; };
    canvas.addEventListener('pointerup', endSeek);
    canvas.addEventListener('pointercancel', endSeek);
    canvas.addEventListener('click', e => {
      if (inFooter(e)) return;
      if ($('lp-settings').classList.contains('open')) { $('lp-settings').classList.remove('open'); showUI(); return; }
      const wasHidden = !stage.classList.contains('lp-ui');
      showUI();
      if (!wasHidden && typeof window.togglePlay === 'function') window.togglePlay();
    });
    stage.addEventListener('pointermove', showUI);
    stage.addEventListener('pointerdown', showUI);
    window.addEventListener('resize', () => { if (isOpen) resize(true); });
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => { if (isOpen) resize(true); });
    if (window.ResizeObserver) new ResizeObserver(() => { if (isOpen) resize(true); }).observe(stage);

    // Keyboard: while the preview is open it owns the keyboard (so editor shortcuts can't edit lyrics behind it)
    document.addEventListener('keydown', e => {
      if (!isOpen) return;
      const tag = (e.target && e.target.tagName) || '';
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      if (e.key === 'Escape') {
        e.stopImmediatePropagation(); e.preventDefault();
        if ($('lp-settings').classList.contains('open')) $('lp-settings').classList.remove('open');
        else closePreview();
        return;
      }
      if (typing) { e.stopPropagation(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return; // let browser shortcuts (reload, devtools...) work
      e.stopImmediatePropagation();
      const k = e.key.toLowerCase();
      const b = ctxBridge();
      if (e.key === ' ' || k === 'k') { e.preventDefault(); if (typeof window.togglePlay === 'function') window.togglePlay(); }
      else if (k === 'x') { e.preventDefault(); if (typeof window.stopPlay === 'function') window.stopPlay(); invalidate(); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        if (b && typeof window.seekMs === 'function') window.seekMs(clamp(trackMs(b) + (e.key === 'ArrowLeft' ? -5000 : 5000), 0, b.duration || 0));
        invalidate();
      }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (typeof window.jumpLines === 'function') window.jumpLines(-1); invalidate(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); if (typeof window.jumpLines === 'function') window.jumpLines(1); invalidate(); }
      else if (e.key === 'Home') { e.preventDefault(); if (b && b.lines && b.lines.length && typeof window.jumpLines === 'function') window.jumpLines(-b.lines.length); invalidate(); }
      else if (e.key === 'End') { e.preventDefault(); if (b && b.lines && b.lines.length && typeof window.jumpLines === 'function') window.jumpLines(b.lines.length); invalidate(); }
      else if (e.key === 'PageUp') { e.preventDefault(); if (typeof window.jumpLines === 'function') window.jumpLines(-5); invalidate(); }
      else if (e.key === 'PageDown') { e.preventDefault(); if (typeof window.jumpLines === 'function') window.jumpLines(5); invalidate(); }
      else if (k === 's') { $('lp-settings').classList.toggle('open'); }
      else if (k === 'v') { closePreview(); return; }
      showUI();
    }, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.openLyricsPreview = openPreview;
  window.closeLyricsPreview = closePreview;
})();
