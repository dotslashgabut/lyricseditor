/* ── Local API Transcription (Cohere Transcribe 2 & WhisperX) & Line Break Tools ── */
(() => {
    'use strict';

    const CFG_KEY = 'lyricseditor_transcribe_cfg';
    const LB_KEY = 'lyricseditor_linebreak_opts';
    const DOT_RE = /[.!?…。！？]["'”’)\]]*$/;
    const COMMA_RE = /[,;:，、；：]["'”’)\]]*$/;

    const DEFAULT_COHERE_MODEL = 'CohereLabs/cohere-transcribe-2.0-nano';
    const DEFAULT_CFG = {
        provider: 'cohere', // 'cohere' | 'whisperx'
        cohere: {
            url: 'http://127.0.0.1:8000',
            apiKey: '',
            model: DEFAULT_COHERE_MODEL,
            mode: 'transcribe', // 'transcribe' | 'align'
            language: 'auto',
            resolution: '10ms',
            transcriptMode: 'verbatim',
            punctuation: true,
            wordTimestamps: true,
            maxTokens: 512,
            numBeams: 1,
            temperature: 0,
            repPenalty: 1.0,
        },
        whisperx: {
            url: 'http://127.0.0.1:8765',
            apiMode: 'v2', // 'v2' | 'v1'
            task: 'transcribe', // 'transcribe' | 'translate'
            model: 'small',
            device: 'auto',
            computeType: 'auto',
            language: 'auto',
            batchSize: 4,
            align: true,
            autoFallback: true,
            diarize: false,
            minSpeakers: 0,
            maxSpeakers: 0,
            keepSegments: false,
        },
        showWordTs: false,
        showLineTs: true,
        autoScroll: true,
    };

    const DEFAULT_LB = {
        pauseGap: 0.6,
        maxWords: 10,
        breakDot: false,
        breakComma: false,
        showPreview: true,
    };

    let cfg = loadCfg();
    let lbOpts = loadLbOpts();

    // Runtime state
    let customAudioFile = null;
    let customAudioSource = null; // 'file' | 'mic' | null
    let previewAudioUrl = null;
    let previewAudioFile = null;
    let activeEditorAudioFile = null;
    // Microphone recorder state
    let micRecorder = null;
    let micStream = null;
    let micChunks = [];
    let micTimer = null;
    let micStartedAt = 0;
    const lastResults = { cohere: null, whisperx: null }; // per-provider normalized results
    const getCurrentResult = () => lastResults[cfg.provider] || null;
    let abortCtrl = null;
    let activeJobId = null;
    let activeJobProvider = null;
    let activeJobUrl = '';
    let activeJobApiMode = 'v2';
    let micStarting = false;
    let micSeq = 0;
    let openSeq = 0;
    let abortRequested = false;
    let abortFallbackTimer = null;
    let pollTimer = null;
    let timerInterval = null;
    let isRunning = false;
    let autoLoadOnSuccess = false;
    let quickWidgetMode = false;
    let returnToQuickConfirm = false;
    let quickHideTimer = null;
    let healthSeq = 0;
    // Preview playback highlight state
    let pvWordSpans = [];
    let pvLineRows = [];
    let pvActiveWordIdx = -1;
    let pvActiveLineIdx = -1;
    let pvPastCount = 0;
    let pvRafId = 0;
    const MAX_RAW_JSON_BYTES = 20 * 1024 * 1024;
    const MAX_WAV_CONVERT_BYTES = 40 * 1024 * 1024;
    const POLL_MAX_DURATION_MS = 60 * 60 * 1000;
    const POLL_MAX_ERRORS = 5;

    const el = (id) => document.getElementById(id);

    function isPlainObj(v) {
        return !!v && typeof v === 'object' && !Array.isArray(v);
    }

    function loadCfg() {
        try {
            const raw = JSON.parse(localStorage.getItem(CFG_KEY) || '{}');
            if (!isPlainObj(raw)) return JSON.parse(JSON.stringify(DEFAULT_CFG));
            const rawCohere = isPlainObj(raw.cohere) ? raw.cohere : {};
            const rawWx = isPlainObj(raw.whisperx) ? raw.whisperx : {};
            const cohere = { ...DEFAULT_CFG.cohere, ...rawCohere };
            const whisperx = { ...DEFAULT_CFG.whisperx, ...rawWx };
            // Never load/persist Cohere API key from localStorage (matches HF token security policy)
            cohere.apiKey = '';
            cohere.maxTokens = Math.round(clampNum(Number(cohere.maxTokens), 32, 4096, DEFAULT_CFG.cohere.maxTokens));
            cohere.numBeams = Math.round(clampNum(Number(cohere.numBeams), 1, 8, DEFAULT_CFG.cohere.numBeams));
            cohere.temperature = clampNum(Number(cohere.temperature), 0, 1.5, DEFAULT_CFG.cohere.temperature);
            cohere.repPenalty = clampNum(Number(cohere.repPenalty), 0.8, 2.0, DEFAULT_CFG.cohere.repPenalty);
            whisperx.batchSize = Math.round(clampNum(Number(whisperx.batchSize), 1, 64, DEFAULT_CFG.whisperx.batchSize));
            whisperx.minSpeakers = Math.round(clampNum(Number(whisperx.minSpeakers), 0, 20, 0));
            whisperx.maxSpeakers = Math.round(clampNum(Number(whisperx.maxSpeakers), 0, 20, 0));
            if (whisperx.apiMode !== 'v1' && whisperx.apiMode !== 'v2') whisperx.apiMode = DEFAULT_CFG.whisperx.apiMode;
            return {
                provider: raw.provider === 'whisperx' ? 'whisperx' : 'cohere',
                cohere,
                whisperx,
                showWordTs: Boolean(raw.showWordTs),
                showLineTs: raw.showLineTs !== undefined ? Boolean(raw.showLineTs) : true,
                autoScroll: raw.autoScroll !== undefined ? Boolean(raw.autoScroll) : true,
            };
        } catch (_) {
            return JSON.parse(JSON.stringify(DEFAULT_CFG));
        }
    }

    function saveCfg() {
        try {
            // Strip plaintext apiKey before persisting
            const safe = {
                ...cfg,
                cohere: { ...cfg.cohere, apiKey: '' },
            };
            localStorage.setItem(CFG_KEY, JSON.stringify(safe));
        } catch (_) {}
    }

    function loadLbOpts() {
        try {
            const raw = JSON.parse(localStorage.getItem(LB_KEY) || '{}');
            return {
                pauseGap: clampNum(parseFloat(raw.pauseGap), 0.2, 2.0, DEFAULT_LB.pauseGap),
                maxWords: Math.round(clampNum(parseInt(raw.maxWords, 10), 2, 40, DEFAULT_LB.maxWords)),
                breakDot: Boolean(raw.breakDot),
                breakComma: Boolean(raw.breakComma),
                showPreview: raw.showPreview !== undefined ? Boolean(raw.showPreview) : DEFAULT_LB.showPreview,
            };
        } catch (_) {
            return { ...DEFAULT_LB };
        }
    }

    function saveLbOpts() {
        try {
            localStorage.setItem(LB_KEY, JSON.stringify(lbOpts));
        } catch (_) {}
    }

    function clampNum(v, min, max, fallback) {
        if (!Number.isFinite(v)) return fallback;
        return Math.min(max, Math.max(min, v));
    }

    function isLocalOrPrivateHost(host) {
        const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
        if (h === 'localhost' || h === '::1') return true;
        if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
        if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
        if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(h)) return true;
        const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
        if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
        return false;
    }

    function normalizeUrl(raw, fallback) {
        let u = String(raw || '').trim().replace(/\/+$/, '');
        if (!u) return fallback;
        if (!/^https?:\/\//i.test(u)) {
            const hostPart = u.split('/')[0].split('?')[0].split('#')[0].replace(/:\d+$/, '');
            u = (isLocalOrPrivateHost(hostPart) ? 'http://' : 'https://') + u;
        }
        try {
            const parsed = new URL(u);
            if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
            parsed.username = '';
            parsed.password = '';
            parsed.search = '';
            parsed.hash = '';
            return parsed.toString().replace(/\/+$/, '');
        } catch (_) {
            return fallback;
        }
    }

    function extractApiError(payload, status) {
        if (payload && typeof payload === 'object') {
            if (typeof payload.detail === 'string' && payload.detail) return payload.detail;
            if (Array.isArray(payload.detail)) {
                const msgs = payload.detail.map(d => (d && typeof d === 'object' ? (d.msg || JSON.stringify(d)) : String(d))).filter(Boolean);
                if (msgs.length) return msgs.join('; ');
            }
            if (payload.error && typeof payload.error === 'object' && payload.error.message) return String(payload.error.message);
            if (typeof payload.error === 'string' && payload.error) return payload.error;
            if (typeof payload.message === 'string' && payload.message) return payload.message;
        }
        if (typeof payload === 'string' && payload.trim()) return payload.trim().slice(0, 300);
        return `HTTP ${status}`;
    }

    function cohereHeaders(extra = {}) {
        const k = String(cfg.cohere.apiKey || '').trim();
        return k ? { ...extra, 'X-API-Key': k } : { ...extra };
    }

    function formatBytes(bytes) {
        const n = Number(bytes);
        if (!Number.isFinite(n) || n <= 0) return '0 B';
        const u = ['B', 'KB', 'MB', 'GB'];
        const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), 3);
        return `${(n / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${u[i]}`;
    }

    function fmtClock(sec) {
        if (!Number.isFinite(sec) || sec < 0) return '00:00.0';
        const m = Math.floor(sec / 60);
        const s = (sec % 60).toFixed(1).padStart(4, '0');
        return `${String(m).padStart(2, '0')}:${s}`;
    }

    function esc(s) {
        if (typeof escapeHtml === 'function') return escapeHtml(s);
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function endsWithPunct(text, re) {
        return re.test(String(text || '').trim());
    }

    function notify(msg, type = 'info', durationMs = 3000) {
        if (typeof showToast === 'function') showToast(msg, type, durationMs);
        else alert(msg);
    }

    function genJobId() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            return window.crypto.randomUUID().replace(/-/g, '').slice(0, 12);
        }
        return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    }

    async function copySafe(text, label = 'Copied.') {
        if (!text) return notify('Nothing to copy.', 'warning');
        try {
            await navigator.clipboard.writeText(text);
            notify(label, 'success', 2000);
        } catch (_) {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
            notify(label, 'success', 2000);
        }
    }

    // ── Shared Line-Break & Grouping Engine ──
    function groupWordsByRules(words, opts) {
        if (!Array.isArray(words) || !words.length) return [];
        const pauseGap = Number.isFinite(opts.pauseGap) ? opts.pauseGap : 0.6;
        const maxWords = Math.max(1, parseInt(opts.maxWords, 10) || 10);
        const brkDot = Boolean(opts.breakDot);
        const brkComma = Boolean(opts.breakComma);

        const out = [];
        let cur = [];

        for (const w of words) {
            const prev = cur[cur.length - 1];
            if (prev) {
                const gap = (Number(w.start) || 0) - (Number(prev.end) || Number(prev.start) || 0);
                const prevText = String(prev.word || '').trim();
                const punctBreak =
                    (brkDot && endsWithPunct(prevText, DOT_RE)) ||
                    (brkComma && endsWithPunct(prevText, COMMA_RE));
                if (gap > pauseGap || cur.length >= maxWords || punctBreak) {
                    out.push(cur);
                    cur = [];
                }
            }
            cur.push(w);
        }
        if (cur.length) out.push(cur);

        return out.map((grp) => ({
            start: Number(grp[0].start) || 0,
            end: Math.max(Number(grp[0].start) || 0, Number(grp[grp.length - 1].end) || Number(grp[0].start) || 0),
            text: grp.map((x) => x.word).join(' ').replace(/\s+/g, ' ').trim(),
            words: grp,
            speaker: grp[0].speaker || '',
        }));
    }

    function buildLinesFromAlignedText(text, words) {
        if (!text || !text.includes('\n') || !Array.isArray(words) || !words.length) {
            return null;
        }
        const rawLines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const result = [];
        let cursor = 0;
        for (const rawLine of rawLines) {
            const count = rawLine.split(/\s+/).filter(Boolean).length;
            const slice = words.slice(cursor, cursor + count);
            if (slice.length > 0) {
                result.push({
                    start: Number(slice[0].start) || 0,
                    end: Math.max(Number(slice[0].start) || 0, Number(slice[slice.length - 1].end) || 0),
                    text: slice.map((w) => w.word).join(' '),
                    words: slice,
                    speaker: '',
                });
            }
            cursor += count;
        }
        if (cursor < words.length) {
            const rest = words.slice(cursor);
            result.push({
                start: Number(rest[0].start) || 0,
                end: Math.max(Number(rest[0].start) || 0, Number(rest[rest.length - 1].end) || 0),
                text: rest.map((w) => w.word).join(' '),
                words: rest,
                speaker: '',
            });
        }
        return result.length ? result : null;
    }

    function buildPreviewLines(result, opts, keepSegments) {
        if (!result) return [];

        // Forced alignment preserves manual line breaks
        if (result.mode === 'align' && result.text && result.words && result.words.length) {
            const aligned = buildLinesFromAlignedText(result.text, result.words);
            if (aligned) return aligned;
        }

        // WhisperX keep original segment breaks
        if (result.provider === 'whisperx' && keepSegments && Array.isArray(result.segments) && result.segments.length) {
            return result.segments.map((seg) => ({
                start: Number(seg.start) || 0,
                end: Math.max(Number(seg.start) || 0, Number(seg.end) || 0),
                text: String(seg.text || '').trim(),
                words: Array.isArray(seg.words) ? seg.words : [],
                speaker: seg.speaker || '',
            })).filter((l) => l.text || l.words.length);
        }

        // Standard word-based regrouping with Line Pause, Max Words, Break at ., Break at ,
        if (Array.isArray(result.words) && result.words.length) {
            return groupWordsByRules(result.words, opts);
        }

        // Fallback when server returned segment timestamps without word timestamps
        if (Array.isArray(result.segments) && result.segments.length) {
            return result.segments.map((seg) => ({
                start: Number(seg.start) || 0,
                end: Math.max(Number(seg.start) || 0, Number(seg.end) || 0),
                text: String(seg.text || '').trim(),
                words: [],
                speaker: seg.speaker || '',
            })).filter((l) => l.text);
        }

        // Plain text fallback (no timestamps)
        if (result.text && result.text.trim()) {
            const rawLines = result.text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
            return rawLines.map((txt, idx) => ({
                start: idx * 3,
                end: (idx + 1) * 3,
                text: txt,
                words: [],
                speaker: '',
            }));
        }

        return [];
    }

    function previewLinesToEditorLines(previewLines) {
        let nextLineId = 1;
        let nextWordId = 1;
        const editorLines = previewLines.map((pl) => {
            const startMs = Math.max(0, Math.round((Number(pl.start) || 0) * 1000));
            const rawEndMs = Math.round((Number(pl.end) || 0) * 1000);
            const endMs = Math.max(startMs + 20, rawEndMs);

            const lineObj = {
                id: nextLineId++,
                startMs,
                endMs,
                text: pl.speaker ? `${pl.speaker}: ${pl.text}`.trim() : String(pl.text || '').trim(),
                words: [],
            };

            if (Array.isArray(pl.words) && pl.words.length) {
                lineObj.words = pl.words.map((w) => {
                    const wStart = Math.max(0, Math.round((Number(w.start) || 0) * 1000));
                    const wRawEnd = Math.round((Number(w.end) || 0) * 1000);
                    const wEnd = Math.max(wStart + 20, wRawEnd);
                    const wordText = String(w.word || '').trim();
                    const obj = {
                        id: nextWordId++,
                        text: wordText,
                        startMs: wStart,
                        endMs: wEnd,
                    };
                    if (Number.isFinite(w.confidence)) {
                        obj.confidence = w.confidence;
                    } else if (Number.isFinite(w.score)) {
                        obj.score = w.score;
                    }
                    return obj;
                }).filter((w) => w.text.length > 0);

                if (lineObj.words.length) {
                    lineObj.startMs = Math.min(...lineObj.words.map((w) => w.startMs));
                    lineObj.endMs = Math.max(...lineObj.words.map((w) => w.endMs));
                    lineObj.text = (pl.speaker ? `${pl.speaker}: ` : '') + lineObj.words.map((w) => w.text).join(' ');
                }
            } else if (lineObj.text) {
                // Keep words empty or auto-fill via editor helper? Keep proportional words for instant editing
                const tokens = lineObj.text.split(/\s+/).filter(Boolean);
                if (tokens.length > 0) {
                    const span = Math.max(20 * tokens.length, endMs - startMs);
                    const step = span / tokens.length;
                    lineObj.words = tokens.map((tok, i) => ({
                        id: nextWordId++,
                        text: tok,
                        startMs: Math.round(startMs + step * i),
                        endMs: Math.round(startMs + step * (i + 1)),
                    }));
                }
            }
            return lineObj;
        }).filter((l) => l.text.length > 0 || (l.words && l.words.length > 0));

        // Sort chronologically and fix tiny overlaps between adjacent lines
        editorLines.sort((a, b) => a.startMs - b.startMs);
        return editorLines;
    }

    // ── Load / Replace Lyrics into Editor ──
    function applyResultToEditor(result, opts = {}) {
        const keepSegments = cfg.provider === 'whisperx' ? Boolean(cfg.whisperx.keepSegments) : false;
        const previewLines = buildPreviewLines(result, lbOpts, keepSegments);
        if (!previewLines.length) {
            notify('No transcript lines to load into the editor.', 'warning');
            return false;
        }

        const newLines = previewLinesToEditorLines(previewLines);
        if (!newLines.length) {
            notify('Generated lyrics are empty.', 'warning');
            return false;
        }

        if (typeof stopPlay === 'function') stopPlay();

        const hasWords = Array.isArray(result.words) && result.words.length > 0;
        const providerTag = result.provider === 'whisperx' ? 'WhisperX' : 'Cohere';
        const rawBase = String(result.filename || audioFilename || 'transcript')
            .split(/[\\/]/).pop()
            .replace(/[\u0000-\u001F\u007F<>:"|?*]/g, '')
            .replace(/\.[^/.]+$/, '')
            .trim();
        const baseName = rawBase || 'transcript';
        const ext = hasWords ? 'elrc' : 'lrc';
        const virtualName = `${baseName} (${providerTag}).${ext}`;

        // Update editor global state
        /* global lines, lyricsFullname, lyricsFilename, originalFilename, lastImportFormat, duration, audio, audioFilename */
        lines = newLines;
        lyricsFullname = virtualName;
        lyricsFilename = `${baseName} (${providerTag})`;
        lastImportFormat = hasWords ? 'lrc_enhanced' : 'lrc';
        if (!audioFilename || originalFilename === 'lyrics') {
            originalFilename = baseName;
        }

        // Update language metadata if detected and valid BCP-47-like code
        const cleanLang = String(result.language || '').trim();
        if (window.appMetadata && cleanLang && cleanLang !== 'auto' && cleanLang !== 'unknown' && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(cleanLang)) {
            window.appMetadata.language = cleanLang;
            if (typeof window.saveAppMetadata === 'function') window.saveAppMetadata();
        }

        // Project duration fallback when no audio loaded
        if (typeof audio === 'undefined' || !audio || !audio.src) {
            if (Number.isFinite(result.duration) && result.duration > 0) {
                duration = Math.round(result.duration * 1000);
            } else if (lines.length) {
                let maxEnd = 0;
                for (let i = 0; i < lines.length; i++) if (lines[i].endMs > maxEnd) maxEnd = lines[i].endMs;
                duration = maxEnd + 2000;
            }
        }

        if (typeof normalizeLines === 'function') normalizeLines(lines);
        if (typeof updateFileUI === 'function') updateFileUI();
        if (typeof pushHistory === 'function') pushHistory();
        if (typeof renderTimeline === 'function') renderTimeline();
        if (typeof updateDisplay === 'function') updateDisplay();

        notify(
            `Loaded ${lines.length} lines from ${providerTag}${opts.replaced ? ' (previous lyrics replaced)' : ''}.`,
            'success',
            3800
        );
        return true;
    }

    // ── Editor Audio Resolution ──
    async function resolveEditorAudioFile() {
        if (typeof audioFullname !== 'undefined' && !audioFullname) {
            activeEditorAudioFile = null;
            return null;
        }
        if (typeof lastAudioFile !== 'undefined' && lastAudioFile) {
            activeEditorAudioFile = lastAudioFile;
            return lastAudioFile;
        }
        if (typeof audioFullname !== 'undefined' && audioFullname && typeof getFileFromDB === 'function') {
            try {
                const stored = await getFileFromDB('lastAudio');
                if (stored) {
                    lastAudioFile = stored;
                    activeEditorAudioFile = stored;
                    return stored;
                }
            } catch (_) {}
        }
        activeEditorAudioFile = null;
        return null;
    }

    function getSelectedAudioFile() {
        return customAudioFile || activeEditorAudioFile || null;
    }

    function setPreviewPlayerFile(file) {
        const player = el('tr-audio-player');
        if (!player) return;
        if (previewAudioUrl) {
            URL.revokeObjectURL(previewAudioUrl);
            previewAudioUrl = null;
        }
        previewAudioFile = file || null;
        if (file) {
            previewAudioUrl = URL.createObjectURL(file);
            player.src = previewAudioUrl;
            player.classList.remove('tr-hidden');
        } else {
            player.removeAttribute('src');
            player.load();
            player.classList.add('tr-hidden');
        }
    }

    function refreshAudioUI() {
        const f = getSelectedAudioFile();
        const activeBox = el('tr-audio-active');
        const nameEl = el('tr-audio-name');
        const subEl = el('tr-audio-sub');
        const clearBtn = el('tr-btn-clear-audio');
        const loadEdBtn = el('tr-btn-load-audio-editor');
        const dropEl = el('tr-dropzone');
        if (!activeBox) return;

        if (f) {
            activeBox.classList.remove('tr-hidden');
            nameEl.textContent = f.name || 'audio';
            const srcLabel = customAudioFile
                ? (customAudioSource === 'mic' ? 'Mic recording' : 'Custom file')
                : 'Editor audio';
            subEl.textContent = `${srcLabel} · ${formatBytes(f.size)}`;
            if (loadEdBtn) loadEdBtn.classList.toggle('tr-hidden', !customAudioFile);
            if (clearBtn) {
                clearBtn.textContent = activeEditorAudioFile ? 'Use Editor' : 'Clear';
                clearBtn.classList.toggle('tr-hidden', !customAudioFile);
            }
            if (dropEl) dropEl.querySelector('.tr-dropzone-main').textContent = 'Drop another file to override';
            if (previewAudioFile !== f || !previewAudioUrl) {
                setPreviewPlayerFile(f);
            }
        } else {
            activeBox.classList.add('tr-hidden');
            if (loadEdBtn) loadEdBtn.classList.add('tr-hidden');
            if (clearBtn) clearBtn.classList.add('tr-hidden');
            if (dropEl) dropEl.querySelector('.tr-dropzone-main').textContent = 'Drop audio/video file here or click to browse';
            setPreviewPlayerFile(null);
        }
        updateApplyButton();
    }

    function loadCustomAudioToEditor() {
        if (!customAudioFile) {
            notify('No custom audio or microphone recording selected.', 'info', 2500);
            return false;
        }
        if (typeof handleAudioFile !== 'function') {
            notify('Editor audio loader is unavailable.', 'error');
            return false;
        }
        const curName = (typeof audioFullname !== 'undefined' && audioFullname) ? audioFullname : '';
        const hasLoadedAudio = Boolean(curName) || Boolean(typeof audio !== 'undefined' && audio && audio.src);
        if (hasLoadedAudio) {
            const msg = curName
                ? `Replace the currently loaded audio ("${curName}") with "${customAudioFile.name}"?`
                : `Replace the currently loaded audio with "${customAudioFile.name}"?`;
            if (!confirm(msg)) return false;
        }
        const fileToLoad = customAudioFile;
        handleAudioFile(fileToLoad, false);
        activeEditorAudioFile = fileToLoad;
        customAudioFile = null;
        customAudioSource = null;
        if (el('tr-audio-input')) el('tr-audio-input').value = '';
        refreshAudioUI();
        notify(`Loaded "${fileToLoad.name}" into editor.`, 'success', 3200);
        return true;
    }

    // ── Microphone Recorder Helpers ──
    function fmtMicClock(sec) {
        const s = Math.max(0, Math.floor(sec || 0));
        return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    }

    function setMicStatus(msg, isError = false) {
        const statusEl = el('tr-mic-status');
        if (!statusEl) return;
        statusEl.textContent = msg || '';
        statusEl.classList.toggle('error', Boolean(isError));
    }

    function releaseMicStream() {
        if (micTimer) {
            clearInterval(micTimer);
            micTimer = null;
        }
        if (micStream) {
            micStream.getTracks().forEach((t) => t.stop());
            micStream = null;
        }
        if (el('tr-mic-btn')) el('tr-mic-btn').classList.remove('recording');
        if (el('tr-mic-label')) el('tr-mic-label').textContent = 'Record from Microphone';
        if (el('tr-mic-device')) el('tr-mic-device').disabled = false;
        if (el('tr-mic-refresh')) el('tr-mic-refresh').disabled = false;
    }

    function stopMicRecordingIfActive() {
        if (micRecorder && micRecorder.state === 'recording') {
            try { micRecorder.stop(); } catch (_) { releaseMicStream(); micRecorder = null; }
        }
    }

    async function refreshMicDevices(showFeedback = false) {
        const sel = el('tr-mic-device');
        if (!sel || !navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
        try {
            const prev = sel.value;
            const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
            const options = [new Option('Default microphone', '')];
            devices.forEach((d, idx) => options.push(new Option(d.label || `Microphone ${idx + 1}`, d.deviceId)));
            sel.replaceChildren(...options);
            sel.value = devices.some((d) => d.deviceId === prev) ? prev : '';
            if (showFeedback) {
                setMicStatus(devices.length ? `${devices.length} microphone${devices.length === 1 ? '' : 's'} detected.` : 'No microphone devices detected.', !devices.length);
            }
        } catch (err) {
            if (showFeedback) setMicStatus(`Could not list microphones: ${err.message || err}`, true);
        }
    }

    function encodeMonoWav(audioBuffer) {
        const sampleRate = audioBuffer.sampleRate;
        const numSamples = audioBuffer.length;
        const numChannels = audioBuffer.numberOfChannels;

        // Mix down to mono Float32 for compact size and clean speech transcription
        const mono = new Float32Array(numSamples);
        for (let ch = 0; ch < numChannels; ch++) {
            const data = audioBuffer.getChannelData(ch);
            for (let i = 0; i < numSamples; i++) mono[i] += data[i];
        }
        if (numChannels > 1) {
            const inv = 1 / numChannels;
            for (let i = 0; i < numSamples; i++) mono[i] *= inv;
        }

        const dataBytes = numSamples * 2;
        const buffer = new ArrayBuffer(44 + dataBytes);
        const view = new DataView(buffer);
        const writeStr = (offset, str) => {
            for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
        };

        writeStr(0, 'RIFF');
        view.setUint32(4, 36 + dataBytes, true);
        writeStr(8, 'WAVE');
        writeStr(12, 'fmt ');
        view.setUint32(16, 16, true);           // PCM chunk size
        view.setUint16(20, 1, true);            // PCM format
        view.setUint16(22, 1, true);            // 1 channel (mono)
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, sampleRate * 2, true); // byte rate
        view.setUint16(32, 2, true);            // block align
        view.setUint16(34, 16, true);           // bits per sample
        writeStr(36, 'data');
        view.setUint32(40, dataBytes, true);

        let offset = 44;
        for (let i = 0; i < numSamples; i++, offset += 2) {
            const s = Math.max(-1, Math.min(1, mono[i]));
            view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
        }
        return new Blob([buffer], { type: 'audio/wav' });
    }

    async function blobToWavFile(blob, baseName) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return null;
        const ctx = new AudioCtx();
        try {
            const arr = await blob.arrayBuffer();
            const audioBuf = await ctx.decodeAudioData(arr);
            const wavBlob = encodeMonoWav(audioBuf);
            return new File([wavBlob], `${baseName}.wav`, { type: 'audio/wav' });
        } catch (err) {
            console.warn('[mic] WAV conversion failed, using original blob:', err);
            return null;
        } finally {
            try { await ctx.close(); } catch (_) {}
        }
    }

    async function toggleMicRecording() {
        if (micStarting) return;
        if (micRecorder && micRecorder.state === 'recording') {
            if (el('tr-mic-label')) el('tr-mic-label').textContent = 'Finishing...';
            try { micRecorder.stop(); } catch (err) {
                setMicStatus(`Could not stop recording: ${err.message || err}`, true);
                releaseMicStream();
                micRecorder = null;
            }
            return;
        }

        if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
            setMicStatus('Microphone requires HTTPS or http://localhost / http://127.0.0.1.', true);
            return;
        }
        if (typeof MediaRecorder === 'undefined') {
            setMicStatus('This browser does not support MediaRecorder.', true);
            return;
        }

        const myMicSeq = ++micSeq;
        micStarting = true;
        const deviceId = el('tr-mic-device') ? el('tr-mic-device').value : '';
        if (el('tr-mic-btn')) el('tr-mic-btn').disabled = true;
        if (el('tr-mic-device')) el('tr-mic-device').disabled = true;
        if (el('tr-mic-refresh')) el('tr-mic-refresh').disabled = true;
        setMicStatus('Requesting microphone access...');

        try {
            const audioConstraints = deviceId
                ? { deviceId: { exact: deviceId }, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
                : { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
            const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
            if (myMicSeq !== micSeq) {
                stream.getTracks().forEach(t => { try { t.stop(); } catch (_) {} });
                return;
            }
            micStream = stream;
            micStream.getTracks().forEach(track => {
                track.onended = () => {
                    if (micRecorder && micRecorder.state === 'recording') {
                        try { micRecorder.stop(); } catch (_) {}
                        setMicStatus('Microphone disconnected — recording stopped.', true);
                    }
                };
            });
            await refreshMicDevices(false);
            if (myMicSeq !== micSeq) {
                releaseMicStream();
                return;
            }
            if (el('tr-mic-device')) el('tr-mic-device').disabled = true;
            if (el('tr-mic-refresh')) el('tr-mic-refresh').disabled = true;

            const preferred = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
            const mimeType = preferred.find((t) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) || '';
            const rec = mimeType ? new MediaRecorder(micStream, { mimeType }) : new MediaRecorder(micStream);
            micRecorder = rec;
            micChunks = [];

            rec.ondataavailable = (evt) => {
                if (myMicSeq === micSeq && evt.data && evt.data.size > 0) micChunks.push(evt.data);
            };
            rec.onerror = (evt) => {
                setMicStatus(`Recording error: ${(evt.error && evt.error.message) || 'Unknown error'}`, true);
                micRecorder = null;
                micChunks = [];
                releaseMicStream();
            };
            rec.onstop = async () => {
                if (myMicSeq !== micSeq) { releaseMicStream(); return; }
                const actualMime = rec.mimeType || (micChunks[0] && micChunks[0].type) || 'audio/webm';
                const ext = actualMime.includes('ogg') ? 'ogg' : actualMime.includes('mp4') ? 'm4a' : actualMime.includes('wav') ? 'wav' : 'webm';
                const blob = new Blob(micChunks, { type: actualMime });
                micChunks = [];
                micRecorder = null;
                releaseMicStream();

                if (!blob.size) {
                    setMicStatus('Recording is empty. Check your microphone and retry.', true);
                    return;
                }
                const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
                const baseName = `mic-recording-${stamp}`;
                setMicStatus('Finalizing recording...');

                // Skip heavy PCM WAV conversion for oversized clips to avoid ~400MB+ RAM spikes
                let recFile = blob.size <= MAX_WAV_CONVERT_BYTES ? await blobToWavFile(blob, baseName) : null;
                if (myMicSeq !== micSeq) return; // superseded by newer recording/clear
                if (!recFile) {
                    recFile = new File([blob], `${baseName}.${ext}`, { type: actualMime });
                }

                customAudioFile = recFile;
                customAudioSource = 'mic';
                if (el('tr-audio-input')) el('tr-audio-input').value = '';
                refreshAudioUI();
                setMicStatus(`Recording ready (${formatBytes(recFile.size)}). Click "To Editor" to replace editor audio.`);
            };

            rec.start(250);
            micStartedAt = Date.now();
            if (el('tr-mic-btn')) el('tr-mic-btn').classList.add('recording');
            if (el('tr-mic-label')) el('tr-mic-label').textContent = 'Stop Recording (00:00)';
            setMicStatus('Recording... click again to stop.');
            micTimer = setInterval(() => {
                const sec = (Date.now() - micStartedAt) / 1000;
                if (el('tr-mic-label')) el('tr-mic-label').textContent = `Stop Recording (${fmtMicClock(sec)})`;
            }, 250);
        } catch (err) {
            releaseMicStream();
            micRecorder = null;
            micChunks = [];
            const detail = err.name === 'NotAllowedError'
                ? 'Permission denied. Allow microphone access in browser settings.'
                : err.name === 'NotFoundError'
                    ? 'No microphone found. Connect a mic and retry.'
                    : err.name === 'NotReadableError'
                        ? 'Microphone is already in use by another app.'
                        : (err.message || err.name);
            setMicStatus(`Mic error: ${detail}`, true);
        } finally {
            micStarting = false;
            if (el('tr-mic-btn')) el('tr-mic-btn').disabled = false;
        }
    }

    // ── Timer & Status Helpers ──
    function startTimer() {
        const t0 = performance.now();
        if (el('tr-elapsed')) el('tr-elapsed').textContent = '0.0s';
        if (el('qt-prog-elapsed')) el('qt-prog-elapsed').textContent = '0.0s';
        clearInterval(timerInterval);
        timerInterval = setInterval(() => {
            const label = `${((performance.now() - t0) / 1000).toFixed(1)}s`;
            if (el('tr-elapsed')) el('tr-elapsed').textContent = label;
            if (el('qt-prog-elapsed')) el('qt-prog-elapsed').textContent = label;
        }, 100);
        return t0;
    }

    function stopTimer() {
        clearInterval(timerInterval);
        timerInterval = null;
    }

    function setQuickWidgetVisible(show, state = 'busy', title = null) {
        const w = el('qt-progress-widget');
        if (!w) return;
        clearTimeout(quickHideTimer);
        w.classList.toggle('tr-hidden', !show);
        w.classList.remove('state-ok', 'state-warn', 'state-err');
        if (state === 'ok') w.classList.add('state-ok');
        else if (state === 'warn') w.classList.add('state-warn');
        else if (state === 'err') w.classList.add('state-err');

        const icon = el('qt-prog-icon');
        if (icon) {
            if (state === 'busy') icon.className = 'fas fa-spinner fa-spin qt-prog-icon';
            else if (state === 'ok') icon.className = 'fas fa-check-circle qt-prog-icon';
            else if (state === 'warn') icon.className = 'fas fa-triangle-exclamation qt-prog-icon';
            else if (state === 'err') icon.className = 'fas fa-times-circle qt-prog-icon';
        }
        if (title !== null && el('qt-prog-title')) {
            el('qt-prog-title').textContent = title;
        }
    }

    function scheduleQuickWidgetHide(delayMs = 2600) {
        clearTimeout(quickHideTimer);
        quickHideTimer = setTimeout(() => {
            if (!isRunning && el('qt-progress-widget')) {
                el('qt-progress-widget').classList.add('tr-hidden');
            }
        }, delayMs);
    }

    function setStatus(msg, state = 'idle') {
        const line = el('tr-status-line');
        const text = el('tr-status-text');
        if (text) text.textContent = msg;
        if (line) {
            line.className = 'tr-status-line' + (state === 'ok' ? ' ok' : state === 'warn' ? ' warn' : state === 'err' ? ' err' : '');
        }
        const qtText = el('qt-prog-status');
        if (qtText) {
            qtText.textContent = msg;
            qtText.title = msg;
        }
    }

    function setProgress(pct, indeterminate = false, visible = true) {
        const wrap = el('tr-progress-wrap');
        const bar = el('tr-progress-bar');
        if (wrap && bar) {
            wrap.classList.toggle('tr-hidden', !visible);
            bar.classList.toggle('indeterminate', indeterminate);
            bar.style.width = indeterminate ? '35%' : `${clampNum(pct, 0, 100, 0)}%`;
        }
        const qtBar = el('qt-prog-bar');
        if (qtBar) {
            qtBar.classList.toggle('indeterminate', indeterminate && visible);
            qtBar.style.width = !visible ? '100%' : (indeterminate ? '35%' : `${clampNum(pct, 0, 100, 0)}%`);
        }
    }

    function setRunningUI(running) {
        isRunning = running;
        const runBtn = el('tr-btn-run');
        const runTopBtn = el('tr-btn-run-top');
        const abortBtn = el('tr-btn-abort');
        const abortTopBtn = el('tr-btn-abort-top');
        const resetBtn = el('tr-btn-reset');
        const qtAbortBtn = el('qt-prog-abort');
        const quickBtn = el('btn-quick-transcribe');
        if (runBtn) runBtn.disabled = running;
        if (resetBtn) resetBtn.disabled = running;
        ['tr-prov-cohere', 'tr-prov-whisperx', 'tr-cohere-url', 'tr-cohere-switch', 'tr-wx-url', 'tr-wx-apimode'].forEach((id) => {
            if (el(id)) el(id).disabled = running;
        });
        if (runTopBtn) {
            runTopBtn.disabled = running;
            runTopBtn.classList.toggle('tr-hidden', running);
        }
        if (abortBtn) {
            abortBtn.disabled = !running;
            abortBtn.textContent = 'Abort';
        }
        if (abortTopBtn) {
            abortTopBtn.disabled = !running;
            abortTopBtn.classList.toggle('tr-hidden', !running);
            abortTopBtn.innerHTML = '<i class="fas fa-stop"></i> Abort';
        }
        if (qtAbortBtn) {
            qtAbortBtn.disabled = !running;
            qtAbortBtn.classList.toggle('tr-hidden', !running);
            qtAbortBtn.innerHTML = '<i class="fas fa-stop"></i> Abort';
        }
        if (quickBtn) {
            quickBtn.classList.toggle('is-busy', running);
            quickBtn.title = running
                ? 'Transcribing... click to view progress / abort'
                : 'Quick Transcribe (Local API: Cohere / WhisperX) (B)';
            quickBtn.innerHTML = running
                ? '<i class="fas fa-spinner fa-spin"></i> <span>Transcribe</span>'
                : '<i class="fas fa-microphone"></i> <span>Transcribe</span>';
        }
        updateRunButtonLabel();
    }

    function updateRunButtonLabel() {
        let label;
        if (cfg.provider === 'cohere') {
            label = cfg.cohere.mode === 'align' ? 'Run Forced Alignment' : 'Run Transcription';
        } else {
            label = cfg.whisperx.task === 'translate' ? 'Run Translation' : 'Run Transcription';
        }
        const runBtn = el('tr-btn-run');
        if (runBtn) runBtn.textContent = label;
        const runTopLabel = el('tr-btn-run-top-label');
        if (runTopLabel) runTopLabel.textContent = label;
    }

    // ── Health Checks ──
    async function fetchCohereHealth(base, signal) {
        const res = await fetch(`${base}/health`, { headers: cohereHeaders(), signal });
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('json')) throw new Error(`NOT_JSON:${res.status}`);
        return { res, data: await res.json() };
    }

    async function checkHealth(syncDropdown = false) {
        const seq = ++healthSeq;
        const pill = el('tr-health-pill');
        const dot = el('tr-health-dot');
        const label = el('tr-health-text');
        if (!pill || !dot || !label) return false;

        dot.className = 'tr-dot busy';
        pill.className = 'tr-health-pill';
        label.textContent = 'Checking API...';
        pill.title = 'Click to re-check API health';

        const ctrl = new AbortController();
        const timeout = setTimeout(() => ctrl.abort(), 10000);

        try {
            if (cfg.provider === 'cohere') {
                const base = normalizeUrl(cfg.cohere.url, 'http://127.0.0.1:8000');
                let out;
                try {
                    out = await fetchCohereHealth(base, ctrl.signal);
                } catch (e) {
                    if (!/\/api$/.test(base) && String(e.message).startsWith('NOT_JSON')) {
                        out = await fetchCohereHealth(`${base}/api`, ctrl.signal);
                        if (seq !== healthSeq) return false;
                        cfg.cohere.url = `${base}/api`;
                        if (el('tr-cohere-url')) el('tr-cohere-url').value = cfg.cohere.url;
                        saveCfg();
                    } else {
                        throw e;
                    }
                }
                if (seq !== healthSeq) return false;
                const { res, data } = out;
                if (!res.ok) throw new Error(extractApiError(data, res.status));

                const isUp = data.status === 'ready' || data.status === 'ok';
                const activeModel = data.model || data.active_model;
                if (isUp && activeModel) {
                    const short = String(activeModel).split('/').pop();
                    dot.className = 'tr-dot ok';
                    pill.className = 'tr-health-pill ok';
                    label.textContent = `${data.offline ? 'Offline' : 'Online'} · ${short} (${data.device || '?'})`;
                    if (syncDropdown && el('tr-cohere-model')) {
                        const sel = el('tr-cohere-model');
                        if (Array.from(sel.options).some(o => o.value === activeModel)) {
                            sel.value = activeModel;
                            cfg.cohere.model = activeModel;
                            saveCfg();
                        }
                    }
                    return true;
                } else if (isUp) {
                    dot.className = 'tr-dot busy';
                    label.textContent = 'Connected · no model';
                    return true;
                } else if (data.status === 'loading') {
                    dot.className = 'tr-dot busy';
                    label.textContent = 'Loading model...';
                    return false;
                } else {
                    dot.className = 'tr-dot err';
                    pill.className = 'tr-health-pill err';
                    label.textContent = 'Model error';
                    pill.title = data.last_error || 'Cohere model error';
                    return false;
                }
            } else {
                const base = normalizeUrl(cfg.whisperx.url, 'http://127.0.0.1:8765');
                const [hRes, mRes] = await Promise.all([
                    fetch(`${base}/api/health`, { signal: ctrl.signal, cache: 'no-store' }),
                    fetch(`${base}/api/models`, { signal: ctrl.signal, cache: 'no-store' }).catch(() => null),
                ]);
                if (seq !== healthSeq) return false;
                const hCt = hRes.headers.get('content-type') || '';
                if (!hCt.includes('json')) throw new Error(`Not WhisperX API JSON (HTTP ${hRes.status})`);
                const health = await hRes.json();
                if (!hRes.ok || health.status !== 'ok') throw new Error(health.detail || 'Health check failed');

                if (mRes && mRes.ok) {
                    const mData = await mRes.json().catch(() => null);
                    if (mData && Array.isArray(mData.models) && mData.models.length && el('tr-wx-model')) {
                        const sel = el('tr-wx-model');
                        const prev = cfg.whisperx.model;
                        sel.replaceChildren(...mData.models.map((name) => {
                            const o = document.createElement('option');
                            o.value = name;
                            const cached = mData.cache && mData.cache[name] && mData.cache[name].downloaded;
                            o.textContent = cached ? `${name} (cached)` : name;
                            return o;
                        }));
                        sel.value = mData.models.includes(prev) ? prev : (mData.models.includes('small') ? 'small' : mData.models[0]);
                        cfg.whisperx.model = sel.value;
                        saveCfg();
                    }
                }

                const dev = health.cuda_available ? 'CUDA' : 'CPU';
                const ver = health.whisperx_version ? `v${health.whisperx_version}` : 'ready';
                dot.className = 'tr-dot ok';
                pill.className = 'tr-health-pill ok';
                label.textContent = `Online · WhisperX ${ver} (${dev})`;
                pill.title = `Python ${health.python || '?'} · PyTorch ${health.torch_version || '?'} · ${health.cuda_available ? (health.cuda_device || 'CUDA') : 'CPU'}`;
                return true;
            }
        } catch (e) {
            if (seq !== healthSeq) return false;
            dot.className = 'tr-dot err';
            pill.className = 'tr-health-pill err';
            label.textContent = 'API Offline (retry)';
            const msg = e && e.name === 'AbortError'
                ? 'Timed out after 10s. Is the local server running?'
                : (e instanceof TypeError ? 'Cannot reach server or blocked by CORS.' : String(e.message || e));
            pill.title = msg;
            return false;
        } finally {
            clearTimeout(timeout);
        }
    }

    async function switchCohereModel() {
        if (isRunning) {
            notify('Cannot switch models while a transcription job is running.', 'warning');
            return;
        }
        const targetModel = el('tr-cohere-model').value;
        const base = normalizeUrl(cfg.cohere.url, 'http://127.0.0.1:8000');
        const btn = el('tr-cohere-switch');
        btn.disabled = true;
        setStatus(`Switching model to ${targetModel.split('/').pop()}...`);
        setProgress(0, true, true);
        const t0 = startTimer();
        const swCtrl = new AbortController();
        const swTimer = setTimeout(() => swCtrl.abort(), 120000);
        try {
            const res = await fetch(`${base}/models/switch`, {
                method: 'POST',
                headers: cohereHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify({ model: targetModel }),
                signal: swCtrl.signal,
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(extractApiError(data, res.status));
            const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
            if (data.fallback_used) {
                if (data.model && el('tr-cohere-model')) {
                    if (Array.from(el('tr-cohere-model').options).some(o => o.value === data.model)) {
                        el('tr-cohere-model').value = data.model;
                    }
                    cfg.cohere.model = data.model;
                    saveCfg();
                }
                setStatus(`Auto-fallback to ${(data.model || '').split('/').pop()} on ${data.device} (${elapsed}s).`, 'warn');
            } else {
                cfg.cohere.model = data.model || targetModel;
                saveCfg();
                setStatus(`Loaded ${(data.model || targetModel).split('/').pop()} on ${data.device} (${elapsed}s).`, 'ok');
            }
            checkHealth(true);
        } catch (err) {
            const msg = err && err.name === 'AbortError' ? 'Model switch timed out after 120s.' : err.message;
            setStatus(`Model switch error: ${msg}`, 'err');
            notify(msg, 'error', 4500);
        } finally {
            clearTimeout(swTimer);
            stopTimer();
            setProgress(0, false, false);
            btn.disabled = false;
        }
    }

    // ── Normalize API Payloads ──
    function normalizeCohereResult(data, file, fallbackMode) {
        const safeData = isPlainObj(data) ? data : {};
        const words = Array.isArray(safeData.words)
            ? safeData.words.filter(isPlainObj).map((w) => ({
                word: String(w.word || w.text || '').trim(),
                start: Number.isFinite(Number(w.start)) ? Number(w.start) : 0,
                end: Number.isFinite(Number(w.end)) ? Number(w.end) : (Number.isFinite(Number(w.start)) ? Number(w.start) : 0),
            })).filter((w) => w.word)
            : [];
        const warnings = [];
        if (safeData.model_fallback) {
            const fbModel = isPlainObj(safeData.model_fallback) ? (safeData.model_fallback.fallback_model || safeData.model) : safeData.model;
            const fbReason = isPlainObj(safeData.model_fallback) ? (safeData.model_fallback.reason || 'memory limit') : 'auto-fallback';
            warnings.push(`Model auto-fallback to ${fbModel} (${fbReason}).`);
        } else if (safeData.alignment_error) {
            warnings.push(`Alignment warning: ${safeData.alignment_error}`);
        }
        return {
            provider: 'cohere',
            mode: safeData.mode || fallbackMode || 'transcribe',
            model: safeData.model || cfg.cohere.model,
            device: safeData.device || '',
            filename: safeData.filename || (file && file.name) || 'audio',
            language: safeData.language || cfg.cohere.language || 'auto',
            duration: Number.isFinite(Number(safeData.duration)) ? Number(safeData.duration) : 0,
            text: typeof safeData.text === 'string' ? safeData.text : words.map((w) => w.word).join(' '),
            words,
            segments: [],
            warnings,
            raw: safeData,
        };
    }

    function normalizeWhisperXResult(res, file) {
        const safeRes = isPlainObj(res) ? res : {};
        const rawSegments = Array.isArray(safeRes.segments) ? safeRes.segments.filter(isPlainObj) : [];
        const flatSortedWords = Array.isArray(safeRes.words)
            ? safeRes.words.filter(w => isPlainObj(w) && Number.isFinite(Number(w.start))).slice().sort((a, b) => Number(a.start) - Number(b.start))
            : [];
        let flatCursor = 0;
        const flatWords = [];
        const pushNormWord = (w, fallbackStart, speaker) => {
            if (!isPlainObj(w)) return null;
            const txt = String(w.word || w.text || '').trim();
            if (!txt) return null;
            const hasStart = w.start !== undefined && w.start !== null && typeof w.start !== 'boolean' && Number.isFinite(Number(w.start));
            const hasEnd = w.end !== undefined && w.end !== null && typeof w.end !== 'boolean' && Number.isFinite(Number(w.end));
            const ws = hasStart ? Number(w.start) : fallbackStart;
            const we = hasEnd ? Number(w.end) : ws;
            const obj = { word: txt, start: ws, end: we, speaker: speaker || '' };
            const hasScore = w.score !== undefined && w.score !== null && w.score !== '' && typeof w.score !== 'boolean' && Number.isFinite(Number(w.score));
            if (hasScore) {
                obj.confidence = Math.round(Number(w.score) * 100);
                obj.score = Number(w.score);
            }
            return obj;
        };

        const normSegments = rawSegments.map((seg, idx) => {
            const segStart = Number.isFinite(Number(seg.start)) ? Number(seg.start) : 0;
            const segEnd = Number.isFinite(Number(seg.end)) ? Number(seg.end) : segStart;
            const speaker = seg.speaker || seg.speaker_id || '';
            let segWords = Array.isArray(seg.words) ? seg.words : [];

            // Assign each flat v1 word to at most one segment (prevents boundary duplication & gap loss)
            if (!segWords.length && flatSortedWords.length) {
                const nextSeg = rawSegments[idx + 1];
                const nextStart = nextSeg && Number.isFinite(Number(nextSeg.start)) ? Number(nextSeg.start) : Infinity;
                const upper = idx === rawSegments.length - 1 ? Infinity : Math.min(segEnd, nextStart);
                const assigned = [];
                while (flatCursor < flatSortedWords.length) {
                    const at = Number(flatSortedWords[flatCursor].start);
                    if (at < upper || (idx === rawSegments.length - 1 && at <= segEnd + 0.001)) {
                        assigned.push(flatSortedWords[flatCursor++]);
                    } else {
                        break;
                    }
                }
                segWords = assigned;
            }

            const normWords = [];
            for (const w of segWords) {
                const obj = pushNormWord(w, segStart, speaker);
                if (!obj) continue;
                normWords.push(obj);
                flatWords.push(obj);
            }

            return {
                start: segStart,
                end: segEnd,
                text: String(seg.text || '').trim(),
                words: normWords,
                speaker,
            };
        });

        // If no segments returned but flat words exist (preserving score/confidence)
        if (!flatWords.length && Array.isArray(safeRes.words)) {
            for (const w of safeRes.words) {
                const obj = pushNormWord(w, 0, '');
                if (obj) flatWords.push(obj);
            }
        }

        const warnings = Array.isArray(safeRes.warnings) ? safeRes.warnings.slice() : [];
        if (safeRes.fallback_used && safeRes.requested_model && safeRes.requested_model !== safeRes.model) {
            warnings.unshift(`Auto-fallback: ${safeRes.requested_model} → ${safeRes.model} (${safeRes.device || ''}).`);
        }

        return {
            provider: 'whisperx',
            mode: res.task || cfg.whisperx.task || 'transcribe',
            model: res.model || cfg.whisperx.model,
            device: res.device || '',
            filename: res.source_file || (file && file.name) || 'audio',
            language: res.output_language || res.source_language || res.language || 'auto',
            duration: Number(res.duration) || 0,
            text: res.text || normSegments.map((s) => s.text).join('\n'),
            words: flatWords,
            segments: normSegments,
            warnings,
            raw: res,
        };
    }

    // ── Execution ──
    async function runRequest(options = {}) {
        if (isRunning) return;
        const file = getSelectedAudioFile();
        if (!file) {
            notify('Select an audio file (or load one into the editor) first.', 'warning', 3500);
            return;
        }
        if (cfg.provider === 'cohere' && cfg.cohere.mode === 'align' && !el('tr-align-text').value.trim()) {
            notify('Enter reference lyrics/transcript for Forced Alignment.', 'warning');
            el('tr-align-text').focus();
            return;
        }
        if (cfg.provider === 'whisperx' && cfg.whisperx.diarize && !el('tr-wx-hftoken').value.trim()) {
            notify('Enter a Hugging Face read token to enable diarization.', 'warning');
            el('tr-wx-hftoken').focus();
            return;
        }

        autoLoadOnSuccess = Boolean(options.autoLoad);
        quickWidgetMode = Boolean(options.compactWidget);
        abortRequested = false;
        const jobProvider = cfg.provider;
        activeJobProvider = jobProvider;
        activeJobUrl = jobProvider === 'whisperx'
            ? normalizeUrl(cfg.whisperx.url, 'http://127.0.0.1:8765')
            : normalizeUrl(cfg.cohere.url, 'http://127.0.0.1:8000');
        activeJobApiMode = jobProvider === 'whisperx' ? cfg.whisperx.apiMode : 'v2';
        const initialLyricsSig = (typeof lines !== 'undefined' && Array.isArray(lines)) ? JSON.stringify(lines) : '[]';
        const initialAudioName = typeof audioFilename !== 'undefined' ? String(audioFilename || '') : '';
        abortCtrl = new AbortController();
        clearTimeout(pollTimer);
        clearTimeout(abortFallbackTimer);
        clearTimeout(quickHideTimer);

        const provShort = cfg.provider === 'whisperx'
            ? `WhisperX (${cfg.whisperx.model})`
            : `Cohere (${String(cfg.cohere.model).split('/').pop()})`;
        if (el('qt-prog-title')) el('qt-prog-title').textContent = `Transcribing · ${provShort}`;
        if (quickWidgetMode) {
            setQuickWidgetVisible(true, 'busy', `Transcribing · ${provShort}`);
        }

        setRunningUI(true);
        const t0 = startTimer();
        setProgress(0, true, true);
        if (el('tr-warnings')) el('tr-warnings').innerHTML = '';

        try {
            let normalized;
            if (cfg.provider === 'cohere') {
                normalized = await runCohere(file, abortCtrl.signal);
            } else {
                normalized = await runWhisperX(file, abortCtrl.signal);
            }

            if (!normalized) {
                setStatus('Request aborted.', 'idle');
                if (quickWidgetMode) {
                    setQuickWidgetVisible(true, 'warn', 'Transcription Aborted');
                    scheduleQuickWidgetHide(2500);
                }
                notify('Transcription aborted.', 'info', 2200);
                return; // aborted cleanly
            }

            const elapsed = ((performance.now() - t0) / 1000).toFixed(2);
            normalized.elapsed = elapsed;
            lastResults[jobProvider] = normalized;
            if (cfg.provider === jobProvider) {
                syncResultViewForProvider();
            }

            const warnState = normalized.warnings && normalized.warnings.length ? 'warn' : 'ok';
            const verb = normalized.mode === 'align' ? 'Aligned' : (normalized.mode === 'translate' ? 'Translated' : 'Transcribed');
            setStatus(`${verb} in ${elapsed}s · ${normalized.words.length} words.`, warnState);
            setProgress(100, false, false);

            if (autoLoadOnSuccess) {
                const curLyricsSig = (typeof lines !== 'undefined' && Array.isArray(lines)) ? JSON.stringify(lines) : '[]';
                const curAudioName = typeof audioFilename !== 'undefined' ? String(audioFilename || '') : '';
                const userChangedEditor = (curLyricsSig !== initialLyricsSig) || (curAudioName !== initialAudioName);
                const hadLyrics = (typeof lines !== 'undefined' && lines.length > 0) || Boolean(typeof lyricsFullname !== 'undefined' && lyricsFullname);
                if (userChangedEditor && !confirm('You edited lyrics or audio while transcription was running. Replace current lyrics with the transcription result?')) {
                    if (quickWidgetMode) {
                        setQuickWidgetVisible(true, 'info', `${verb} Done (click to review)`);
                        scheduleQuickWidgetHide(4500);
                    }
                    notify(`${verb} finished (${elapsed}s). Open Transcribe to review & load.`, 'info', 4500);
                } else {
                    const ok = applyResultToEditor(normalized, { replaced: hadLyrics });
                    if (quickWidgetMode) {
                        setQuickWidgetVisible(true, warnState, ok ? `${verb} & Loaded` : `${verb} (check warnings)`);
                        scheduleQuickWidgetHide(2800);
                    }
                    if (ok && !quickWidgetMode) {
                        closeTranscribeModal({ dismissQuickConfirm: true });
                    }
                }
            } else {
                if (quickWidgetMode) {
                    setQuickWidgetVisible(true, warnState, `${verb} Done`);
                    scheduleQuickWidgetHide(2800);
                }
                notify(`${verb} successfully (${elapsed}s). Review preview and click Load into Editor.`, 'success', 3500);
            }
        } catch (err) {
            if (err && (err.name === 'AbortError' || err.message === '__ABORTED__')) {
                setStatus('Request aborted.', 'idle');
                if (quickWidgetMode) {
                    setQuickWidgetVisible(true, 'warn', 'Transcription Aborted');
                    scheduleQuickWidgetHide(2500);
                }
                notify('Transcription aborted.', 'info', 2200);
            } else {
                setStatus(`Error: ${err.message || err}`, 'err');
                if (quickWidgetMode) {
                    setQuickWidgetVisible(true, 'err', 'Transcription Failed');
                    scheduleQuickWidgetHide(6000);
                }
                notify(`Transcription failed: ${err.message || err}`, 'error', 5000);
            }
            setProgress(0, false, false);
        } finally {
            stopTimer();
            clearTimeout(pollTimer);
            clearTimeout(abortFallbackTimer);
            abortCtrl = null;
            activeJobId = null;
            activeJobProvider = null;
            abortRequested = false;
            autoLoadOnSuccess = false;
            quickWidgetMode = false;
            setRunningUI(false);
        }
    }

    async function runCohere(file, signal) {
        const base = normalizeUrl(cfg.cohere.url, 'http://127.0.0.1:8000');
        const jobId = genJobId();
        activeJobId = jobId;

        const form = new FormData();
        form.append('file', file, file.name);
        form.append('job_id', jobId);
        form.append('model', cfg.cohere.model);
        form.append('language', cfg.cohere.language);
        form.append('resolution', cfg.cohere.resolution);

        let endpoint = '/v2/audio/transcriptions';
        if (cfg.cohere.mode === 'transcribe') {
            form.append('transcript_mode', cfg.cohere.transcriptMode);
            form.append('punctuation', cfg.cohere.punctuation);
            form.append('word_timestamps', cfg.cohere.wordTimestamps);
            form.append('response_format', 'verbose_json');
            form.append('max_new_tokens', String(cfg.cohere.maxTokens));
            form.append('num_beams', String(cfg.cohere.numBeams));
            form.append('temperature', String(cfg.cohere.temperature));
            form.append('repetition_penalty', String(cfg.cohere.repPenalty));
            setStatus('Uploading & transcribing with Cohere...');
        } else {
            endpoint = '/align';
            form.append('transcript', el('tr-align-text').value.trim());
            setStatus('Uploading & running forced alignment with Cohere...');
        }

        const res = await fetch(`${base}${endpoint}`, {
            method: 'POST',
            headers: cohereHeaders(),
            body: form,
            signal,
        });

        const ct = res.headers.get('content-type') || '';
        let data;
        if (ct.includes('json')) {
            data = await res.json().catch(() => null);
            if (res.status === 499 || (data && data.status === 'aborted')) return null;
            if (!res.ok) throw new Error(extractApiError(data, res.status));
            if (!isPlainObj(data)) throw new Error('Cohere returned an invalid JSON payload.');
        } else {
            const textBody = await res.text();
            if (res.status === 499) return null;
            if (!res.ok) throw new Error(textBody || `HTTP ${res.status}`);
            data = { text: textBody, words: [], filename: file.name, model: cfg.cohere.model, language: cfg.cohere.language };
        }

        const headerModel = res.headers.get('X-Model-Used');
        const headerFallback = res.headers.get('X-Model-Fallback') === '1';
        if (headerModel && (!data.model || headerFallback)) {
            data.model = headerModel;
        }
        const normalized = normalizeCohereResult(data, file, cfg.cohere.mode);
        if (headerFallback && !data.model_fallback) {
            normalized.warnings.unshift(`Model auto-fallback to ${headerModel || data.model}.`);
        }
        return normalized;
    }

    async function runWhisperX(file, signal) {
        const base = activeJobUrl || normalizeUrl(cfg.whisperx.url, 'http://127.0.0.1:8765');
        const wx = cfg.whisperx;
        const fd = new FormData();
        fd.append('file', file, file.name);
        fd.append('model', wx.model);
        fd.append('device', wx.device);
        fd.append('compute_type', wx.computeType);
        fd.append('language', wx.language);
        fd.append('batch_size', String(wx.batchSize));
        fd.append('task', wx.task);
        fd.append('align', wx.task === 'transcribe' && wx.align ? 'true' : 'false');
        fd.append('diarize', wx.diarize ? 'true' : 'false');
        // Security: only send Hugging Face token when diarization is actually enabled
        if (wx.diarize) {
            const hfVal = el('tr-wx-hftoken') ? el('tr-wx-hftoken').value.trim() : '';
            if (hfVal) fd.append('hf_token', hfVal);
        }
        fd.append('min_speakers', String(wx.minSpeakers || 0));
        fd.append('max_speakers', String(wx.maxSpeakers || 0));
        fd.append('auto_fallback', wx.autoFallback ? 'true' : 'false');

        if (wx.apiMode === 'v1') {
            fd.append('response_format', 'verbose_json');
            if (wx.task === 'transcribe' && wx.align) {
                fd.append('timestamp_granularities[]', 'word');
            }
            const path = wx.task === 'translate' ? '/v1/audio/translations' : '/v1/audio/transcriptions';
            setStatus(`Sending synchronous WhisperX v1 ${wx.task} request...`);
            const res = await fetch(`${base}${path}`, { method: 'POST', body: fd, signal });
            const ct = res.headers.get('content-type') || '';
            const payload = ct.includes('json') ? await res.json().catch(() => null) : await res.text();
            if (!res.ok) {
                throw new Error(extractApiError(payload, res.status));
            }
            return normalizeWhisperXResult(payload, file);
        }

        // v2 async job with bounded polling, transient retry, and clean AbortSignal cleanup
        setStatus('Uploading media to WhisperX v2...');
        const createRes = await fetch(`${base}/v2/audio/transcriptions`, { method: 'POST', body: fd, signal });
        const createCt = createRes.headers.get('content-type') || '';
        const created = createCt.includes('json') ? await createRes.json().catch(() => null) : await createRes.text();
        if (!createRes.ok) {
            throw new Error(extractApiError(created, createRes.status));
        }
        const jobId = isPlainObj(created) ? (created.job_id || created.id) : null;
        if (!jobId) throw new Error('WhisperX did not return a job_id.');
        activeJobId = jobId;

        const pollStartedAt = Date.now();
        let consecutiveErrors = 0;

        while (true) {
            if (signal.aborted) throw new Error('__ABORTED__');
            if (Date.now() - pollStartedAt > POLL_MAX_DURATION_MS) {
                throw new Error('WhisperX job polling timed out after 60 minutes.');
            }
            let job = null;
            try {
                const pRes = await fetch(`${base}/v2/audio/transcriptions/${encodeURIComponent(jobId)}`, { signal, cache: 'no-store' });
                const pCt = pRes.headers.get('content-type') || '';
                const body = pCt.includes('json') ? await pRes.json().catch(() => null) : null;
                if (!pRes.ok) {
                    if (pRes.status >= 500 && ++consecutiveErrors < POLL_MAX_ERRORS) {
                        setStatus(`Transient HTTP ${pRes.status}, retrying (${consecutiveErrors}/${POLL_MAX_ERRORS})...`, 'warn');
                    } else {
                        throw new Error(extractApiError(body, pRes.status));
                    }
                } else if (!isPlainObj(body)) {
                    if (++consecutiveErrors >= POLL_MAX_ERRORS) {
                        throw new Error('WhisperX returned invalid JSON repeatedly during polling.');
                    }
                } else {
                    consecutiveErrors = 0;
                    job = body;
                }
            } catch (pollErr) {
                if (signal.aborted || (pollErr && (pollErr.name === 'AbortError' || pollErr.message === '__ABORTED__'))) {
                    throw new Error('__ABORTED__');
                }
                if (++consecutiveErrors >= POLL_MAX_ERRORS) throw pollErr;
            }

            if (job) {
                const pct = clampNum(Number(job.progress || 0), 0, 100, 0);
                setProgress(pct, pct === 0, true);
                setStatus(`${pct}% · ${job.message || job.status || 'Processing...'}`);

                if (job.status === 'completed') {
                    if (!job.result) throw new Error('WhisperX completed without result payload.');
                    return normalizeWhisperXResult(job.result, file);
                }
                if (job.status === 'cancelled') {
                    return null;
                }
                if (job.status === 'failed' || job.status === 'error') {
                    throw new Error(job.error || job.message || 'WhisperX job failed.');
                }
                if (job.status && !['queued', 'pending', 'running', 'processing', 'starting'].includes(String(job.status).toLowerCase())) {
                    throw new Error(`Unexpected WhisperX job status: ${job.status}`);
                }
            }

            await new Promise((resolve, reject) => {
                const onAbort = () => {
                    clearTimeout(pollTimer);
                    reject(new Error('__ABORTED__'));
                };
                pollTimer = setTimeout(() => {
                    signal.removeEventListener('abort', onAbort);
                    resolve();
                }, consecutiveErrors > 0 ? 2000 : 1000);
                signal.addEventListener('abort', onAbort, { once: true });
            });
        }
    }

    async function abortActive() {
        if (!isRunning || abortRequested) return;
        abortRequested = true;
        ['tr-btn-abort', 'tr-btn-abort-top', 'qt-prog-abort'].forEach((id) => {
            if (el(id)) { el(id).disabled = true; el(id).textContent = 'Aborting...'; }
        });
        setStatus('Aborting active job...');

        if (activeJobId && activeJobProvider === 'cohere') {
            const base = activeJobUrl || normalizeUrl(cfg.cohere.url, 'http://127.0.0.1:8000');
            abortFallbackTimer = setTimeout(() => abortCtrl && abortCtrl.abort(), 3500);
            try {
                const res = await fetch(`${base}/abort`, {
                    method: 'POST',
                    headers: cohereHeaders({ 'Content-Type': 'application/json' }),
                    body: JSON.stringify({ job_id: activeJobId }),
                });
                if (!res.ok && abortCtrl) abortCtrl.abort();
            } catch (_) {
                if (abortCtrl) abortCtrl.abort();
            }
        } else if (activeJobId && activeJobProvider === 'whisperx' && activeJobApiMode === 'v2') {
            const base = activeJobUrl || normalizeUrl(cfg.whisperx.url, 'http://127.0.0.1:8765');
            abortFallbackTimer = setTimeout(() => abortCtrl && abortCtrl.abort(), 6000);
            try {
                const res = await fetch(`${base}/v2/audio/transcriptions/${encodeURIComponent(activeJobId)}/abort`, { method: 'POST' });
                if (!res.ok && abortCtrl) abortCtrl.abort();
            } catch (_) {
                if (abortCtrl) abortCtrl.abort();
            }
        } else if (abortCtrl) {
            abortCtrl.abort();
        }
    }

    // ── Preview Rendering ──
    function renderWarnings(warnings) {
        const box = el('tr-warnings');
        if (!box) return;
        box.innerHTML = '';
        if (!Array.isArray(warnings) || !warnings.length) return;
        warnings.forEach((w) => {
            const div = document.createElement('div');
            div.className = 'tr-warn-box';
            div.textContent = w;
            box.appendChild(div);
        });
    }

    function updateStats(res, elapsedSec) {
        const bar = el('tr-stats');
        if (!bar) return;
        if (!res) {
            bar.classList.add('tr-hidden');
            return;
        }
        bar.classList.remove('tr-hidden');
        el('tr-st-provider').textContent = res.provider === 'whisperx' ? 'WhisperX' : 'Cohere';
        el('tr-st-model').textContent = String(res.model || '—').split('/').pop();
        el('tr-st-lang').textContent = res.language || '—';
        el('tr-st-words').textContent = String(res.words ? res.words.length : 0);
        if (elapsedSec !== undefined) {
            el('tr-st-time').textContent = elapsedSec === '—' ? '—' : `${elapsedSec}s`;
        }
    }

    function syncResultViewForProvider() {
        const cur = getCurrentResult();
        if (el('tr-json-out')) {
            el('tr-json-out').textContent = cur ? JSON.stringify(cur.raw, null, 2) : '{}';
        }
        renderWarnings(cur ? cur.warnings : []);
        updateStats(cur, cur ? (cur.elapsed ?? '—') : undefined);
        renderPreview();
        updateApplyButton();
        if (!isRunning) {
            if (cur) {
                const warnState = cur.warnings && cur.warnings.length ? 'warn' : 'ok';
                const provLabel = cur.provider === 'whisperx' ? 'WhisperX' : 'Cohere';
                const wLen = cur.words ? cur.words.length : 0;
                const timePart = cur.elapsed && cur.elapsed !== '—' ? ` in ${cur.elapsed}s` : '';
                setStatus(`${provLabel} result ready${timePart} · ${wLen} words.`, warnState);
            } else {
                setStatus('Ready. Press Ctrl+Enter to run.', 'idle');
            }
        }
    }

    function renderLinesPreviewInto(container, previewLines, opts = {}) {
        container.innerHTML = '';
        if (!previewLines.length) {
            container.innerHTML = '<div class="tr-empty">No lines to preview yet.</div>';
            return;
        }
        const filterQ = String(opts.filter || '').trim().toLowerCase();
        const player = opts.seekPlayer || null;
        const trackHighlight = Boolean(opts.trackHighlight);
        if (trackHighlight) {
            pvWordSpans = [];
            pvLineRows = [];
            pvResetHighlight();
        }

        previewLines.forEach((line, idx) => {
            const row = document.createElement('div');
            row.className = 'tr-line-row';
            if (trackHighlight) {
                pvLineRows.push({
                    el: row,
                    start: Number(line.start) || 0,
                    end: Math.max(Number(line.start) || 0, Number(line.end) || 0),
                });
            }

            const num = document.createElement('span');
            num.className = 'tr-line-num';
            num.textContent = String(idx + 1);
            row.appendChild(num);

            const lts = document.createElement('span');
            lts.className = 'tr-line-ts';
            lts.textContent = fmtClock(line.start);
            lts.title = `Jump to ${fmtClock(line.start)}`;
            if (player) {
                lts.onclick = () => {
                    if (player.getAttribute('src')) {
                        player.currentTime = Math.max(0, Number(line.start) || 0);
                        player.play().catch(() => {});
                    }
                };
            }
            row.appendChild(lts);

            const body = document.createElement('div');
            body.className = 'tr-line-words';

            if (line.speaker) {
                const sp = document.createElement('span');
                sp.className = 'tr-speaker-tag';
                sp.textContent = line.speaker;
                body.appendChild(sp);
            }

            if (Array.isArray(line.words) && line.words.length) {
                line.words.forEach((w) => {
                    const chip = document.createElement('span');
                    chip.className = 'tr-word-chip';
                    const txt = String(w.word !== undefined ? w.word : (w.text || '')).trim();
                    if (filterQ && txt.toLowerCase().includes(filterQ)) chip.classList.add('match');
                    const wSpan = document.createElement('span');
                    wSpan.textContent = txt;
                    const ts = document.createElement('span');
                    ts.className = 'ts';
                    ts.textContent = `${fmtClock(w.start)}–${fmtClock(w.end)}`;
                    chip.appendChild(wSpan);
                    chip.appendChild(ts);
                    chip.title = `${(Number(w.start) || 0).toFixed(2)}s – ${(Number(w.end) || 0).toFixed(2)}s`;
                    if (player) {
                        chip.onclick = () => {
                            if (player.getAttribute('src')) {
                                player.currentTime = Math.max(0, Number(w.start) || 0);
                                player.play().catch(() => {});
                            }
                        };
                    }
                    body.appendChild(chip);
                    if (trackHighlight) {
                        pvWordSpans.push({
                            el: chip,
                            start: Number(w.start) || 0,
                            end: Math.max(Number(w.start) || 0, Number(w.end) || 0),
                            rowIdx: idx,
                        });
                    }
                });
            } else {
                const plain = document.createElement('span');
                plain.className = 'tr-line-plain';
                plain.textContent = line.text || '';
                body.appendChild(plain);
            }

            row.appendChild(body);
            container.appendChild(row);
        });
    }

    function pvResetHighlight() {
        pvActiveWordIdx = -1;
        pvActiveLineIdx = -1;
        pvPastCount = 0;
    }

    function pvLastStartedIdx(t) {
        let lo = 0, hi = pvWordSpans.length - 1, found = -1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (pvWordSpans[mid].start <= t) {
                found = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        return found;
    }

    function pvSetPastCount(n) {
        if (n > pvPastCount) {
            for (let i = pvPastCount; i < n; i++) {
                if (pvWordSpans[i]) pvWordSpans[i].el.classList.add('past');
            }
        } else {
            for (let i = n; i < pvPastCount; i++) {
                if (pvWordSpans[i]) pvWordSpans[i].el.classList.remove('past');
            }
        }
        pvPastCount = n;
    }

    function syncPreviewHighlight(t, allowScroll) {
        const box = el('tr-preview-box');
        if (!box) return;

        let activeLineIdx = -1;

        if (pvWordSpans.length > 0) {
            const started = pvLastStartedIdx(t);
            let wIdx = -1;
            if (started >= 0) {
                const w = pvWordSpans[started];
                const endT = Math.max(w.start, w.end || w.start);
                if (t <= endT + 0.25) wIdx = started;
            }
            if (wIdx !== pvActiveWordIdx) {
                if (pvActiveWordIdx >= 0 && pvWordSpans[pvActiveWordIdx]) {
                    pvWordSpans[pvActiveWordIdx].el.classList.remove('active');
                }
                pvActiveWordIdx = wIdx;
                if (wIdx >= 0 && pvWordSpans[wIdx]) {
                    const activeEl = pvWordSpans[wIdx].el;
                    activeEl.classList.add('active');
                    if (allowScroll && cfg.autoScroll) {
                        const r = activeEl.getBoundingClientRect();
                        const b = box.getBoundingClientRect();
                        if (r.top < b.top + 10 || r.bottom > b.bottom - 10) {
                            box.scrollTo({
                                top: Math.max(0, box.scrollTop + (r.top - b.top) - box.clientHeight / 3),
                                behavior: 'smooth',
                            });
                        }
                    }
                }
            }
            pvSetPastCount(wIdx >= 0 ? wIdx : started + 1);
            if (wIdx >= 0 && pvWordSpans[wIdx]) activeLineIdx = pvWordSpans[wIdx].rowIdx;
        }

        // Fallback line match when no word is strictly active or when preview only has line timestamps
        if (activeLineIdx < 0 && pvLineRows.length > 0) {
            for (let i = 0; i < pvLineRows.length; i++) {
                const lr = pvLineRows[i];
                if (t >= lr.start && t <= lr.end + 0.1) {
                    activeLineIdx = i;
                    break;
                }
            }
        }

        if (activeLineIdx !== pvActiveLineIdx) {
            if (pvActiveLineIdx >= 0 && pvLineRows[pvActiveLineIdx]) {
                pvLineRows[pvActiveLineIdx].el.classList.remove('active-line');
            }
            pvActiveLineIdx = activeLineIdx;
            if (activeLineIdx >= 0 && pvLineRows[activeLineIdx]) {
                const rowEl = pvLineRows[activeLineIdx].el;
                rowEl.classList.add('active-line');
                if (allowScroll && cfg.autoScroll && pvWordSpans.length === 0) {
                    const r = rowEl.getBoundingClientRect();
                    const b = box.getBoundingClientRect();
                    if (r.top < b.top + 10 || r.bottom > b.bottom - 10) {
                        box.scrollTo({
                            top: Math.max(0, box.scrollTop + (r.top - b.top) - box.clientHeight / 3),
                            behavior: 'smooth',
                        });
                    }
                }
            }
        }
    }

    function pvHighlightTick() {
        const p = el('tr-audio-player');
        if (!p) return;
        syncPreviewHighlight(p.currentTime || 0, true);
        if (!p.paused && !p.ended) {
            pvRafId = requestAnimationFrame(pvHighlightTick);
        }
    }

    function renderPreview() {
        const box = el('tr-preview-box');
        const hint = el('tr-lb-hint');
        const stLines = el('tr-st-lines');
        if (!box) return;

        box.classList.toggle('show-word-ts', cfg.showWordTs);
        box.classList.toggle('show-line-ts', cfg.showLineTs);

        const cur = getCurrentResult();
        if (!cur) {
            pvWordSpans = [];
            pvLineRows = [];
            pvResetHighlight();
            const provName = cfg.provider === 'whisperx' ? 'WhisperX Local' : 'Cohere Transcribe 2';
            box.innerHTML = `<div class="tr-empty">No <b>${provName}</b> result yet.<br>Select audio and run transcription/alignment, or import Raw JSON.<br>Adjust <b>Line Pause</b>, <b>Max Words / Line</b>, <b>Break at "."</b>, and <b>Break at ","</b> to preview lines before loading into the editor.</div>`;
            if (hint) hint.textContent = '';
            if (stLines) stLines.textContent = '—';
            return;
        }

        const keepSegments = cfg.provider === 'whisperx' ? Boolean(cfg.whisperx.keepSegments) : false;
        const previewLines = buildPreviewLines(cur, lbOpts, keepSegments);
        const wCount = cur.words ? cur.words.length : 0;
        if (hint) hint.textContent = `${previewLines.length} lines · ${wCount} words`;
        if (stLines) stLines.textContent = String(previewLines.length);

        renderLinesPreviewInto(box, previewLines, {
            filter: el('tr-word-filter') ? el('tr-word-filter').value : '',
            seekPlayer: el('tr-audio-player'),
            trackHighlight: true,
        });

        const p = el('tr-audio-player');
        if (p && p.getAttribute('src') && (p.currentTime > 0 || !p.paused)) {
            syncPreviewHighlight(p.currentTime || 0, false);
        }
    }

    function updateApplyButton() {
        const btn = el('tr-btn-apply');
        const bothBtn = el('tr-btn-apply-both');
        const note = el('tr-replace-note');
        if (!btn || !note) return;

        const cur = getCurrentResult();
        const hasExisting = (typeof lines !== 'undefined' && lines.length > 0) || Boolean(typeof lyricsFullname !== 'undefined' && lyricsFullname);
        btn.disabled = !cur;

        if (bothBtn) {
            const hasCustomAudio = Boolean(customAudioFile);
            bothBtn.classList.toggle('tr-hidden', !hasCustomAudio);
            bothBtn.disabled = !(hasCustomAudio && cur);
            if (hasCustomAudio) {
                const isMic = customAudioSource === 'mic';
                const label = isMic ? 'Load Mic + Result' : 'Load Audio + Result';
                const icon = isMic ? 'fa-microphone' : 'fa-layer-group';
                bothBtn.innerHTML = `<i class="fas ${icon}"></i> ${label}`;
                bothBtn.title = `Load "${customAudioFile.name}" and the transcription result into the editor (replaces currently loaded audio & lyrics)`;
            }
        }

        if (hasExisting) {
            const count = typeof lines !== 'undefined' ? lines.length : 0;
            note.className = 'tr-replace-note warn';
            note.innerHTML = `<i class="fas fa-triangle-exclamation"></i> Loading will replace current lyrics (${count} line${count === 1 ? '' : 's'}). Undo (Ctrl+Z) stays available.`;
            btn.innerHTML = '<i class="fas fa-file-import"></i> Replace &amp; Load into Editor';
        } else {
            note.className = 'tr-replace-note';
            note.innerHTML = '<i class="fas fa-info-circle"></i> Preview lines first, then load into the timeline.';
            btn.innerHTML = '<i class="fas fa-file-import"></i> Load into Editor';
        }
    }

    function updateAlignStats() {
        const ta = el('tr-align-text');
        const out = el('tr-align-stats');
        if (!ta || !out) return;
        const v = ta.value;
        const l = v.split(/\r?\n/).filter((x) => x.trim().length > 0).length;
        const w = v.trim() ? v.trim().split(/\s+/).length : 0;
        out.textContent = `${l} lines · ${w} words`;
    }

    // ── Sync UI <-> Config ──
    function syncTranscribeFormFromState() {
        const isCohere = cfg.provider === 'cohere';
        el('tr-prov-cohere').classList.toggle('active', isCohere);
        el('tr-prov-whisperx').classList.toggle('active', !isCohere);
        el('tr-prov-cohere').setAttribute('aria-selected', String(isCohere));
        el('tr-prov-whisperx').setAttribute('aria-selected', String(!isCohere));
        el('tr-conn-cohere').classList.toggle('tr-hidden', !isCohere);
        el('tr-conn-whisperx').classList.toggle('tr-hidden', isCohere);
        el('tr-params-cohere').classList.toggle('tr-hidden', !isCohere);
        el('tr-params-whisperx').classList.toggle('tr-hidden', isCohere);
        el('tr-wx-keep-seg-wrap').classList.toggle('tr-hidden', isCohere);

        // Cohere fields
        el('tr-cohere-url').value = cfg.cohere.url;
        el('tr-cohere-key').value = cfg.cohere.apiKey;
        el('tr-cohere-model').value = cfg.cohere.model;
        el('tr-cohere-lang').value = cfg.cohere.language;
        el('tr-cohere-res').value = cfg.cohere.resolution;
        el('tr-cohere-mode').value = cfg.cohere.transcriptMode;
        el('tr-cohere-punc').checked = cfg.cohere.punctuation;
        el('tr-cohere-words').checked = cfg.cohere.wordTimestamps;
        el('tr-cohere-maxtok').value = cfg.cohere.maxTokens;
        el('tr-cohere-beams').value = cfg.cohere.numBeams;
        el('tr-cohere-temp').value = cfg.cohere.temperature;
        el('tr-cohere-rep').value = cfg.cohere.repPenalty;
        const isAlign = cfg.cohere.mode === 'align';
        el('tr-tab-transcribe').classList.toggle('active', !isAlign);
        el('tr-tab-align').classList.toggle('active', isAlign);
        el('tr-tab-transcribe').setAttribute('aria-selected', String(!isAlign));
        el('tr-tab-align').setAttribute('aria-selected', String(isAlign));
        el('tr-cohere-trans-panel').classList.toggle('tr-hidden', isAlign);
        el('tr-cohere-align-panel').classList.toggle('tr-hidden', !isAlign);

        // WhisperX fields
        el('tr-wx-url').value = cfg.whisperx.url;
        el('tr-wx-apimode').value = cfg.whisperx.apiMode;
        el('tr-wx-task').value = cfg.whisperx.task;
        el('tr-wx-model').value = cfg.whisperx.model;
        el('tr-wx-device').value = cfg.whisperx.device;
        el('tr-wx-compute').value = cfg.whisperx.computeType;
        el('tr-wx-lang').value = cfg.whisperx.language;
        el('tr-wx-batch').value = cfg.whisperx.batchSize;
        el('tr-wx-batch-val').textContent = String(cfg.whisperx.batchSize);
        el('tr-wx-align').checked = cfg.whisperx.align;
        el('tr-wx-align').disabled = cfg.whisperx.task === 'translate';
        el('tr-wx-fallback').checked = cfg.whisperx.autoFallback;
        el('tr-wx-diarize').checked = cfg.whisperx.diarize;
        el('tr-wx-token-box').classList.toggle('tr-hidden', !cfg.whisperx.diarize);
        el('tr-wx-minspk').value = cfg.whisperx.minSpeakers;
        el('tr-wx-maxspk').value = cfg.whisperx.maxSpeakers;
        el('tr-wx-keep-seg').checked = cfg.whisperx.keepSegments;

        // Shared Line-Break controls in Transcribe modal
        syncLineBreakControls();

        // Preview display toggles
        if (el('tr-chk-autoscroll')) el('tr-chk-autoscroll').checked = cfg.autoScroll;
        el('tr-chk-word-ts').checked = cfg.showWordTs;
        el('tr-chk-line-ts').checked = cfg.showLineTs;

        updateRunButtonLabel();
        updateAlignStats();
        updateApplyButton();
    }

    function resetTranscribeSettings() {
        if (isRunning) return;
        if (!confirm('Reset Local API Transcribe settings to defaults? (Provider, connection URLs, API key, model, parameters, line formatting, and preview toggles will be reset. Loaded audio, lyrics, and results will be kept.)')) {
            return;
        }
        cfg = JSON.parse(JSON.stringify(DEFAULT_CFG));
        lbOpts = { ...DEFAULT_LB, showPreview: lbOpts.showPreview };
        saveCfg();
        saveLbOpts();
        if (el('tr-word-filter')) el('tr-word-filter').value = '';
        syncTranscribeFormFromState();
        syncResultViewForProvider();
        checkHealth(false);
        notify('Local API Transcribe settings reset to defaults.', 'info', 2500);
    }

    function syncLineBreakControls() {
        const gapStr = lbOpts.pauseGap.toFixed(1);
        if (el('tr-lb-pause')) el('tr-lb-pause').value = gapStr;
        if (el('tr-lb-pause-val')) el('tr-lb-pause-val').textContent = `${gapStr}s`;
        if (el('tr-lb-maxw')) el('tr-lb-maxw').value = String(lbOpts.maxWords);
        if (el('tr-lb-dot')) el('tr-lb-dot').checked = lbOpts.breakDot;
        if (el('tr-lb-comma')) el('tr-lb-comma').checked = lbOpts.breakComma;

        if (el('lb-pause')) el('lb-pause').value = gapStr;
        if (el('lb-pause-val')) el('lb-pause-val').textContent = `${gapStr}s`;
        if (el('lb-maxw')) el('lb-maxw').value = String(lbOpts.maxWords);
        if (el('lb-dot')) el('lb-dot').checked = lbOpts.breakDot;
        if (el('lb-comma')) el('lb-comma').checked = lbOpts.breakComma;
        if (el('lb-show-preview')) el('lb-show-preview').checked = lbOpts.showPreview;

        if (el('tool-break-max-words-val')) el('tool-break-max-words-val').textContent = String(lbOpts.maxWords);
        if (el('tool-break-max-words')) {
            el('tool-break-max-words').title = `Split lines longer than a custom Max Words / Line value without changing existing line breaks (current: ${lbOpts.maxWords}; selected lines, or all if none are selected)`;
        }
    }

    function openTranscribeModal(opts = {}) {
        if (el('tools-menu')) el('tools-menu').classList.remove('open');
        const modal = el('transcribe-modal');
        if (!modal) return;
        returnToQuickConfirm = Boolean(opts.fromQuickConfirm);
        const myOpenSeq = ++openSeq;
        modal.style.display = 'flex';
        syncTranscribeFormFromState();
        resolveEditorAudioFile().then(() => {
            if (myOpenSeq !== openSeq || modal.style.display !== 'flex') return;
            refreshAudioUI();
            if (opts.autoRun && getSelectedAudioFile()) {
                runRequest({ autoLoad: Boolean(opts.autoLoad) });
            } else if (opts.autoRun && !getSelectedAudioFile()) {
                setStatus('No audio file loaded yet. Drop or select an audio file to transcribe.', 'warn');
                notify('Load an audio file first or drop one into the popup.', 'warning', 3500);
            }
        });
        syncResultViewForProvider();
        refreshMicDevices(false);
        checkHealth(false);
    }

    function closeTranscribeModal(opts = {}) {
        if (micRecorder && micRecorder.state === 'recording') {
            if (!confirm('Microphone recording is active. Stop recording and close?')) return;
            micSeq++;
            try { micRecorder.stop(); } catch (_) {}
            micRecorder = null;
            micChunks = [];
            releaseMicStream();
        }
        openSeq++;
        cancelAnimationFrame(pvRafId);
        const modal = el('transcribe-modal');
        if (modal) modal.style.display = 'none';
        const player = el('tr-audio-player');
        if (player) player.pause();

        if (opts.dismissQuickConfirm) {
            returnToQuickConfirm = false;
            if (el('quick-transcribe-confirm-modal')) {
                el('quick-transcribe-confirm-modal').style.display = 'none';
            }
            return;
        }

        if (returnToQuickConfirm) {
            returnToQuickConfirm = false;
            renderQuickTranscribeConfirm();
            if (el('quick-transcribe-confirm-modal')) {
                el('quick-transcribe-confirm-modal').style.display = 'flex';
            }
        }
    }

    // ── Quick Transcribe Button (Confirm Dialog) ──
    function renderQuickTranscribeConfirm() {
        const provName = cfg.provider === 'whisperx'
            ? `WhisperX Local (${cfg.whisperx.model})`
            : `Cohere Transcribe 2 (${String(cfg.cohere.model).split('/').pop()})`;
        const urlStr = cfg.provider === 'whisperx' ? cfg.whisperx.url : cfg.cohere.url;
        const audioF = getSelectedAudioFile();
        const hasLyrics = (typeof lines !== 'undefined' && lines.length > 0) || Boolean(typeof lyricsFullname !== 'undefined' && lyricsFullname);

        if (el('qt-provider')) el('qt-provider').textContent = provName;
        if (el('qt-url')) el('qt-url').textContent = urlStr;
        if (el('qt-audio')) {
            el('qt-audio').textContent = audioF ? audioF.name : 'No audio loaded';
            el('qt-audio').style.color = audioF ? '' : '#f87171';
        }

        const warnEl = el('qt-warn');
        if (!warnEl) return;
        if (!audioF) {
            warnEl.innerHTML = '<i class="fas fa-triangle-exclamation"></i><span>No audio file is currently loaded. Clicking <b>Continue</b> will open the transcribe popup so you can pick an audio file.</span>';
            warnEl.classList.remove('tr-hidden');
        } else if (hasLyrics) {
            const cnt = typeof lines !== 'undefined' ? lines.length : 0;
            const curName = (typeof lyricsFullname !== 'undefined' && lyricsFullname) ? `"${lyricsFullname}"` : `${cnt} line(s)`;
            warnEl.innerHTML = `<i class="fas fa-triangle-exclamation"></i><span>Continuing will transcribe <b>${esc(audioF.name)}</b> and <b>replace</b> the currently loaded lyrics (${esc(curName)}). Undo (Ctrl+Z) will still be available.</span>`;
            warnEl.classList.remove('tr-hidden');
        } else {
            warnEl.classList.add('tr-hidden');
        }
    }

    async function openQuickTranscribeConfirm() {
        if (el('tools-menu')) el('tools-menu').classList.remove('open');
        if (isRunning) {
            // Do not open full config popup; toggle compact progress & abort widget
            const w = el('qt-progress-widget');
            if (w) w.classList.toggle('tr-hidden');
            return;
        }
        await resolveEditorAudioFile();

        const modal = el('quick-transcribe-confirm-modal');
        if (!modal) return;

        renderQuickTranscribeConfirm();
        modal.style.display = 'flex';
    }

    // ── Standalone Line Break Formatter & Quick Break Tools ──
    function getTargetLinesInfo(scopeMode) {
        const checks = document.querySelectorAll('.line-checkbox:checked');
        const selIds = new Set(Array.from(checks).map((c) => Number(c.dataset.id)));
        const hasSel = selIds.size > 0;
        const useSelected = scopeMode === 'selected' && hasSel;
        return { selIds, hasSel, useSelected };
    }

    function splitTextProportionally(text, startMs, endMs) {
        const tokens = String(text || '').trim().split(/\s+/).filter(Boolean);
        if (!tokens.length) return [];
        const span = Math.max(20 * tokens.length, endMs - startMs);
        const step = span / tokens.length;
        return tokens.map((tok, i) => ({
            text: tok,
            startMs: Math.round(startMs + step * i),
            endMs: Math.round(startMs + step * (i + 1)),
        }));
    }

    function buildRegroupedLines(sourceLines, opts) {
        const pauseGapMs = (Number.isFinite(opts.pauseGap) ? opts.pauseGap : 0.6) * 1000;
        const maxWords = Math.max(1, parseInt(opts.maxWords, 10) || 10);
        const brkDot = Boolean(opts.breakDot);
        const brkComma = Boolean(opts.breakComma);

        // Flatten words from source lines, preserving metadata
        const tokens = [];
        for (const l of sourceLines) {
            const lineStart = Number.isFinite(Number(l.startMs)) ? Number(l.startMs) : 0;
            const lineEnd = Math.max(lineStart + 20, Number.isFinite(Number(l.endMs)) ? Number(l.endMs) : lineStart + 20);
            if (Array.isArray(l.words) && l.words.length > 0) {
                for (const w of l.words) {
                    const txt = String(w.text || '').trim();
                    if (!txt || isBlankGhostToken(txt)) continue;
                    const ws = Number.isFinite(Number(w.startMs)) ? Number(w.startMs) : lineStart;
                    const we = Math.max(ws, Number.isFinite(Number(w.endMs)) ? Number(w.endMs) : ws);
                    tokens.push({
                        text: txt,
                        startMs: ws,
                        endMs: we,
                        confidence: w.confidence,
                        score: w.score,
                        isBackground: w.isBackground || l.isBackground,
                        role: w.role || l.role,
                        agent: w.agent || l.agent,
                        songPart: l.songPart,
                    });
                }
            } else if (String(l.text || '').trim()) {
                const split = splitTextProportionally(l.text, lineStart, lineEnd);
                for (const s of split) {
                    tokens.push({
                        text: s.text,
                        startMs: s.startMs,
                        endMs: s.endMs,
                        isBackground: l.isBackground,
                        role: l.role,
                        agent: l.agent,
                        songPart: l.songPart,
                    });
                }
            }
        }

        if (!tokens.length) return [];

        const groups = [];
        let cur = [];
        for (const tok of tokens) {
            const prev = cur[cur.length - 1];
            if (prev) {
                const gapMs = tok.startMs - prev.endMs;
                const punctBreak =
                    (brkDot && endsWithPunct(prev.text, DOT_RE)) ||
                    (brkComma && endsWithPunct(prev.text, COMMA_RE));
                if (gapMs > pauseGapMs || cur.length >= maxWords || punctBreak) {
                    groups.push(cur);
                    cur = [];
                }
            }
            cur.push(tok);
        }
        if (cur.length) groups.push(cur);

        let nextWId = 1;
        return groups.map((grp, gi) => {
            let startMs = grp[0].startMs;
            let endMs = grp[0].endMs;
            for (let i = 1; i < grp.length; i++) {
                if (grp[i].startMs < startMs) startMs = grp[i].startMs;
                if (grp[i].endMs > endMs) endMs = grp[i].endMs;
            }
            endMs = Math.max(startMs + 20, endMs);
            const allBg = grp.every((w) => w.isBackground || w.role === 'x-bg');
            const obj = {
                id: gi + 1,
                startMs,
                endMs,
                text: grp.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim(),
                words: grp.map((w) => {
                    const wo = {
                        id: nextWId++,
                        text: w.text,
                        startMs: w.startMs,
                        endMs: Math.max(w.startMs + 20, w.endMs),
                    };
                    if (w.confidence !== undefined) wo.confidence = w.confidence;
                    if (w.score !== undefined) wo.score = w.score;
                    if (w.isBackground) wo.isBackground = true;
                    if (w.role) wo.role = w.role;
                    if (w.agent) wo.agent = w.agent;
                    return wo;
                }),
            };
            if (allBg) { obj.isBackground = true; obj.role = 'x-bg'; }
            if (grp[0].agent) obj.agent = grp[0].agent;
            if (grp[0].songPart) obj.songPart = grp[0].songPart;
            return obj;
        });
    }

    function computeLineBreakModalResult() {
        const scope = el('lb-scope') ? el('lb-scope').value : 'all';
        const { selIds, useSelected } = getTargetLinesInfo(scope);
        const allLines = typeof lines !== 'undefined' ? lines : [];

        if (!allLines.length) return { newAllLines: [], beforeCount: 0, afterCount: 0, changed: false };

        if (!useSelected) {
            const regrouped = buildRegroupedLines(allLines, lbOpts);
            regrouped.forEach((l, i) => { l.id = i + 1; });
            return {
                newAllLines: regrouped,
                beforeCount: allLines.length,
                afterCount: regrouped.length,
                changed: regrouped.length !== allLines.length || regrouped.some((l, i) => !allLines[i] || l.text !== allLines[i].text),
            };
        }

        // Deep-clone unselected lines so previewing NEVER mutates live editor line/word IDs
        const out = [];
        let buf = [];
        const flushBuf = () => {
            if (!buf.length) return;
            out.push(...buildRegroupedLines(buf, lbOpts));
            buf = [];
        };
        for (const l of allLines) {
            if (selIds.has(l.id)) {
                buf.push(l);
            } else {
                flushBuf();
                out.push(JSON.parse(JSON.stringify(l)));
            }
        }
        flushBuf();

        let wId = 1;
        out.forEach((l, i) => {
            l.id = i + 1;
            if (Array.isArray(l.words)) l.words.forEach((w) => { w.id = wId++; });
        });
        return {
            newAllLines: out,
            beforeCount: allLines.length,
            afterCount: out.length,
            changed: out.length !== allLines.length || out.some((l, i) => !allLines[i] || l.text !== allLines[i].text),
        };
    }

    function renderLineBreakModalPreview() {
        const summary = el('lb-summary');
        const previewWrap = el('lb-preview-wrap');
        const previewBox = el('lb-preview-box');
        const applyBtn = el('lb-apply');
        if (!summary || !previewWrap || !previewBox) return;

        const allLines = typeof lines !== 'undefined' ? lines : [];
        if (!allLines.length) {
            summary.innerHTML = '<span>No lyrics loaded in the editor.</span>';
            previewWrap.classList.add('tr-hidden');
            if (applyBtn) applyBtn.disabled = true;
            return;
        }

        const res = computeLineBreakModalResult();
        if (applyBtn) applyBtn.disabled = false;
        summary.innerHTML = `<span>Result: <b>${res.beforeCount}</b> lines → <b>${res.afterCount}</b> lines</span><span class="tr-mono" style="font-size:11px; color:var(--text-muted);">${lbOpts.pauseGap.toFixed(1)}s pause · max ${lbOpts.maxWords} words${lbOpts.breakDot ? ' · break "."' : ''}${lbOpts.breakComma ? ' · break ","' : ''}</span>`;

        previewWrap.classList.toggle('tr-hidden', !lbOpts.showPreview);
        if (lbOpts.showPreview) {
            const pvLines = res.newAllLines.map((l) => ({
                start: (l.startMs || 0) / 1000,
                end: (l.endMs || 0) / 1000,
                text: l.text || '',
                words: Array.isArray(l.words) ? l.words.map((w) => ({
                    word: w.text,
                    start: (w.startMs || 0) / 1000,
                    end: (w.endMs || 0) / 1000,
                })) : [],
                speaker: '',
            }));
            previewBox.classList.add('show-line-ts');
            renderLinesPreviewInto(previewBox, pvLines, {});
        }
    }

    function openLineBreakModal() {
        if (el('tools-menu')) el('tools-menu').classList.remove('open');
        const modal = el('linebreak-modal');
        if (!modal) return;
        syncLineBreakControls();

        const { hasSel } = getTargetLinesInfo('selected');
        const scopeSel = el('lb-scope');
        if (scopeSel) {
            const selOpt = scopeSel.querySelector('option[value="selected"]');
            if (selOpt) selOpt.disabled = !hasSel;
            scopeSel.value = hasSel ? 'selected' : 'all';
        }
        renderLineBreakModalPreview();
        modal.style.display = 'flex';
    }

    function applyLineBreakModal() {
        const allLines = typeof lines !== 'undefined' ? lines : [];
        if (!allLines.length) {
            notify('No lyrics loaded in the editor.', 'warning');
            return;
        }
        const res = computeLineBreakModalResult();
        lines = res.newAllLines;
        if (typeof normalizeLines === 'function') normalizeLines(lines);
        if (typeof pushHistory === 'function') pushHistory();
        if (typeof renderTimeline === 'function') renderTimeline();
        if (typeof updateDisplay === 'function') updateDisplay();
        el('linebreak-modal').style.display = 'none';
        notify(`Formatted lines: ${res.beforeCount} → ${res.afterCount} lines.`, 'success', 3000);
    }

    // ── Pure Quick Break Tools (Break at ".", Break at ",", and Max Words / Line) ──
    function isBlankGhostToken(w) {
        const t = String(w && w.text || '').trim();
        return !t || t === '\\' || t === '[Empty]';
    }

    function computeQuickBreakLines(allLines, mode, maxWords) {
        const isMaxWords = mode === 'maxWords';
        const re = mode === 'dot' ? DOT_RE : COMMA_RE;
        const { selIds, hasSel } = getTargetLinesInfo('selected');
        const out = [];
        let splitEvents = 0;
        let linesAffected = 0;

        for (const l of allLines) {
            const shouldProcess = !hasSel || selIds.has(l.id);
            if (!shouldProcess) {
                out.push(l);
                continue;
            }

            const hasWords = Array.isArray(l.words) && l.words.length > 0;
            const tokens = hasWords
                ? l.words.map((w) => ({ ...w }))
                : splitTextProportionally(l.text, Number(l.startMs) || 0, Math.max((Number(l.startMs) || 0) + 20, Number(l.endMs) || 20));

            if (tokens.length <= 1) {
                out.push(l);
                continue;
            }

            const groups = [];
            let cur = [];
            if (isMaxWords) {
                let curWordCount = 0;
                for (let i = 0; i < tokens.length; i++) {
                    const tok = tokens[i];
                    const blank = isBlankGhostToken(tok);
                    if (!blank && curWordCount >= maxWords) {
                        groups.push(cur);
                        cur = [];
                        curWordCount = 0;
                    }
                    cur.push(tok);
                    if (!blank) curWordCount++;
                }
            } else {
                for (let i = 0; i < tokens.length; i++) {
                    cur.push(tokens[i]);
                    const isLast = i === tokens.length - 1;
                    if (!isLast && endsWithPunct(tokens[i].text, re)) {
                        groups.push(cur);
                        cur = [];
                    }
                }
            }
            if (cur.length) groups.push(cur);

            if (groups.length <= 1) {
                out.push(l);
                continue;
            }

            linesAffected += 1;
            splitEvents += groups.length - 1;
            groups.forEach((grp) => {
                const startMs = Math.min(...grp.map((w) => Number(w.startMs) || 0));
                const endMs = Math.max(startMs + 20, ...grp.map((w) => Number(w.endMs) || Number(w.startMs) || 0));
                const textTokens = grp.filter((w) => !isBlankGhostToken(w));
                const newLine = {
                    id: 0,
                    startMs,
                    endMs,
                    text: textTokens.map((w) => w.text).join(' ').replace(/\s+/g, ' ').trim(),
                    words: grp.map((w) => ({ ...w })),
                };
                if (l.agent) newLine.agent = l.agent;
                if (l.songPart) newLine.songPart = l.songPart;
                if (l.isBackground) newLine.isBackground = true;
                if (l.role) newLine.role = l.role;
                out.push(newLine);
            });
        }

        return { out, splitEvents, linesAffected, hasSel, selCount: selIds.size };
    }

    function quickBreakEditorLines(mode, overrideMaxWords) {
        if (el('tools-menu')) el('tools-menu').classList.remove('open');
        const allLines = typeof lines !== 'undefined' ? lines : [];
        if (!allLines.length) {
            notify('No lyrics loaded in the editor.', 'warning');
            return;
        }

        const isMaxWords = mode === 'maxWords';
        const maxWords = isMaxWords
            ? Math.round(clampNum(parseInt(overrideMaxWords ?? lbOpts.maxWords, 10), 2, 40, DEFAULT_LB.maxWords))
            : 0;
        const label = mode === 'dot' ? '.' : ',';
        const beforeCount = allLines.length;
        const { out, splitEvents } = computeQuickBreakLines(allLines, mode, maxWords);

        if (splitEvents === 0) {
            notify(
                isMaxWords
                    ? `No lines exceed ${maxWords} words to split.`
                    : `No "${label}" line breaks found to split.`,
                'info',
                2800
            );
            return;
        }

        let wId = 1;
        out.forEach((l, i) => {
            l.id = i + 1;
            if (Array.isArray(l.words)) l.words.forEach((w) => { w.id = wId++; });
        });

        lines = out;
        if (typeof normalizeLines === 'function') normalizeLines(lines);
        if (typeof pushHistory === 'function') pushHistory();
        if (typeof renderTimeline === 'function') renderTimeline();
        if (typeof updateDisplay === 'function') updateDisplay();

        notify(
            isMaxWords
                ? `Max Words (${maxWords}): ${beforeCount} → ${lines.length} lines (+${splitEvents} split${splitEvents === 1 ? '' : 's'}).`
                : `Break at "${label}": ${beforeCount} → ${lines.length} lines (+${splitEvents} split${splitEvents === 1 ? '' : 's'}).`,
            'success',
            3200
        );
    }

    function parseQuickMaxWordsInput() {
        const input = el('qmw-input');
        if (!input) return null;
        const raw = String(input.value || '').trim();
        if (!/^\d+$/.test(raw)) return null;
        const n = parseInt(raw, 10);
        if (!Number.isFinite(n) || n < 2 || n > 40) return null;
        return n;
    }

    function updateQuickMaxWordsPreview() {
        const preview = el('qmw-preview');
        const applyBtn = el('qmw-apply');
        if (!preview) return;

        const n = parseQuickMaxWordsInput();
        document.querySelectorAll('.qmw-preset-btn').forEach((btn) => {
            btn.classList.toggle('active', n !== null && Number(btn.dataset.words) === n);
        });

        preview.classList.remove('has-splits', 'is-error');
        if (n === null) {
            preview.textContent = 'Enter a whole number between 2 and 40.';
            preview.classList.add('is-error');
            if (applyBtn) applyBtn.disabled = true;
            return;
        }

        const allLines = typeof lines !== 'undefined' ? lines : [];
        if (!allLines.length) {
            preview.textContent = 'No lyrics loaded in the editor.';
            if (applyBtn) applyBtn.disabled = true;
            return;
        }

        const res = computeQuickBreakLines(allLines, 'maxWords', n);
        const scope = res.hasSel ? `in ${res.selCount} selected line${res.selCount === 1 ? '' : 's'}` : 'across all lines';
        if (res.splitEvents > 0) {
            preview.innerHTML = `<span>Will split <b>${res.linesAffected}</b> line${res.linesAffected === 1 ? '' : 's'} (${allLines.length} → <b>${res.out.length}</b> lines, +${res.splitEvents} split${res.splitEvents === 1 ? '' : 's'}) ${scope}.</span>`;
            preview.classList.add('has-splits');
            if (applyBtn) applyBtn.disabled = false;
        } else {
            preview.textContent = `No lines exceed ${n} words ${scope}.`;
            if (applyBtn) applyBtn.disabled = true;
        }
    }

    function openQuickMaxWordsModal() {
        if (el('tools-menu')) el('tools-menu').classList.remove('open');
        const allLines = typeof lines !== 'undefined' ? lines : [];
        if (!allLines.length) {
            notify('No lyrics loaded in the editor.', 'warning');
            return;
        }
        const modal = el('quick-max-words-modal');
        const input = el('qmw-input');
        if (!modal || !input) return;
        input.value = String(lbOpts.maxWords);
        modal.style.display = 'flex';
        updateQuickMaxWordsPreview();
        input.focus();
        input.select();
    }

    function applyQuickMaxWordsModal() {
        const n = parseQuickMaxWordsInput();
        const input = el('qmw-input');
        if (n === null) {
            notify('Enter a whole number between 2 and 40.', 'warning');
            if (input) {
                input.focus();
                input.select();
            }
            return;
        }
        lbOpts.maxWords = n;
        saveLbOpts();
        syncLineBreakControls();
        if (el('quick-max-words-modal')) el('quick-max-words-modal').style.display = 'none';
        quickBreakEditorLines('maxWords', n);
    }

    // ── Raw JSON Import (Cohere Transcribe 2 & WhisperX Local) ──
    function unwrapRawJson(raw) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
        if (raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result) &&
            (Array.isArray(raw.result.segments) || Array.isArray(raw.result.words) || (typeof raw.result.text === 'string' && raw.result.text.trim()))) {
            return raw.result;
        }
        return raw;
    }

    function detectAndNormalizeRawJson(rawObj, fileName = '') {
        const payload = unwrapRawJson(rawObj);
        if (!payload) throw new Error('JSON root must be an object.');

        const hasSegments = Array.isArray(payload.segments) && payload.segments.length > 0;
        const hasWords = Array.isArray(payload.words) && payload.words.length > 0;
        const hasText = typeof payload.text === 'string' && payload.text.trim().length > 0;

        if (!hasSegments && !hasWords && !hasText) {
            throw new Error('Could not find "segments", "words", or "text" in this JSON.');
        }

        const isWhisperX = hasSegments ||
            Boolean(payload.source_file) ||
            String(payload.model || '').toLowerCase().match(/^(tiny|base|small|medium|large|turbo)/);

        const fakeFile = fileName ? { name: fileName } : null;
        if (isWhisperX) {
            return normalizeWhisperXResult(payload, fakeFile);
        }
        return normalizeCohereResult(payload, fakeFile, payload.mode === 'align' ? 'align' : 'transcribe');
    }

    function openImportRawJsonModal() {
        if (el('tools-menu')) el('tools-menu').classList.remove('open');
        const m = el('import-raw-json-modal');
        if (!m) return;
        const st = el('irj-status');
        if (st) st.classList.add('tr-hidden');
        m.style.display = 'flex';
        setTimeout(() => { if (el('irj-textarea')) el('irj-textarea').focus(); }, 30);
    }

    function importRawJsonText(rawText, mode, fileName = '') {
        const st = el('irj-status');
        const stText = el('irj-status-text');
        const showErr = (msg) => {
            if (st && stText) {
                st.className = 'tr-status-line err';
                stText.textContent = msg;
            }
            notify(msg, 'error', 4000);
        };

        const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
        if (!trimmed) {
            showErr('Paste Raw JSON text or load a .json / .txt file first.');
            return false;
        }

        let parsed;
        try {
            parsed = JSON.parse(trimmed);
        } catch (err) {
            showErr(`Invalid JSON: ${err.message}`);
            return false;
        }

        let normalized;
        try {
            normalized = detectAndNormalizeRawJson(parsed, fileName);
        } catch (err) {
            showErr(err.message);
            return false;
        }

        if (isRunning && mode !== 'direct') {
            notify('Wait for the running transcription job to finish (or abort it) before loading into Preview.', 'warning', 4000);
            return false;
        }

        el('import-raw-json-modal').style.display = 'none';

        if (mode === 'direct') {
            const hadLyrics = (typeof lines !== 'undefined' && lines.length > 0) || Boolean(typeof lyricsFullname !== 'undefined' && lyricsFullname);
            if (hadLyrics && !confirm(`Replace currently loaded lyrics (${typeof lines !== 'undefined' ? lines.length : 0} line(s)) with this imported JSON?`)) {
                return false;
            }
            return applyResultToEditor(normalized, { replaced: hadLyrics });
        }

        // Load into Transcribe modal Preview & Raw JSON tabs (scoped to that provider tab)
        normalized.elapsed = '—';
        normalized.raw = parsed;
        const targetProvider = normalized.provider === 'whisperx' ? 'whisperx' : 'cohere';
        lastResults[targetProvider] = normalized;
        cfg.provider = targetProvider;
        saveCfg();

        el('transcribe-modal').style.display = 'flex';
        syncTranscribeFormFromState();
        resolveEditorAudioFile().then(() => refreshAudioUI());
        syncResultViewForProvider();
        el('tr-out-tab-preview').click();

        const label = targetProvider === 'whisperx' ? 'WhisperX' : 'Cohere';
        setStatus(`Imported ${label} Raw JSON · ${normalized.words.length} words.`, 'ok');
        notify(`Imported ${label} Raw JSON into Preview. Adjust line rules if needed, then click Load into Editor.`, 'success', 3800);
        return true;
    }

    // ── Check if punctuation exists in current preview/editor (warning hint) ──
    function warnIfNoPunct(source, re, label) {
        if (!source || !source.length) return;
        const hasMatch = source.some((t) => endsWithPunct(t, re));
        if (!hasMatch) {
            notify(`No "${label}" punctuation found in the current text.`, 'warning', 3200);
        }
    }

    // ── Wire Events ──
    function bindEvents() {
        // Keep Quick Break menu label/title synced with persisted Max Words / Line
        syncLineBreakControls();

        // Toolbar & Menu entry points
        if (el('tool-transcribe-api')) el('tool-transcribe-api').onclick = () => openTranscribeModal();
        if (el('tool-import-raw-json')) el('tool-import-raw-json').onclick = () => openImportRawJsonModal();
        if (el('tool-line-break-settings')) el('tool-line-break-settings').onclick = () => openLineBreakModal();
        if (el('tool-break-at-dot')) el('tool-break-at-dot').onclick = () => quickBreakEditorLines('dot');
        if (el('tool-break-at-comma')) el('tool-break-at-comma').onclick = () => quickBreakEditorLines('comma');
        if (el('tool-break-max-words')) el('tool-break-max-words').onclick = () => openQuickMaxWordsModal();
        if (el('btn-quick-transcribe')) el('btn-quick-transcribe').onclick = () => openQuickTranscribeConfirm();

        // Quick Transcribe Confirm modal
        if (el('qt-cancel')) el('qt-cancel').onclick = () => {
            returnToQuickConfirm = false;
            el('quick-transcribe-confirm-modal').style.display = 'none';
        };
        if (el('qt-configure')) el('qt-configure').onclick = () => {
            // Keep Quick Transcribe popup open underneath so closing settings returns to it
            openTranscribeModal({ fromQuickConfirm: true });
        };
        if (el('qt-continue')) el('qt-continue').onclick = async () => {
            el('quick-transcribe-confirm-modal').style.display = 'none';
            await resolveEditorAudioFile();
            if (!getSelectedAudioFile()) {
                // Only open the full popup when there is no audio loaded yet
                openTranscribeModal();
                setStatus('No audio file loaded yet. Drop or select an audio file to transcribe.', 'warn');
                notify('Load an audio file first or drop one into the popup.', 'warning', 3500);
                return;
            }
            syncTranscribeFormFromState();
            runRequest({ autoLoad: true, compactWidget: true });
        };

        // Compact Quick Transcribe progress & abort widget buttons
        if (el('qt-prog-abort')) el('qt-prog-abort').onclick = abortActive;
        if (el('qt-prog-close')) el('qt-prog-close').onclick = () => {
            if (el('qt-progress-widget')) el('qt-progress-widget').classList.add('tr-hidden');
        };
        if (el('qt-prog-expand')) el('qt-prog-expand').onclick = () => {
            if (el('qt-progress-widget')) el('qt-progress-widget').classList.add('tr-hidden');
            openTranscribeModal();
        };

        // Transcribe modal close & reset buttons
        if (el('tr-close-top')) el('tr-close-top').onclick = closeTranscribeModal;
        if (el('tr-btn-cancel-modal')) el('tr-btn-cancel-modal').onclick = closeTranscribeModal;
        if (el('tr-btn-reset')) el('tr-btn-reset').onclick = resetTranscribeSettings;

        // Provider switch
        el('tr-prov-cohere').onclick = () => {
            cfg.provider = 'cohere';
            saveCfg();
            syncTranscribeFormFromState();
            syncResultViewForProvider();
            checkHealth(false);
        };
        el('tr-prov-whisperx').onclick = () => {
            cfg.provider = 'whisperx';
            saveCfg();
            syncTranscribeFormFromState();
            syncResultViewForProvider();
            checkHealth(false);
        };

        // Health pill
        el('tr-health-pill').onclick = () => checkHealth(false);

        // Cohere connection & params (don't auto-send existing X-API-Key to a newly edited URL)
        el('tr-cohere-url').onchange = () => {
            const newUrl = el('tr-cohere-url').value.trim();
            const changed = newUrl !== cfg.cohere.url;
            cfg.cohere.url = newUrl;
            saveCfg();
            if (changed && cfg.cohere.apiKey) {
                setStatus('URL changed — click the health pill to verify connection.', 'idle');
            } else {
                checkHealth(false);
            }
        };
        el('tr-cohere-key').onchange = () => { cfg.cohere.apiKey = el('tr-cohere-key').value.trim(); checkHealth(false); };
        el('tr-cohere-model').onchange = () => { cfg.cohere.model = el('tr-cohere-model').value; saveCfg(); };
        el('tr-cohere-switch').onclick = switchCohereModel;
        el('tr-tab-transcribe').onclick = () => { cfg.cohere.mode = 'transcribe'; saveCfg(); syncTranscribeFormFromState(); };
        el('tr-tab-align').onclick = () => { cfg.cohere.mode = 'align'; saveCfg(); syncTranscribeFormFromState(); };
        el('tr-cohere-lang').onchange = () => { cfg.cohere.language = el('tr-cohere-lang').value; saveCfg(); };
        el('tr-cohere-res').onchange = () => { cfg.cohere.resolution = el('tr-cohere-res').value; saveCfg(); };
        el('tr-cohere-mode').onchange = () => { cfg.cohere.transcriptMode = el('tr-cohere-mode').value; saveCfg(); };
        el('tr-cohere-punc').onchange = () => { cfg.cohere.punctuation = el('tr-cohere-punc').checked; saveCfg(); };
        el('tr-cohere-words').onchange = () => { cfg.cohere.wordTimestamps = el('tr-cohere-words').checked; saveCfg(); };
        el('tr-cohere-maxtok').onchange = () => { cfg.cohere.maxTokens = clampNum(parseInt(el('tr-cohere-maxtok').value, 10), 32, 4096, 512); saveCfg(); };
        el('tr-cohere-beams').onchange = () => { cfg.cohere.numBeams = clampNum(parseInt(el('tr-cohere-beams').value, 10), 1, 8, 1); saveCfg(); };
        el('tr-cohere-temp').onchange = () => { cfg.cohere.temperature = clampNum(parseFloat(el('tr-cohere-temp').value), 0, 1.5, 0); saveCfg(); };
        el('tr-cohere-rep').onchange = () => { cfg.cohere.repPenalty = clampNum(parseFloat(el('tr-cohere-rep').value), 0.8, 2.0, 1.0); saveCfg(); };
        el('tr-align-text').oninput = updateAlignStats;
        el('tr-btn-fill-lyrics').onclick = () => {
            const allLines = typeof lines !== 'undefined' ? lines : [];
            if (!allLines.length) {
                notify('No lyrics currently loaded in the editor.', 'info', 2500);
                return;
            }
            el('tr-align-text').value = allLines.map((l) => String(l.text || '').trim()).filter(Boolean).join('\n');
            updateAlignStats();
            notify(`Copied ${allLines.length} lines from editor.`, 'success', 2000);
        };

        // WhisperX connection & params
        el('tr-wx-url').onchange = () => { cfg.whisperx.url = el('tr-wx-url').value.trim(); saveCfg(); checkHealth(false); };
        el('tr-wx-apimode').onchange = () => { cfg.whisperx.apiMode = el('tr-wx-apimode').value; saveCfg(); };
        el('tr-wx-task').onchange = () => {
            cfg.whisperx.task = el('tr-wx-task').value;
            el('tr-wx-align').disabled = cfg.whisperx.task === 'translate';
            saveCfg();
            updateRunButtonLabel();
        };
        el('tr-wx-model').onchange = () => { cfg.whisperx.model = el('tr-wx-model').value; saveCfg(); };
        el('tr-wx-device').onchange = () => { cfg.whisperx.device = el('tr-wx-device').value; saveCfg(); };
        el('tr-wx-compute').onchange = () => { cfg.whisperx.computeType = el('tr-wx-compute').value; saveCfg(); };
        el('tr-wx-lang').onchange = () => { cfg.whisperx.language = el('tr-wx-lang').value; saveCfg(); };
        el('tr-wx-batch').oninput = () => {
            cfg.whisperx.batchSize = clampNum(parseInt(el('tr-wx-batch').value, 10), 1, 16, 4);
            el('tr-wx-batch-val').textContent = String(cfg.whisperx.batchSize);
            saveCfg();
        };
        el('tr-wx-align').onchange = () => { cfg.whisperx.align = el('tr-wx-align').checked; saveCfg(); };
        el('tr-wx-fallback').onchange = () => { cfg.whisperx.autoFallback = el('tr-wx-fallback').checked; saveCfg(); };
        el('tr-wx-diarize').onchange = () => {
            cfg.whisperx.diarize = el('tr-wx-diarize').checked;
            el('tr-wx-token-box').classList.toggle('tr-hidden', !cfg.whisperx.diarize);
            saveCfg();
        };
        el('tr-wx-minspk').onchange = () => { cfg.whisperx.minSpeakers = clampNum(parseInt(el('tr-wx-minspk').value, 10), 0, 30, 0); saveCfg(); };
        el('tr-wx-maxspk').onchange = () => { cfg.whisperx.maxSpeakers = clampNum(parseInt(el('tr-wx-maxspk').value, 10), 0, 30, 0); saveCfg(); };
        el('tr-wx-keep-seg').onchange = () => {
            cfg.whisperx.keepSegments = el('tr-wx-keep-seg').checked;
            saveCfg();
            renderPreview();
        };

        // Audio dropzone inside Transcribe modal
        const dz = el('tr-dropzone');
        const fi = el('tr-audio-input');
        dz.onclick = () => fi.click();
        dz.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } };
        dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('drag'); };
        dz.ondragleave = () => dz.classList.remove('drag');
        dz.ondrop = (e) => {
            e.preventDefault();
            dz.classList.remove('drag');
            if (e.dataTransfer.files && e.dataTransfer.files[0]) {
                customAudioFile = e.dataTransfer.files[0];
                customAudioSource = 'file';
                setMicStatus('');
                refreshAudioUI();
            }
        };
        fi.onchange = () => {
            if (fi.files && fi.files[0]) {
                customAudioFile = fi.files[0];
                customAudioSource = 'file';
                setMicStatus('');
                refreshAudioUI();
            }
        };
        el('tr-btn-clear-audio').onclick = () => {
            customAudioFile = null;
            customAudioSource = null;
            fi.value = '';
            setMicStatus('');
            refreshAudioUI();
        };
        if (el('tr-btn-load-audio-editor')) {
            el('tr-btn-load-audio-editor').onclick = loadCustomAudioToEditor;
        }
        if (el('tr-mic-btn')) el('tr-mic-btn').onclick = toggleMicRecording;
        if (el('tr-mic-refresh')) el('tr-mic-refresh').onclick = () => refreshMicDevices(true);
        if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
            navigator.mediaDevices.addEventListener('devicechange', () => {
                if (!micStream) refreshMicDevices(false);
            });
        }

        // Run & Abort & Apply
        el('tr-btn-run').onclick = () => runRequest({ autoLoad: false });
        if (el('tr-btn-run-top')) el('tr-btn-run-top').onclick = () => runRequest({ autoLoad: false });
        el('tr-btn-abort').onclick = abortActive;
        if (el('tr-btn-abort-top')) el('tr-btn-abort-top').onclick = abortActive;
        if (el('tr-btn-apply-both')) {
            el('tr-btn-apply-both').onclick = () => {
                const cur = getCurrentResult();
                if (!cur || !customAudioFile) return;
                if (typeof handleAudioFile !== 'function') {
                    notify('Editor audio loader is unavailable.', 'error');
                    return;
                }

                const curAudioName = (typeof audioFullname !== 'undefined' && audioFullname) ? audioFullname : '';
                const hasAudio = Boolean(curAudioName) || Boolean(typeof audio !== 'undefined' && audio && audio.src);
                const hasLyrics = (typeof lines !== 'undefined' && lines.length > 0) || Boolean(typeof lyricsFullname !== 'undefined' && lyricsFullname);
                if (hasAudio || hasLyrics) {
                    const parts = [];
                    if (hasAudio) parts.push(`audio${curAudioName ? ` ("${curAudioName}")` : ''}`);
                    if (hasLyrics) parts.push(`lyrics (${typeof lines !== 'undefined' ? lines.length : 0} line(s))`);
                    const msg = `Replace currently loaded ${parts.join(' and ')} with "${customAudioFile.name}" and this transcription result?`;
                    if (!confirm(msg)) return;
                }

                const fileToLoad = customAudioFile;
                handleAudioFile(fileToLoad, false);
                activeEditorAudioFile = fileToLoad;
                customAudioFile = null;
                customAudioSource = null;
                if (el('tr-audio-input')) el('tr-audio-input').value = '';
                refreshAudioUI();

                if (applyResultToEditor(cur, { replaced: hasLyrics })) {
                    closeTranscribeModal({ dismissQuickConfirm: true });
                }
            };
        }
        el('tr-btn-apply').onclick = () => {
            const cur = getCurrentResult();
            if (!cur) return;
            const hadLyrics = (typeof lines !== 'undefined' && lines.length > 0) || Boolean(typeof lyricsFullname !== 'undefined' && lyricsFullname);
            if (applyResultToEditor(cur, { replaced: hadLyrics })) {
                closeTranscribeModal({ dismissQuickConfirm: true });
            }
        };

        // Output tabs (Preview / Raw JSON)
        el('tr-out-tab-preview').onclick = () => {
            el('tr-out-tab-preview').classList.add('active');
            el('tr-out-tab-json').classList.remove('active');
            el('tr-out-tab-preview').setAttribute('aria-selected', 'true');
            el('tr-out-tab-json').setAttribute('aria-selected', 'false');
            el('tr-out-view-preview').classList.remove('tr-hidden');
            el('tr-out-view-json').classList.add('tr-hidden');
        };
        el('tr-out-tab-json').onclick = () => {
            el('tr-out-tab-json').classList.add('active');
            el('tr-out-tab-preview').classList.remove('active');
            el('tr-out-tab-json').setAttribute('aria-selected', 'true');
            el('tr-out-tab-preview').setAttribute('aria-selected', 'false');
            el('tr-out-view-json').classList.remove('tr-hidden');
            el('tr-out-view-preview').classList.add('tr-hidden');
        };
        el('tr-btn-copy-json').onclick = () => copySafe(el('tr-json-out').textContent, 'JSON copied.');
        if (el('tr-btn-import-json')) el('tr-btn-import-json').onclick = () => openImportRawJsonModal();
        if (el('tr-btn-import-json-2')) el('tr-btn-import-json-2').onclick = () => openImportRawJsonModal();

        // Import Raw JSON Modal events
        let irjLoadedFilename = '';
        let irjLoadedSnapshot = '';
        const loadIrjFile = (f) => {
            if (!f) return;
            if (f.size > MAX_RAW_JSON_BYTES) {
                notify('JSON file is too large (max 20 MB).', 'error');
                return;
            }
            const reader = new FileReader();
            reader.onload = () => {
                const txt = String(reader.result || '');
                irjLoadedFilename = f.name;
                irjLoadedSnapshot = txt;
                el('irj-textarea').value = txt;
                const st = el('irj-status');
                const stText = el('irj-status-text');
                if (st && stText) {
                    st.className = 'tr-status-line ok';
                    stText.textContent = `Loaded file: ${f.name} (${formatBytes(f.size)})`;
                }
            };
            reader.onerror = () => notify('Failed to read JSON file.', 'error');
            reader.readAsText(f);
        };
        const closeIrj = () => {
            irjLoadedFilename = '';
            irjLoadedSnapshot = '';
            if (el('irj-file-input')) el('irj-file-input').value = '';
            if (el('import-raw-json-modal')) el('import-raw-json-modal').style.display = 'none';
        };
        if (el('irj-close-top')) el('irj-close-top').onclick = closeIrj;
        if (el('irj-cancel')) el('irj-cancel').onclick = closeIrj;
        if (el('irj-browse-btn')) el('irj-browse-btn').onclick = () => el('irj-file-input').click();
        if (el('irj-file-input')) {
            el('irj-file-input').onchange = (e) => {
                const f = e.target.files && e.target.files[0];
                e.target.value = '';
                loadIrjFile(f);
            };
        }
        if (el('irj-load-preview')) {
            el('irj-load-preview').onclick = () => {
                const val = el('irj-textarea').value;
                const fn = val === irjLoadedSnapshot ? irjLoadedFilename : '';
                if (importRawJsonText(val, 'preview', fn)) { irjLoadedFilename = ''; irjLoadedSnapshot = ''; }
            };
        }
        if (el('irj-load-direct')) {
            el('irj-load-direct').onclick = () => {
                const val = el('irj-textarea').value;
                const fn = val === irjLoadedSnapshot ? irjLoadedFilename : '';
                if (importRawJsonText(val, 'direct', fn)) { irjLoadedFilename = ''; irjLoadedSnapshot = ''; }
            };
        }
        if (el('irj-textarea')) {
            el('irj-textarea').oninput = () => {
                if (el('irj-textarea').value !== irjLoadedSnapshot) irjLoadedFilename = '';
            };
            el('irj-textarea').ondragover = (e) => { e.preventDefault(); };
            el('irj-textarea').ondrop = (e) => {
                const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
                if (!f) return;
                e.preventDefault();
                loadIrjFile(f);
            };
        }
        el('tr-word-filter').oninput = renderPreview;
        if (el('tr-chk-autoscroll')) {
            el('tr-chk-autoscroll').onchange = () => { cfg.autoScroll = el('tr-chk-autoscroll').checked; saveCfg(); };
        }
        el('tr-chk-word-ts').onchange = () => { cfg.showWordTs = el('tr-chk-word-ts').checked; saveCfg(); renderPreview(); };
        el('tr-chk-line-ts').onchange = () => { cfg.showLineTs = el('tr-chk-line-ts').checked; saveCfg(); renderPreview(); };

        // Preview audio playback highlight sync
        const pvPlayer = el('tr-audio-player');
        if (pvPlayer) {
            pvPlayer.addEventListener('play', () => {
                cancelAnimationFrame(pvRafId);
                pvRafId = requestAnimationFrame(pvHighlightTick);
            });
            pvPlayer.addEventListener('pause', () => {
                cancelAnimationFrame(pvRafId);
            });
            pvPlayer.addEventListener('ended', () => {
                cancelAnimationFrame(pvRafId);
                syncPreviewHighlight(pvPlayer.currentTime || 0, false);
            });
            pvPlayer.addEventListener('seeked', () => {
                syncPreviewHighlight(pvPlayer.currentTime || 0, true);
            });
            pvPlayer.addEventListener('timeupdate', () => {
                if (document.hidden || pvPlayer.paused) {
                    syncPreviewHighlight(pvPlayer.currentTime || 0, !pvPlayer.paused);
                }
            });
        }

        // Custom spinner up/down buttons for Max Words / Line (both modals)
        const stepMaxWords = (delta, fromStandalone) => {
            const next = Math.round(clampNum(lbOpts.maxWords + delta, 2, 40, 10));
            if (next === lbOpts.maxWords) return;
            lbOpts.maxWords = next;
            saveLbOpts();
            syncLineBreakControls();
            if (fromStandalone) renderLineBreakModalPreview();
            else renderPreview();
        };
        if (el('tr-lb-maxw-inc')) el('tr-lb-maxw-inc').onclick = (e) => { e.preventDefault(); stepMaxWords(1, false); };
        if (el('tr-lb-maxw-dec')) el('tr-lb-maxw-dec').onclick = (e) => { e.preventDefault(); stepMaxWords(-1, false); };
        if (el('lb-maxw-inc')) el('lb-maxw-inc').onclick = (e) => { e.preventDefault(); stepMaxWords(1, true); };
        if (el('lb-maxw-dec')) el('lb-maxw-dec').onclick = (e) => { e.preventDefault(); stepMaxWords(-1, true); };

        // Shared Line-Break controls inside Transcribe Modal
        const onTrLbChange = () => {
            lbOpts.pauseGap = clampNum(parseFloat(el('tr-lb-pause').value), 0.2, 2.0, 0.6);
            lbOpts.maxWords = Math.round(clampNum(parseInt(el('tr-lb-maxw').value, 10), 2, 40, 10));
            lbOpts.breakDot = el('tr-lb-dot').checked;
            lbOpts.breakComma = el('tr-lb-comma').checked;
            saveLbOpts();
            syncLineBreakControls();
            renderPreview();
        };
        el('tr-lb-pause').oninput = onTrLbChange;
        el('tr-lb-maxw').oninput = onTrLbChange;
        el('tr-lb-dot').onchange = () => {
            const cur = getCurrentResult();
            if (el('tr-lb-dot').checked && cur && cur.words) {
                warnIfNoPunct(cur.words.map((w) => w.word), DOT_RE, '.');
            }
            onTrLbChange();
        };
        el('tr-lb-comma').onchange = () => {
            const cur = getCurrentResult();
            if (el('tr-lb-comma').checked && cur && cur.words) {
                warnIfNoPunct(cur.words.map((w) => w.word), COMMA_RE, ',');
            }
            onTrLbChange();
        };

        // Standalone Line Break Modal controls
        const onStandaloneLbChange = () => {
            lbOpts.pauseGap = clampNum(parseFloat(el('lb-pause').value), 0.2, 2.0, 0.6);
            lbOpts.maxWords = Math.round(clampNum(parseInt(el('lb-maxw').value, 10), 2, 40, 10));
            lbOpts.breakDot = el('lb-dot').checked;
            lbOpts.breakComma = el('lb-comma').checked;
            lbOpts.showPreview = el('lb-show-preview').checked;
            saveLbOpts();
            syncLineBreakControls();
            renderLineBreakModalPreview();
        };
        el('lb-pause').oninput = onStandaloneLbChange;
        el('lb-maxw').oninput = onStandaloneLbChange;
        el('lb-dot').onchange = () => {
            if (el('lb-dot').checked && typeof lines !== 'undefined' && lines.length) {
                const toks = [];
                lines.forEach((l) => {
                    if (l.words && l.words.length) l.words.forEach((w) => toks.push(w.text));
                    else if (l.text) l.text.split(/\s+/).forEach((t) => toks.push(t));
                });
                warnIfNoPunct(toks, DOT_RE, '.');
            }
            onStandaloneLbChange();
        };
        el('lb-comma').onchange = () => {
            if (el('lb-comma').checked && typeof lines !== 'undefined' && lines.length) {
                const toks = [];
                lines.forEach((l) => {
                    if (l.words && l.words.length) l.words.forEach((w) => toks.push(w.text));
                    else if (l.text) l.text.split(/\s+/).forEach((t) => toks.push(t));
                });
                warnIfNoPunct(toks, COMMA_RE, ',');
            }
            onStandaloneLbChange();
        };
        el('lb-show-preview').onchange = onStandaloneLbChange;
        el('lb-scope').onchange = renderLineBreakModalPreview;
        el('lb-close-top').onclick = () => { el('linebreak-modal').style.display = 'none'; };
        el('lb-cancel').onclick = () => { el('linebreak-modal').style.display = 'none'; };
        el('lb-apply').onclick = applyLineBreakModal;

        // Quick Break: Max Words / Line modal controls
        const stepQmw = (delta) => {
            const input = el('qmw-input');
            if (!input) return;
            const cur = parseQuickMaxWordsInput();
            const base = cur !== null ? cur : lbOpts.maxWords;
            const next = Math.round(clampNum(base + delta, 2, 40, lbOpts.maxWords));
            input.value = String(next);
            updateQuickMaxWordsPreview();
        };
        if (el('qmw-inc')) el('qmw-inc').onclick = (e) => { e.preventDefault(); stepQmw(1); };
        if (el('qmw-dec')) el('qmw-dec').onclick = (e) => { e.preventDefault(); stepQmw(-1); };
        if (el('qmw-input')) {
            el('qmw-input').addEventListener('input', updateQuickMaxWordsPreview);
            el('qmw-input').addEventListener('keydown', (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (el('qmw-apply') && !el('qmw-apply').disabled) applyQuickMaxWordsModal();
                }
            });
        }
        document.querySelectorAll('.qmw-preset-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                const input = el('qmw-input');
                if (!input) return;
                input.value = btn.dataset.words;
                updateQuickMaxWordsPreview();
                input.focus();
            });
        });
        if (el('qmw-close-top')) el('qmw-close-top').onclick = () => { el('quick-max-words-modal').style.display = 'none'; };
        if (el('qmw-cancel')) el('qmw-cancel').onclick = () => { el('quick-max-words-modal').style.display = 'none'; };
        if (el('qmw-apply')) el('qmw-apply').onclick = applyQuickMaxWordsModal;

        // Capture-phase key guard so global single-key editor shortcuts don't fire inside our modals
        window.addEventListener('keydown', (e) => {
            const trOpen = el('transcribe-modal') && el('transcribe-modal').style.display === 'flex';
            const lbOpen = el('linebreak-modal') && el('linebreak-modal').style.display === 'flex';
            const qmwOpen = el('quick-max-words-modal') && el('quick-max-words-modal').style.display === 'flex';
            const qtOpen = el('quick-transcribe-confirm-modal') && el('quick-transcribe-confirm-modal').style.display === 'flex';
            const irjOpen = el('import-raw-json-modal') && el('import-raw-json-modal').style.display === 'flex';
            if (!trOpen && !lbOpen && !qmwOpen && !qtOpen && !irjOpen) return;

            if (e.key === 'Escape') {
                // Close only the topmost popup so parent popups stay open
                if (irjOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (isRunning && mode !== 'direct') {
            notify('Wait for the running transcription job to finish (or abort it) before loading into Preview.', 'warning', 4000);
            return false;
        }

        el('import-raw-json-modal').style.display = 'none';
                    return;
                }
                if (qmwOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    el('quick-max-words-modal').style.display = 'none';
                    return;
                }
                if (trOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    closeTranscribeModal();
                    return;
                }
                if (lbOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    el('linebreak-modal').style.display = 'none';
                    return;
                }
                if (qtOpen) {
                    e.preventDefault();
                    e.stopPropagation();
                    returnToQuickConfirm = false;
                    el('quick-transcribe-confirm-modal').style.display = 'none';
                    return;
                }
                return;
            }
            if (trOpen && !irjOpen && !qmwOpen && (e.ctrlKey || e.metaKey) && e.key === 'Enter' && !isRunning) {
                e.preventDefault();
                e.stopPropagation();
                runRequest({ autoLoad: false });
                return;
            }
            if (e.target && (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
                e.stopPropagation();
                return;
            }
            // Prevent editor shortcuts (including Ctrl+Z/S/E/etc.) from firing behind open modals
            if ((e.ctrlKey || e.metaKey) && ['z', 'y', 's', 'e', 'o', '[', ']', '{', '}'].includes((e.key || '').toLowerCase())) {
                e.stopPropagation();
                return;
            }
            if (!e.ctrlKey && !e.metaKey && !e.altKey) {
                // Prevent Space/F/D/R/etc. from affecting timeline playback behind the modal
                e.stopPropagation();
            }
        }, true);

        // Click outside modal box to close (only for quick-confirm, quick-max-words, linebreak & import-raw-json; transcribe avoids accidental close during run)
        ['quick-transcribe-confirm-modal', 'quick-max-words-modal', 'linebreak-modal', 'import-raw-json-modal'].forEach((id) => {
            const m = el(id);
            if (!m) return;
            m.addEventListener('click', (e) => {
                if (e.target === m) m.style.display = 'none';
            });
        });

        window.addEventListener('beforeunload', () => {
            cancelAnimationFrame(pvRafId);
            stopMicRecordingIfActive();
            releaseMicStream();
            if (previewAudioUrl) URL.revokeObjectURL(previewAudioUrl);
            clearTimeout(pollTimer);
            clearInterval(timerInterval);
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', bindEvents);
    } else {
        bindEvents();
    }

    window.LyricsTranscribe = {
        open: openTranscribeModal,
        openImportRawJson: openImportRawJsonModal,
        openQuickConfirm: openQuickTranscribeConfirm,
        openLineBreakFormatter: openLineBreakModal,
        openQuickMaxWords: openQuickMaxWordsModal,
        quickBreakAtDot: () => quickBreakEditorLines('dot'),
        quickBreakAtComma: () => quickBreakEditorLines('comma'),
        quickBreakMaxWords: (maxWords) => quickBreakEditorLines('maxWords', maxWords),
    };
})();
