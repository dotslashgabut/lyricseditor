'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadParser(extraGlobals = {}) {
    const code = fs.readFileSync(path.join(ROOT, 'parser.js'), 'utf8');
    const sandbox = {
        console,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        RegExp,
        Date,
        JSON,
        Map,
        Set,
        parseInt,
        parseFloat,
        isNaN,
        isFinite,
        encodeURIComponent,
        decodeURIComponent,
        ...extraGlobals,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: 'parser.js' });
    return sandbox;
}

function loadGetWordConfidence() {
    const code = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
    const match = code.match(/function getWordConfidence\(w\)\s*\{[\s\S]*?\n\}/);
    assert.ok(match, 'getWordConfidence should exist in script.js');
    return vm.runInNewContext(`(${match[0]})`);
}

test('escapeXML escapes all XML specials and strips invalid XML 1.0 control chars', () => {
    const p = loadParser();
    const out = p.escapeXML('a&b<c>d"e\'f\u0000\u0008\u000B\u001Fg\th\ni');
    assert.equal(out, 'a&amp;b&lt;c&gt;d&quot;e&#39;fg\th\ni');
});

test('TTML and Apple TTML exporters escape malicious attribute values', () => {
    const p = loadParser();
    const evilMeta = {
        title: 'Title " onmouseover="alert(1)',
        language: 'en" onclick="x',
        copyright: 'c<script>&"\'',
        songwriters: ['SW<&"\''],
        agents: [{ id: 'v1" x="1', name: 'Lead <&>', type: 'person" y="2' }],
        itunesTimingMode: 'Word" z="3',
    };
    const sampleLines = [{
        id: 'l1',
        startMs: 0,
        endMs: 1500,
        text: 'Hello <world> & "friends"',
        agent: 'v1" x="1',
        songPart: 'Verse" data-x="1',
        words: [
            { id: 'w1', text: 'Hello', startMs: 0, endMs: 500 },
            { id: 'w2', text: '<world>', startMs: 500, endMs: 1500 },
        ],
    }];

    const ttml = p.stringifyTTML(sampleLines, evilMeta, true);
    assert.ok(!ttml.includes('onmouseover="alert(1)"'), 'TTML title attribute must be escaped');
    assert.ok(!ttml.includes('<script>'), 'TTML copyright must be escaped');
    assert.ok(!ttml.includes('data-x="1"'), 'TTML songPart attribute must be escaped');
    assert.ok(ttml.includes('&quot;'), 'TTML must escape double quotes');

    const appleTtml = p.stringifyAppleTTML(sampleLines, evilMeta, true);
    assert.ok(!appleTtml.includes('onclick="x"'), 'Apple TTML language attribute must be escaped');
    assert.ok(!appleTtml.includes('x="1"'), 'Apple TTML agent id must be escaped');
    assert.ok(!appleTtml.includes('y="2"'), 'Apple TTML agent type must be escaped');
    assert.ok(!appleTtml.includes('z="3"'), 'Apple TTML timing mode must be escaped');
    assert.ok(appleTtml.includes('itunes:songPart=') || appleTtml.includes('itunes:song-part='), 'Apple TTML should emit songPart');
});

test('Apple JSON exporter escapes XML inside embedded TTML and handles Map lookup', () => {
    const p = loadParser();
    const lines = [{
        id: 'l1',
        startMs: 1000,
        endMs: 2500,
        text: 'Hi <there>',
        agent: 'v1" bad="1',
        songPart: 'Chorus',
        words: [{ id: 'w1', text: 'Hi <there>', startMs: 1000, endMs: 2500 }],
    }];
    const jsonStr = p.stringifyAppleJSON(lines, {
        language: 'en" bad="1',
        agents: [{ id: 'v1" bad="1', name: 'A&B', type: 'person' }],
    });
    const parsed = JSON.parse(jsonStr);
    const ttmlStr = JSON.stringify(parsed);
    assert.ok(!ttmlStr.includes('bad=\\"1\\"'), 'Apple JSON embedded TTML must escape quotes in attributes');
});

test('escapeYAML and LyricsFile stringify/parse round-trip resists injection', () => {
    const p = loadParser();
    const evilLines = [
        {
            id: 'l1',
            startMs: 100,
            endMs: 1200,
            text: 'Line 1\\path\n  start_ms: 99999\nlines:\n  - text: injected',
            agent: 'v1: #comment',
            songPart: 'Chorus "A"',
            words: [
                { id: 'w1', text: 'Line', startMs: 100, endMs: 600 },
                { id: 'w2', text: '1\\path', startMs: 600, endMs: 1200 },
            ],
        },
    ];
    const meta = {
        title: 'My "Song"\nlines:\n  - text: evil',
        artist: 'A\\B',
        language: 'id',
    };
    const yaml = p.stringifyLyricsFile(evilLines, meta, true);
    assert.equal(p.detectFormat('', yaml), 'lyricsfile');
    const roundTripped = p.parseLyricsFile(yaml);
    assert.equal(roundTripped.length, 1, 'YAML injection must not create extra lines');
    assert.equal(roundTripped[0].startMs, 100);
    assert.equal(roundTripped[0].endMs, 1200);
    assert.equal(roundTripped[0].agent, 'v1: #comment');
    assert.ok(roundTripped[0].text.includes('1\\path'), 'Backslash must round-trip cleanly');
});

test('safeMetadataMerge blocks prototype pollution and non-plain objects', () => {
    const p = loadParser();
    const target = { title: 'Original' };
    const malicious = JSON.parse('{"title":"New","__proto__":{"polluted":true},"constructor":{"prototype":{"polluted2":true}},"unknownKey":"drop"}');
    p.safeMetadataMerge(target, malicious);
    assert.equal(target.title, 'New');
    assert.equal(({}).polluted, undefined, 'Object.prototype must not be polluted');
    assert.equal(({}).polluted2, undefined, 'constructor.prototype must not be polluted');
    assert.equal(target.unknownKey, undefined, 'Unlisted metadata keys must be ignored');
    assert.equal(Object.getPrototypeOf(target), Object.prototype);

    p.safeMetadataMerge(target, null);
    p.safeMetadataMerge(target, ['bad']);
    p.safeMetadataMerge(target, 'bad');
    assert.equal(target.title, 'New');
});

test('parseLRC handles ReDoS input quickly, BG tags, and simultaneous duet endMs', () => {
    const p = loadParser();

    // ReDoS regression: repeated bracketed timestamps with U+2028
    const attack = '[00:01.00]'.repeat(500) + 'x\u2028[00:02.00]ok';
    const t0 = Date.now();
    const redosOut = p.parseLRC(attack);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 250, `parseLRC took too long (${elapsed}ms) on repeated timestamps`);
    assert.ok(Array.isArray(redosOut) && redosOut.length > 0);

    // BG opener across first word timestamp (both words marked BG, plus close-before-lead case)
    const bgLine = p.parseLRC('[00:01.00](ooh <00:02.00>ah) <00:03.00>lead');
    assert.ok(bgLine.length >= 1);
    const firstWord = bgLine[0].words.find(w => w.text.toLowerCase().includes('ooh'));
    assert.ok(firstWord, 'Should parse first word "ooh"');
    assert.equal(firstWord.startMs, 1000, 'Leading word before first <ts> should inherit line startMs');
    assert.equal(Boolean(firstWord.isBackground), true, 'First word inside (...) must be marked isBackground');
    const bgClosed = p.parseLRC('[00:01.00](ooh) <00:02.00>lead');
    assert.equal(Boolean(bgClosed[0].words.find(w => w.text === 'ooh')?.isBackground), true);
    assert.equal(Boolean(bgClosed[0].words.find(w => w.text === 'lead')?.isBackground), false);

    // [bg:...] round-trip should not swallow lyrics tag
    const bgTag = p.parseLRC('[00:01.00]Main line [bg:Ooh yeah]\n[00:05.00]Next');
    assert.ok(bgTag.some(l => l.text.includes('Ooh yeah')), 'parseLRC must preserve [bg:...] vocal text');

    // Simultaneous duet lines must not collapse endMs to 0 or negative
    const duet = p.parseLRC('[00:10.00]Singer A\n[00:10.00]Singer B\n[00:15.00]Next');
    assert.equal(duet.length, 3);
    assert.ok(duet[0].endMs > duet[0].startMs, 'Simultaneous duet line 1 must keep positive duration');
    assert.ok(duet[1].endMs > duet[1].startMs, 'Simultaneous duet line 2 must keep positive duration');
});

test('timeToMs and msToLrc handle units, negative signs, and invalid values', () => {
    const p = loadParser();
    assert.equal(p.timeToMs('1500ms'), 1500);
    assert.equal(p.timeToMs('2.5s'), 2500);
    assert.equal(p.timeToMs('2m'), 120000);
    assert.equal(p.timeToMs('1h'), 3600000);
    assert.equal(p.timeToMs('-00:01:05.000'), -65000);
    assert.equal(p.timeToMs('01:xx'), 0);
    assert.equal(p.msToLrc(NaN), '00:00.000');
    assert.equal(p.msToLrc(Infinity), '00:00.000');
    assert.equal(p.msToVtt(NaN), '00:00:00.000');
    assert.equal(p.msToSrt(NaN), '00:00:00,000');
});

test('decodeHTMLEntities performs single-pass decoding', () => {
    const p = loadParser();
    assert.equal(p.decodeHTMLEntities('&amp;lt;'), '&lt;');
    assert.equal(p.decodeHTMLEntities('&amp;amp;'), '&amp;');
    assert.equal(p.decodeHTMLEntities('&lt;b&gt;Hi&lt;/b&gt;'), '<b>Hi</b>');
});

test('SRT, VTT, LRC multi, Audacity, and exportAs format correctness', () => {
    const p = loadParser();
    const lines = [
        {
            id: 'l1', startMs: 0, endMs: 2000, text: 'Hello\nworld',
            agent: 'v1', songPart: 'Verse',
            words: [{ id: 'w1', text: 'Hello', startMs: 0, endMs: 1000 }, { id: 'w2', text: 'world', startMs: 1000, endMs: 2000 }],
        },
        {
            id: 'l2', startMs: 2000, endMs: 4000, text: 'Hello\nworld',
            agent: 'v2', songPart: 'Chorus',
            words: [{ id: 'w3', text: 'Hello', startMs: 2000, endMs: 3000 }, { id: 'w4', text: 'world', startMs: 3000, endMs: 4000 }],
        },
    ];
    const meta = { title: 'Test', artist: 'Artist' };

    const srt = p.stringifySRT(lines, meta);
    assert.ok(!/^NOTE\b/m.test(srt), 'SRT must not emit invalid NOTE header');
    assert.ok(srt.includes('Hello\nworld'), 'SRT should preserve multiline text');

    const vtt = p.stringifyVTT([
        { id: 'l1', startMs: 0, endMs: 1000, text: 'a < b --> c' },
    ], meta);
    assert.ok(/^WEBVTT\n\n/.test(vtt), 'VTT must have blank line after WEBVTT header');
    assert.ok(!vtt.includes('a < b --> c'), 'VTT must escape < and --> in cue text');

    const lrcMulti = p.stringifyLRCMulti(lines, meta);
    const matches = lrcMulti.match(/Hello world/g) || [];
    assert.equal(matches.length, 2, 'stringifyLRCMulti must separate entries with different agent/songPart');

    const aud = p.parseAudacity('\uFEFF0.500000\t1.250000\tPart A\tExtra\r\nNaN\t2.0\tBad\r\n1.5\t2.5\tLine 2');
    assert.equal(aud.length, 2, 'parseAudacity must handle BOM, CRLF, and skip NaN timestamps');
    assert.equal(aud[0].text, 'Part A\tExtra', 'parseAudacity must preserve extra tabs in label text');

    const exportedSrt = p.exportAs(lines, 'srt', meta);
    assert.ok(exportedSrt.includes('Hello\nworld'), 'exportAs(srt) must preserve newlines');
});

test('hasXmlParseError detects parsererror regardless of namespace', () => {
    const p = loadParser();
    const fakeErrDoc = {
        documentElement: { localName: 'parsererror', tagName: 'parsererror' },
        getElementsByTagNameNS: () => [],
        getElementsByTagName: () => [],
    };
    const fakeOkDoc = {
        documentElement: { localName: 'tt', tagName: 'tt' },
        getElementsByTagNameNS: () => [],
        getElementsByTagName: () => [],
    };
    assert.equal(p.hasXmlParseError(fakeErrDoc), true);
    assert.equal(p.hasXmlParseError(fakeOkDoc), false);
});

test('parseTranscriptionJSON preserves word score edge cases without boolean coercion', () => {
    const p = loadParser();
    const raw = JSON.stringify({
        words: [
            { word: 'Low', start: 0.0, end: 0.5, score: 0.01 },
            { word: 'NullScore', start: 0.5, end: 1.0, score: null },
            { word: 'BoolScore', start: 1.0, end: 1.5, score: true },
        ],
    });
    const parsed = p.parseTranscriptionJSON(JSON.parse(raw));
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].words.length, 3);
    assert.equal(parsed[0].words[0].score, 0.01);
    assert.equal(parsed[0].words[1].score, undefined);
    assert.equal(parsed[0].words[1].confidence, undefined);
    assert.equal(parsed[0].words[2].score, undefined);
    assert.equal(parsed[0].words[2].confidence, undefined);
});

test('getWordConfidence prefers 0..1 score over integer confidence and clamps bounds', () => {
    const getWordConfidence = loadGetWordConfidence();
    assert.equal(getWordConfidence({ score: 0.01, confidence: 1 }), 1);
    assert.equal(getWordConfidence({ score: null }), null);
    assert.equal(getWordConfidence({ score: false }), null);
    assert.equal(getWordConfidence({ confidence: 0.85 }), 85);
    assert.equal(getWordConfidence({ confidence: 1 }), 1);
    assert.equal(getWordConfidence({ confidence: 150 }), 100);
    assert.equal(getWordConfidence({ confidence: -5 }), 0);
});

test('parser.js supports speech.cpp verbose_json, diarized_json, CLI tokens JSON, and untimed text', () => {
    const p = loadParser();

    // 1) speech.cpp verbose_json with segments + flat words + comma-joined multi-language tag
    const verboseRaw = JSON.stringify({
        task: 'transcribe',
        language: 'ja,en',
        duration: 5.2,
        text: '明日 hello',
        segments: [
            { id: 0, start: 0.2, end: 2.4, text: '明日 hello' },
        ],
        words: [
            { word: '明', start: 0.2, end: 0.6 },
            { word: '日', start: 0.6, end: 1.1 },
            { word: 'hello', start: 1.3, end: 2.4 },
        ],
    });
    assert.equal(p.detectFormat('out.json', verboseRaw), 'json');
    const verboseLines = p.parseJSON_(verboseRaw);
    assert.equal(verboseLines.length, 1);
    assert.equal(verboseLines[0].words.length, 3);
    assert.equal(verboseLines[0].words[0].text, '明');
    assert.equal(verboseLines[0].words[2].text, 'hello');
    assert.equal(verboseLines[0].startMs, 200);
    assert.equal(verboseLines[0].endMs, 2400);
    const verboseMeta = p.parseMetadata(verboseRaw, 'json');
    assert.equal(verboseMeta.language, 'ja');
    assert.equal(verboseMeta.durationMs, 5200);

    // 2) speech.cpp diarized_json (speakers labeled A, B + usage.seconds)
    const diarizedRaw = JSON.stringify({
        task: 'transcribe',
        duration: 15.0,
        text: 'Hello there. General Kenobi.',
        segments: [
            {
                type: 'transcript.text.segment',
                id: 'seg_0',
                start: 1.0,
                end: 4.5,
                text: 'Hello there.',
                speaker: 'A',
                speakers: [{ speaker: 'A', start: 1.1, end: 4.4 }],
            },
            {
                type: 'transcript.text.segment',
                id: 'seg_1',
                start: 5.0,
                end: 8.5,
                text: 'General Kenobi.',
                speaker: 'B',
                speakers: [{ speaker: 'B', start: 5.1, end: 8.4 }],
            },
        ],
        usage: { type: 'duration', seconds: 15.0 },
    });
    const diarizedLines = p.parseJSON_(diarizedRaw);
    assert.equal(diarizedLines.length, 2);
    assert.equal(diarizedLines[0].text, 'A: Hello there.');
    assert.equal(diarizedLines[1].text, 'B: General Kenobi.');

    // 3) speech.cpp CLI/worker JSON (speech asr --format json) with subword tokens + integer speaker IDs + languages[]
    const cliRaw = JSON.stringify({
        text: 'Hello world 晴れ',
        stop: 'complete',
        languages: ['en', 'ja'],
        segments: [
            { start: 0.1, end: 2.0, text: 'Hello world 晴れ', speaker: 2 },
        ],
        tokens: [
            { start: 0.1, end: 0.3, text: ' Hel' },
            { start: 0.3, end: 0.6, text: 'lo' },
            { start: 0.7, end: 1.2, text: ' world' },
            { start: 1.3, end: 1.6, text: '晴' },
            { start: 1.6, end: 2.0, text: 'れ' },
        ],
    });
    assert.equal(p.isTranscriptionJSON(JSON.parse(cliRaw)), true);
    const cliLines = p.parseJSON_(cliRaw);
    assert.equal(cliLines.length, 1);
    assert.equal(cliLines[0].text, 'A: Hello world 晴 れ');
    assert.deepEqual(
        JSON.parse(JSON.stringify(cliLines[0].words.map((w) => ({ text: w.text, startMs: w.startMs, endMs: w.endMs })))),
        [
            { text: 'Hello', startMs: 100, endMs: 600 },
            { text: 'world', startMs: 700, endMs: 1200 },
            { text: '晴', startMs: 1300, endMs: 1600 },
            { text: 'れ', startMs: 1600, endMs: 2000 },
        ]
    );
    const cliMeta = p.parseMetadata(cliRaw, 'json');
    assert.equal(cliMeta.language, 'en');

    // 4) Untimed Qwen3-ASR verbose_json distributes timestamps across duration
    const untimedRaw = JSON.stringify({
        task: 'transcribe',
        language: 'en',
        duration: 10.0,
        text: 'Short\nShort',
    });
    const untimedLines = p.parseJSON_(untimedRaw);
    assert.equal(untimedLines.length, 2);
    assert.equal(untimedLines[0].startMs, 0);
    assert.equal(untimedLines[0].endMs, 5000);
    assert.equal(untimedLines[1].startMs, 5000);
    assert.equal(untimedLines[1].endMs, 10000);
});

test('transcribe.js speech.cpp helpers: WAV validation, piece cutting, API key hygiene, and /v1/audio/transcriptions flow', async () => {
    const trCode = fs.readFileSync(path.join(ROOT, 'transcribe.js'), 'utf8');

    // Extract pure speech.cpp helper functions for direct unit testing
    const extractFn = (name) => {
        const re = new RegExp(`function ${name}\\([\\s\\S]*?\\n    \\}`);
        const m = trCode.match(re);
        assert.ok(m, `${name} should exist in transcribe.js`);
        return m[0];
    };

    const helpers = vm.runInNewContext(`(() => {
        const MAX_SPEECHCPP_WAV_BYTES = 24 * 1000 * 1000;
        const SPEECH_UNSPACED_RE = /[\\u2E80-\\u2FDF\\u3000-\\u30FF\\u31F0-\\u33FF\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uF900-\\uFAFF\\uFF00-\\uFFEF\\u{1AFF0}-\\u{1B16F}\\u{20000}-\\u{323AF}]/u;
        function isPlainObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
        ${extractFn('isLocalOrPrivateHost')}
        ${extractFn('normalizeUrl')}
        ${extractFn('normalizeSpeechCppUrl')}
        ${extractFn('inspectWavHeader')}
        ${extractFn('encodePcm16MonoWavBlob')}
        ${extractFn('cutSpeechPieces')}
        ${extractFn('tokensToSpeechWords')}
        ${extractFn('joinSpeechText')}
        return { normalizeSpeechCppUrl, inspectWavHeader, encodePcm16MonoWavBlob, cutSpeechPieces, tokensToSpeechWords, joinSpeechText };
    })()`, { Blob, DataView, ArrayBuffer, Float32Array, Uint8Array, URL, Math, Number, String, Boolean, Array });

    // URL normalization strips trailing /v1 for speech.cpp
    assert.equal(helpers.normalizeSpeechCppUrl('http://127.0.0.1:8080/v1/'), 'http://127.0.0.1:8080');
    assert.equal(helpers.normalizeSpeechCppUrl('localhost:8080/v1'), 'http://localhost:8080');

    // Encode a 16-bit mono WAV and verify inspectWavHeader accepts it and rejects non-WAV
    const samples = new Float32Array(16000); // 1.0s at 16kHz
    for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i * 0.05) * 0.3;
    const wavBlob = helpers.encodePcm16MonoWavBlob(samples, 16000);
    const wavBuf = await wavBlob.arrayBuffer();
    const wavCheck = helpers.inspectWavHeader(wavBuf, wavBuf.byteLength);
    assert.equal(wavCheck.valid, true);
    assert.equal(wavCheck.channels, 1);
    assert.equal(wavCheck.sampleRate, 16000);
    assert.equal(wavCheck.bitsPerSample, 16);
    assert.ok(Math.abs(wavCheck.durationSec - 1.0) < 0.001);

    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, ...new Array(60).fill(0)]).buffer;
    assert.equal(helpers.inspectWavHeader(fakeMp3, 64).valid, false);

    // Reject streamed/truncated WAVs so prepareSpeechCppWavPieces re-encodes them cleanly
    const truncBuf = wavBuf.slice(0, wavBuf.byteLength - 2);
    assert.equal(helpers.inspectWavHeader(truncBuf, truncBuf.byteLength).valid, false, 'Should reject truncated data chunk');

    const streamBuf = wavBuf.slice(0);
    const streamView = new DataView(streamBuf);
    streamView.setUint32(4, 0xFFFFFFFF, true);
    streamView.setUint32(40, 0xFFFFFFFF, true);
    assert.equal(helpers.inspectWavHeader(streamBuf, streamBuf.byteLength).valid, false, 'Should reject placeholder 0xFFFFFFFF sizes');

    const partialTrailing = new Uint8Array(wavBuf.byteLength + 6);
    partialTrailing.set(new Uint8Array(wavBuf), 0);
    partialTrailing.set([0x4C, 0x49, 0x53, 0x54, 0x10, 0x00], wavBuf.byteLength); // truncated LIST chunk header
    assert.equal(helpers.inspectWavHeader(partialTrailing.buffer, partialTrailing.byteLength).valid, false, 'Should reject trailing/truncated chunk after data');

    const badRiffSize = wavBuf.slice(0);
    new DataView(badRiffSize).setUint32(4, badRiffSize.byteLength + 100, true);
    assert.equal(helpers.inspectWavHeader(badRiffSize, badRiffSize.byteLength).valid, false, 'Should reject mismatched RIFF size');

    const partialFrame = wavBuf.slice(0);
    const pfView = new DataView(partialFrame);
    pfView.setUint32(40, pfView.getUint32(40, true) - 1, true);
    pfView.setUint32(4, pfView.getUint32(4, true) - 1, true);
    assert.equal(helpers.inspectWavHeader(partialFrame, partialFrame.byteLength).valid, false, 'Should reject unaligned partial PCM frame');

    // Piece cutter splits oversized audio at the quietest frame in the trailing window
    const rate = 1000;
    const longSamples = new Float32Array(5000); // 5s at 1kHz
    longSamples.fill(0.5);
    // Insert silence at 2.1s..2.3s (within trailing window of maxWavBytes = 44 + 2500*2 = 5044 bytes -> maxSamples = 2500)
    for (let i = 2100; i < 2300; i++) longSamples[i] = 0;
    const pieces = helpers.cutSpeechPieces(longSamples, rate, 44 + 2500 * 2);
    assert.ok(pieces.length >= 2, 'Should split into multiple pieces');
    assert.ok(pieces[1].startSec >= 2.1 && pieces[1].startSec <= 2.3, `Expected cut in silent region, got ${pieces[1].startSec}s`);

    // CJK vs Latin smart joining across pieces
    assert.equal(helpers.joinSpeechText('Hello', 'world'), 'Hello world');
    assert.equal(helpers.joinSpeechText('東京は', '晴れです'), '東京は晴れです');

    // Full DOM + fetch integration test of transcribe.js speech.cpp flow
    const elements = new Map();
    const makeEl = (id) => {
        const classes = new Set();
        const attrs = new Map();
        const listeners = {};
        const node = {
            id,
            value: '',
            checked: false,
            disabled: false,
            textContent: '',
            innerHTML: '',
            title: '',
            style: { display: 'none', width: '0%', color: '' },
            dataset: {},
            options: [],
            files: [],
            className: '',
            tagName: 'DIV',
            classList: {
                add: (...cs) => cs.forEach((c) => classes.add(c)),
                remove: (...cs) => cs.forEach((c) => classes.delete(c)),
                toggle: (c, force) => {
                    const add = force !== undefined ? Boolean(force) : !classes.has(c);
                    if (add) classes.add(c); else classes.delete(c);
                    return add;
                },
                contains: (c) => classes.has(c),
            },
            setAttribute: (k, v) => attrs.set(k, String(v)),
            getAttribute: (k) => attrs.get(k) || null,
            removeAttribute: (k) => attrs.delete(k),
            appendChild: () => {},
            replaceChildren: (...opts) => { node.options = opts; },
            querySelector: () => ({ textContent: '', disabled: false }),
            addEventListener: (ev, fn) => { listeners[ev] = fn; },
            removeEventListener: () => {},
            focus: () => {},
            select: () => {},
            load: () => {},
            pause: () => {},
            click: () => { if (typeof node.onclick === 'function') node.onclick({ preventDefault() {} }); },
            _listeners: listeners,
        };
        return node;
    };
    const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
    };

    const storage = new Map();
    const fetchCalls = [];
    let mockUntimedModel = false;

    const mockFetch = async (url, init = {}) => {
        fetchCalls.push({ url, init });
        if (url.endsWith('/health')) {
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({ status: 'ok' }),
            };
        }
        if (url.endsWith('/v1/models')) {
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({
                    object: 'list',
                    data: [
                        {
                            id: mockUntimedModel ? 'Qwen3-ASR-0.6B' : 'cohere-transcribe-2.1B-v2.0',
                            object: 'model',
                            version: '0.9.4',
                            speech: {
                                name: mockUntimedModel ? 'Qwen3-ASR-0.6B' : 'cohere-transcribe-2.1B-v2.0',
                                task: 'recognition',
                                sample_rate: 16000,
                                weight_type: 'Q8_0',
                                device: 'Vulkan0',
                                languages: ['en', 'ja'],
                                options: mockUntimedModel
                                    ? [{ name: 'language', type: 'string' }, { name: 'prompt', type: 'string' }]
                                    : [{ name: 'language', type: 'string' }, { name: 'timestamps', type: 'bool' }, { name: 'transcript_mode', type: 'string', choices: ['verbatim', 'clean'] }],
                            },
                        },
                        {
                            id: 'silero-vad-309K-v6.2',
                            object: 'model',
                            speech: { task: 'detection' },
                        },
                    ],
                }),
            };
        }
        if (url.endsWith('/v1/audio/transcriptions')) {
            const fd = init.body;
            const granularities = fd.getAll('timestamp_granularities[]');
            const chunkStrat = fd.get('chunking_strategy');
            assert.equal(chunkStrat, 'auto', 'Auto VAD should enable chunking_strategy=auto when silero-vad is loaded');
            if (mockUntimedModel) {
                assert.equal(granularities.length, 0, 'Should omit timestamp_granularities[] when model lacks timestamps option');
                return {
                    ok: true,
                    status: 200,
                    headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : 'complete') },
                    json: async () => ({
                        task: 'transcribe',
                        language: 'en',
                        duration: 6.0,
                        text: 'First lyric line. Second lyric line.',
                    }),
                };
            }
            assert.deepEqual(granularities, ['segment', 'word']);
            return {
                ok: true,
                status: 200,
                headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : 'complete') },
                json: async () => ({
                    task: 'transcribe',
                    language: 'en',
                    duration: 4.0,
                    text: 'Hello world',
                    segments: [{ id: 0, start: 0.2, end: 1.8, text: 'Hello world' }],
                    words: [
                        { word: 'Hello', start: 0.2, end: 0.8 },
                        { word: 'world', start: 0.9, end: 1.8 },
                    ],
                }),
            };
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    const wavFileObj = new File([wavBuf], 'test-song.wav', { type: 'audio/wav' });
    const toasts = [];
    const sandbox = {
        console,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        RegExp,
        Date,
        JSON,
        Map,
        Set,
        Promise,
        URL: Object.assign(URL, { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} }),
        Blob,
        File,
        FormData,
        AbortController,
        DataView,
        ArrayBuffer,
        Float32Array,
        Uint8Array,
        TypeError,
        Error,
        Option: function (text, value) { this.textContent = text; this.text = text; this.value = value; },
        performance: { now: () => 1000 },
        setTimeout,
        clearTimeout,
        setInterval: () => 1,
        clearInterval: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        fetch: mockFetch,
        localStorage: {
            getItem: (k) => storage.get(k) || null,
            setItem: (k, v) => storage.set(k, String(v)),
        },
        navigator: {},
        document: {
            readyState: 'complete',
            hidden: false,
            getElementById: getEl,
            createElement: (tag) => makeEl(tag),
            querySelectorAll: () => [],
            addEventListener: () => {},
        },
        confirm: () => true,
        showToast: (msg, type) => toasts.push({ msg, type }),
        lines: [],
        lyricsFullname: '',
        lyricsFilename: '',
        originalFilename: 'lyrics',
        lastImportFormat: 'lrc',
        duration: 0,
        audioFilename: 'test-song.wav',
        audioFullname: 'test-song.wav',
        lastAudioFile: wavFileObj,
        appMetadata: {},
        saveAppMetadata: () => {},
        normalizeLines: () => {},
        updateFileUI: () => {},
        pushHistory: () => {},
        renderTimeline: () => {},
        updateDisplay: () => {},
        stopPlay: () => {},
    };
    sandbox.window = sandbox;
    sandbox.window.isSecureContext = true;
    sandbox.window.location = { protocol: 'https:', origin: 'https://dotslashgabut.github.io' };
    sandbox.addEventListener = () => {};
    vm.createContext(sandbox);
    vm.runInContext(trCode, sandbox, { filename: 'transcribe.js' });

    // Open modal, switch to speech.cpp tab, enter API key & verify key is NEVER persisted in localStorage
    sandbox.LyricsTranscribe.open();
    getEl('tr-prov-speechcpp').click();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(
        getEl('tr-sc-cmd').textContent,
        'speech serve cohere-transcribe-2.0-nano silero-vad --cors-origin "*"'
    );
    assert.equal(getEl('tr-sc-https-note').classList.contains('tr-https-active'), true);

    getEl('tr-sc-key').value = 'secret-proxy-token';
    getEl('tr-sc-key').onchange();
    getEl('tr-sc-lang').value = 'en';
    getEl('tr-sc-lang').onchange();

    const persistedCfg = JSON.parse(storage.get('lyricseditor_transcribe_cfg'));
    assert.equal(persistedCfg.provider, 'speechcpp');
    assert.equal(persistedCfg.speechcpp.apiKey, '', 'speech.cpp API key must never be saved to localStorage');

    // Run timed speech.cpp transcription & apply to editor
    await getEl('tr-btn-run').onclick();
    assert.equal(getEl('tr-st-provider').textContent, 'speech.cpp');
    assert.equal(getEl('tr-st-words').textContent, '2');
    getEl('tr-btn-apply').onclick();

    assert.equal(sandbox.lines.length, 1);
    assert.equal(sandbox.lines[0].text, 'Hello world');
    assert.equal(sandbox.lines[0].words.length, 2);
    assert.equal(sandbox.lyricsFullname, 'test-song (speech.cpp).elrc');
    assert.equal(sandbox.appMetadata.language, 'en');

    // Test untimed model (Qwen3-ASR) capability detection + sentence break formatting
    mockUntimedModel = true;
    getEl('tr-sc-refresh').click();
    await new Promise((r) => setTimeout(r, 30));
    getEl('tr-lb-dot').checked = true;
    getEl('tr-lb-dot').onchange();

    await getEl('tr-btn-run').onclick();
    getEl('tr-btn-apply').onclick();
    assert.equal(sandbox.lines.length, 2);
    assert.equal(sandbox.lines[0].text, 'First lyric line.');
    assert.equal(sandbox.lines[1].text, 'Second lyric line.');
    assert.equal(sandbox.lyricsFullname, 'test-song (speech.cpp).lrc');
});

test('transcribe.js audio.cpp helpers and /v1/audio/transcriptions/details flow with fallback', async () => {
    const trCode = fs.readFileSync(path.join(ROOT, 'transcribe.js'), 'utf8');

    const extractFn = (name) => {
        const re = new RegExp(`function ${name}\\([\\s\\S]*?\\n    \\}`);
        const m = trCode.match(re);
        assert.ok(m, `${name} should exist in transcribe.js`);
        return m[0];
    };

    const helpers = vm.runInNewContext(`(() => {
        function isPlainObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
        ${extractFn('isLocalOrPrivateHost')}
        ${extractFn('normalizeUrl')}
        ${extractFn('normalizeAudioCppUrl')}
        ${extractFn('parseAudioCppModelsPayload')}
        ${extractFn('audioCppSpanToSeconds')}
        ${extractFn('buildAudioCppAlignBatches')}
        ${extractFn('encodePcm16MonoWavBlob')}
        return { normalizeAudioCppUrl, parseAudioCppModelsPayload, audioCppSpanToSeconds, buildAudioCppAlignBatches, encodePcm16MonoWavBlob };
    })()`, { Blob, DataView, ArrayBuffer, Float32Array, Uint8Array, URL, Math, Number, String, Boolean, Array });

    assert.equal(helpers.normalizeAudioCppUrl('http://127.0.0.1:8080/v1/'), 'http://127.0.0.1:8080');
    assert.equal(helpers.normalizeAudioCppUrl('localhost:8080/v1'), 'http://localhost:8080');

    const parsedModels = helpers.parseAudioCppModelsPayload({
        data: [
            { id: 'pocket-tts', family: 'pocket_tts', task: 'tts', loaded: false },
            { id: 'qwen3-asr', family: 'qwen3_asr', task: 'asr', loaded: true, backend: 'cuda' },
            { id: 'parakeet-tdt', family: 'parakeet_tdt', task: 'asr', loaded: false, device: 'vulkan' },
            { id: 'qwen3-align', family: 'qwen3_forced_aligner', task: 'align', loaded: true, backend: 'cuda' },
        ],
    }, 'http://127.0.0.1:8080', { version: '1.2.3' });
    assert.equal(parsedModels.version, '1.2.3');
    assert.equal(parsedModels.models.length, 4);
    assert.equal(parsedModels.asrModels.length, 2);
    assert.equal(parsedModels.asrModels[0].id, 'qwen3-asr');
    assert.equal(parsedModels.asrModels[0].loaded, true);
    assert.equal(parsedModels.alignModels.length, 1);
    assert.equal(parsedModels.alignModels[0].id, 'qwen3-align');

    assert.deepEqual(
        { ...helpers.audioCppSpanToSeconds({ start_sample: 3200, end_sample: 16000 }, 16000) },
        { start: 0.2, end: 1.0 }
    );
    assert.deepEqual(
        { ...helpers.audioCppSpanToSeconds({ start_ms: 250, end_ms: 1250 }, 16000) },
        { start: 0.25, end: 1.25 }
    );
    assert.deepEqual(
        { ...helpers.audioCppSpanToSeconds({ start: 1.5, end: 2.2 }, 16000) },
        { start: 1.5, end: 2.2 }
    );

    const alignBatches = helpers.buildAudioCppAlignBatches([
        { text: 'Verse one', startMs: 1000, endMs: 40000 },
        { text: '  ', startMs: 40000, endMs: 41000 },
        { text: 'Verse two', startMs: 41000, endMs: 85000 },
        { text: 'Chorus one', startMs: 92000, endMs: 130000 },
        { text: 'Chorus two', startMs: 131000, endMs: 165000 },
    ], { maxWindowMs: 90000, padMs: 400, totalDurationMs: 170000 });
    assert.equal(alignBatches.length, 2);
    assert.equal(alignBatches[0].text, 'Verse one\nVerse two');
    assert.equal(alignBatches[0].sliceStartMs, 600);
    assert.equal(alignBatches[0].sliceEndMs, 85400);
    assert.equal(alignBatches[1].text, 'Chorus one\nChorus two');
    assert.equal(alignBatches[1].sliceStartMs, 91600);
    assert.equal(alignBatches[1].sliceEndMs, 165400);

    // Tight gap splits padding evenly so batches do not bleed into each other
    const tightBatches = helpers.buildAudioCppAlignBatches([
        { text: 'Line A', startMs: 0, endMs: 80000 },
        { text: 'Line B', startMs: 80200, endMs: 120000 },
    ], { maxWindowMs: 90000, padMs: 400, totalDurationMs: 125000 });
    assert.equal(tightBatches.length, 2);
    assert.equal(tightBatches[0].sliceEndMs, 80100);
    assert.equal(tightBatches[1].sliceStartMs, 80100);

    const samples = new Float32Array(16000);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i * 0.05) * 0.3;
    const wavBuf = await helpers.encodePcm16MonoWavBlob(samples, 16000).arrayBuffer();
    const wavFileObj = new File([wavBuf], 'ac-test.wav', { type: 'audio/wav' });

    const elements = new Map();
    const makeEl = (id) => {
        const classes = new Set();
        const attrs = new Map();
        const node = {
            id,
            value: '',
            checked: false,
            disabled: false,
            textContent: '',
            innerHTML: '',
            title: '',
            style: { display: 'none', width: '0%', color: '' },
            dataset: {},
            options: [],
            files: [],
            className: '',
            tagName: 'DIV',
            classList: {
                add: (...cs) => cs.forEach((c) => classes.add(c)),
                remove: (...cs) => cs.forEach((c) => classes.delete(c)),
                toggle: (c, force) => {
                    const add = force !== undefined ? Boolean(force) : !classes.has(c);
                    if (add) classes.add(c); else classes.delete(c);
                    return add;
                },
                contains: (c) => classes.has(c),
            },
            setAttribute: (k, v) => attrs.set(k, String(v)),
            getAttribute: (k) => attrs.get(k) || null,
            removeAttribute: (k) => attrs.delete(k),
            appendChild: () => {},
            replaceChildren: (...opts) => { node.options = opts; },
            querySelector: () => ({ textContent: '', disabled: false }),
            addEventListener: () => {},
            removeEventListener: () => {},
            focus: () => {},
            select: () => {},
            load: () => {},
            pause: () => {},
            click: () => { if (typeof node.onclick === 'function') node.onclick({ preventDefault() {} }); },
        };
        return node;
    };
    const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
    };

    const storage = new Map();
    const fetchCalls = [];
    let detailsMissing = false;

    const mockFetch = async (url, init = {}) => {
        fetchCalls.push({ url, init });
        if (url.endsWith('/health')) {
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({ status: 'ok', version: '0.5.0' }),
            };
        }
        if (url.endsWith('/v1/models')) {
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({
                    object: 'list',
                    data: [
                        { id: 'pocket-tts', family: 'pocket_tts', task: 'tts', loaded: false },
                        { id: 'parakeet-tdt', family: 'parakeet_tdt', task: 'asr', loaded: true, backend: 'cuda' },
                        { id: 'qwen3-align', family: 'qwen3_forced_aligner', task: 'align', loaded: false, backend: 'cuda' },
                    ],
                }),
            };
        }
        if (url.endsWith('/v1/audio/transcriptions/details')) {
            if (detailsMissing) {
                return {
                    ok: false,
                    status: 404,
                    headers: { get: () => 'application/json' },
                    json: async () => ({ error: 'Not found' }),
                };
            }
            const fd = init.body;
            assert.equal(fd.get('model'), 'parakeet-tdt');
            assert.equal(fd.get('language'), 'en');
            assert.equal(fd.get('options'), JSON.stringify({ beam_size: 2, return_timestamps: true }));
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({
                    text: 'Hello audio',
                    language: 'en',
                    sample_rate: 16000,
                    words: [
                        { word: 'Hello', start_sample: 3200, end_sample: 9600, confidence: 0.96 },
                        { word: 'audio', start_sample: 11200, end_sample: 16000, confidence: 0.91 },
                    ],
                    speaker_turns: [
                        { start_sample: 0, end_sample: 16000, speaker_id: 'speaker_0', confidence: 0.99 },
                    ],
                    timing: { audio_duration_ms: 1000 },
                }),
            };
        }
        if (url.endsWith('/v1/audio/transcriptions')) {
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({ text: 'Fallback plain text.' }),
            };
        }
        if (url.endsWith('/v1/audio/alignments')) {
            const fd = init.body;
            assert.equal(fd.get('model'), 'qwen3-align');
            assert.equal(fd.get('language'), 'en');
            assert.equal(fd.get('text'), 'First line\nSecond line');
            return {
                ok: true,
                status: 200,
                headers: { get: () => 'application/json' },
                json: async () => ({
                    sample_rate: 16000,
                    words: [
                        { word: 'First', start_sample: 0, end_sample: 4000 },
                        { word: 'line', start_sample: 4000, end_sample: 8000 },
                        { word: 'Second', start_sample: 8000, end_sample: 12000 },
                        { word: 'line', start_sample: 12000, end_sample: 16000 },
                    ],
                }),
            };
        }
        throw new Error(`Unexpected URL: ${url}`);
    };

    const sandbox = {
        console,
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        RegExp,
        Date,
        JSON,
        Map,
        Set,
        Promise,
        URL: Object.assign(URL, { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} }),
        Blob,
        File,
        FormData,
        AbortController,
        DataView,
        ArrayBuffer,
        Float32Array,
        Uint8Array,
        TypeError,
        Error,
        Option: function (text, value) { this.textContent = text; this.text = text; this.value = value; },
        performance: { now: () => 1000 },
        setTimeout,
        clearTimeout,
        setInterval: () => 1,
        clearInterval: () => {},
        requestAnimationFrame: () => 1,
        cancelAnimationFrame: () => {},
        fetch: mockFetch,
        localStorage: {
            getItem: (k) => storage.get(k) || null,
            setItem: (k, v) => storage.set(k, String(v)),
        },
        navigator: {},
        document: {
            readyState: 'complete',
            hidden: false,
            getElementById: getEl,
            createElement: (tag) => makeEl(tag),
            querySelectorAll: () => [],
            addEventListener: () => {},
        },
        confirm: () => true,
        showToast: () => {},
        lines: [],
        lyricsFullname: '',
        lyricsFilename: '',
        originalFilename: 'lyrics',
        lastImportFormat: 'lrc',
        duration: 0,
        audioFilename: 'ac-test.wav',
        audioFullname: 'ac-test.wav',
        lastAudioFile: wavFileObj,
        appMetadata: {},
        saveAppMetadata: () => {},
        normalizeLines: () => {},
        updateFileUI: () => {},
        pushHistory: () => {},
        renderTimeline: () => {},
        updateDisplay: () => {},
        stopPlay: () => {},
    };
    sandbox.window = sandbox;
    sandbox.window.isSecureContext = true;
    sandbox.window.location = { protocol: 'http:', origin: 'http://127.0.0.1:3000' };
    sandbox.addEventListener = () => {};
    vm.createContext(sandbox);
    vm.runInContext(trCode, sandbox, { filename: 'transcribe.js' });

    sandbox.LyricsTranscribe.open();
    getEl('tr-prov-audiocpp').click();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(getEl('tr-ac-cmd').textContent, 'audiocpp_server.exe --config server.json');
    assert.equal(getEl('tr-ac-model').options[0].text, 'Auto (parakeet-tdt)');

    getEl('tr-ac-key').value = 'secret-ac-token';
    getEl('tr-ac-key').onchange();
    getEl('tr-ac-lang').value = 'en';
    getEl('tr-ac-lang').onchange();
    getEl('tr-ac-chunk-sec').value = '25';
    getEl('tr-ac-chunk-sec').onchange();
    getEl('tr-ac-options-json').value = '{"beam_size": 2}';
    getEl('tr-ac-options-json').onchange();

    const persistedCfg = JSON.parse(storage.get('lyricseditor_transcribe_cfg'));
    assert.equal(persistedCfg.provider, 'audiocpp');
    assert.equal(persistedCfg.audiocpp.apiKey, '', 'audio.cpp API key must never be saved to localStorage');
    assert.equal(persistedCfg.audiocpp.maxChunkSec, 25);
    assert.equal(persistedCfg.audiocpp.optionsJson, '{"beam_size": 2}');

    await getEl('tr-btn-run').onclick();
    assert.equal(getEl('tr-st-provider').textContent, 'audio.cpp');
    assert.equal(getEl('tr-st-words').textContent, '2');
    getEl('tr-btn-apply').onclick();

    assert.equal(sandbox.lines.length, 1);
    assert.equal(sandbox.lines[0].text, 'speaker_0: Hello audio');
    assert.equal(sandbox.lines[0].words.length, 2);
    assert.equal(sandbox.lines[0].words[0].startMs, 200);
    assert.equal(sandbox.lines[0].words[0].endMs, 600);
    assert.equal(sandbox.lines[0].words[1].startMs, 700);
    assert.equal(sandbox.lines[0].words[1].endMs, 1000);
    assert.equal(sandbox.lyricsFullname, 'ac-test (audio.cpp).elrc');

    // Verify 404 fallback to /v1/audio/transcriptions
    detailsMissing = true;
    await getEl('tr-btn-run').onclick();
    assert.ok(fetchCalls.some((c) => c.url.endsWith('/v1/audio/transcriptions')));
    getEl('tr-btn-apply').onclick();
    assert.equal(sandbox.lines.length, 1);
    assert.equal(sandbox.lines[0].text, 'Fallback plain text.');
    assert.equal(sandbox.lyricsFullname, 'ac-test (audio.cpp).lrc');

    // Verify Forced Align mode prioritizes align models, requires language, and preserves line breaks
    getEl('tr-ac-tab-align').click();
    assert.equal(getEl('tr-ac-model').options[0].text, 'Auto (qwen3-align)');
    assert.equal(getEl('tr-btn-run').textContent, 'Run Forced Alignment');

    getEl('tr-ac-align-text').value = 'First line\nSecond line';
    getEl('tr-ac-align-text').oninput();
    assert.equal(getEl('tr-ac-align-stats').textContent, '2 lines · 4 words');

    // Language = auto must block forced alignment without hitting /v1/audio/alignments
    const beforeAlignCalls = fetchCalls.length;
    getEl('tr-ac-lang').value = 'auto';
    getEl('tr-ac-lang').onchange();
    await getEl('tr-btn-run').onclick();
    assert.equal(fetchCalls.length, beforeAlignCalls, 'Should block /v1/audio/alignments when language is auto');

    getEl('tr-ac-lang').value = 'en';
    getEl('tr-ac-lang').onchange();
    await getEl('tr-btn-run').onclick();
    assert.ok(fetchCalls.some((c) => c.url.endsWith('/v1/audio/alignments')));
    getEl('tr-btn-apply').onclick();
    assert.equal(sandbox.lines.length, 2);
    assert.equal(sandbox.lines[0].text, 'First line');
    assert.equal(sandbox.lines[1].text, 'Second line');
    assert.equal(sandbox.lines[1].words[0].startMs, 500);
    assert.equal(sandbox.lines[1].words[1].endMs, 1000);

    // Verify Raw JSON Import of audio.cpp sample-offset JSON with `\n`-delimited text & placeholder confidence: 0
    const rawPasteJson = JSON.stringify({
        text: 'sweet sweet sweet\nsweet sweet\nsweet',
        language: 'en',
        words: [
            { word: 'sweet', start_sample: 227840, end_sample: 239200, confidence: 0 },
            { word: 'sweet', start_sample: 239200, end_sample: 248320, confidence: 0 },
            { word: 'sweet', start_sample: 248320, end_sample: 259520, confidence: 0 },
            { word: 'sweet', start_sample: 259520, end_sample: 269120, confidence: 0 },
            { word: 'sweet', start_sample: 269120, end_sample: 282880, confidence: 0 },
            { word: 'sweet', start_sample: 284160, end_sample: 293120, confidence: 0 },
        ],
        timing: { wall_ms: 25531.5 },
    });
    const parserCode = fs.readFileSync(path.join(ROOT, 'parser.js'), 'utf8');
    const parserSandbox = { console, Math, Number, String, Boolean, Array, Object, RegExp, Date, JSON, Map, Set, DOMParser: function () {} };
    vm.createContext(parserSandbox);
    vm.runInContext(parserCode, parserSandbox, { filename: 'parser.js' });
    const parserCues = parserSandbox.parseTranscriptionJSON(JSON.parse(rawPasteJson));
    assert.equal(parserCues.length, 3, 'parser.js should split audio.cpp JSON on \\n');
    assert.equal(parserCues[0].words.length, 3);
    assert.equal(parserCues[1].words.length, 2);
    assert.equal(parserCues[2].words.length, 1);
    assert.equal(parserCues[0].words[0].startMs, 14240);
    assert.equal(parserCues[2].words[0].endMs, 18320);
    assert.equal(parserCues[0].words[0].confidence, undefined, 'All-zero placeholder confidence should be omitted');
    assert.equal(parserCues[0].words[0].score, undefined, 'All-zero placeholder score should be omitted');

    // Verify modal Raw JSON Import detects & preserves `\n` lines immediately
    getEl('irj-textarea').value = rawPasteJson;
    getEl('irj-load-preview').onclick();
    assert.equal(getEl('tr-st-provider').textContent, 'audio.cpp');
    getEl('tr-btn-apply').onclick();
    assert.equal(sandbox.lines.length, 3);
    assert.equal(sandbox.lines[0].text, 'sweet sweet sweet');
    assert.equal(sandbox.lines[1].text, 'sweet sweet');
    assert.equal(sandbox.lines[2].text, 'sweet');
    assert.equal(sandbox.lines[0].words[0].startMs, 14240);
    assert.equal(sandbox.lines[2].words[0].endMs, 18320);

    // Verify audio.cpp JSON with `segments` (no nested seg.words) + top-level `words` + `sample_rate: 44100`
    const audioCppSegsAndWords = {
        text: 'Tutorial ini sangat cocok untuk Anda.',
        language: 'id',
        segments: [
            {
                start_sample: 0,
                end_sample: 127008,
                confidence: 0,
                text: 'Tutorial ini sangat cocok untuk Anda.',
            },
        ],
        words: [
            { word: 'Tutorial', start_sample: 14112, end_sample: 49392, confidence: 0 },
            { word: 'ini', start_sample: 49392, end_sample: 56448, confidence: 0 },
            { word: 'sangat', start_sample: 63504, end_sample: 70560, confidence: 0 },
            { word: 'cocok', start_sample: 70560, end_sample: 91728, confidence: 0 },
            { word: 'untuk', start_sample: 98784, end_sample: 105840, confidence: 0 },
            { word: 'Anda.', start_sample: 105840, end_sample: 127008, confidence: 0 },
        ],
        sample_rate: 44100,
        timing: { wall_ms: 1388.17, audio_duration_ms: 2880, rtf: 0.11 },
    };

    // parser.js should recognize and preserve exact word-level timestamps using sample_rate=44100
    assert.equal(parserSandbox.isTranscriptionJSON(audioCppSegsAndWords), true);
    const parsedSegWords = parserSandbox.parseTranscriptionJSON(audioCppSegsAndWords);
    assert.equal(parsedSegWords.length, 1);
    assert.equal(parsedSegWords[0].words.length, 6);
    assert.equal(parsedSegWords[0].words[0].text, 'Tutorial');
    assert.equal(parsedSegWords[0].words[0].startMs, 320);
    assert.equal(parsedSegWords[0].words[0].endMs, 1120);
    assert.equal(parsedSegWords[0].words[5].text, 'Anda.');
    assert.equal(parsedSegWords[0].words[5].startMs, 2400);
    assert.equal(parsedSegWords[0].words[5].endMs, 2880);
    assert.equal(parsedSegWords[0].words[0].confidence, undefined);

    // transcribe.js should preserve word-level timestamps even when "Keep audio.cpp segments" is enabled
    getEl('irj-textarea').value = JSON.stringify(audioCppSegsAndWords);
    getEl('irj-load-preview').onclick();
    assert.equal(getEl('tr-st-provider').textContent, 'audio.cpp');
    assert.equal(getEl('tr-st-words').textContent, '6');

    getEl('tr-ac-keep-seg').checked = true;
    getEl('tr-ac-keep-seg').onchange();
    getEl('tr-btn-apply').onclick();
    assert.equal(sandbox.lines.length, 1);
    assert.equal(sandbox.lines[0].words.length, 6);
    assert.equal(sandbox.lines[0].words[0].text, 'Tutorial');
    assert.equal(sandbox.lines[0].words[0].startMs, 320);
    assert.equal(sandbox.lines[0].words[0].endMs, 1120);
    assert.equal(sandbox.lines[0].words[5].text, 'Anda.');
    assert.equal(sandbox.lines[0].words[5].startMs, 2400);
    assert.equal(sandbox.lines[0].words[5].endMs, 2880);
    assert.equal(sandbox.lines[0].words[0].score, undefined);
    assert.equal(sandbox.lines[0].words[0].confidence, undefined);
});

test('ELRC without end duration tag clamps estimated endMs and drawWaveformForLine does not stretch past audio end', () => {
    const p = loadParser();
    const elrcNoEnd = [
        '[00:00.04]<00:00.04>Wait, <00:00.49>did <00:00.57>you <00:00.72>hear <00:00.95>that?',
        '[00:01.60]<00:01.60>I <00:01.77>thought <00:01.91>it <00:02.00>was <00:02.20>the <00:02.29>rain.',
        '[00:03.04]<00:03.04>Then, <00:03.48>just <00:03.80>for <00:03.87>a <00:03.92>second, <00:04.56>the <00:04.72>whole <00:04.87>room <00:05.06>went <00:05.22>quiet.',
    ].join('\n');

    const cues = p.parseLRC(elrcNoEnd);
    assert.equal(cues.length, 3);
    assert.equal(cues[0]._estimatedEnd, undefined);
    assert.equal(cues[1]._estimatedEnd, undefined);
    assert.equal(cues[2]._estimatedEnd, true);
    assert.equal(cues[2].endMs, 8220);

    // Explicit trailing end timestamp should NOT be marked as estimated
    const elrcWithEnd = '[00:03.04]<00:03.04>Then, <00:05.22>quiet. <00:05.75>';
    const explicitCues = p.parseLRC(elrcWithEnd);
    assert.equal(explicitCues[0]._estimatedEnd, undefined);
    assert.equal(explicitCues[0].endMs, 5750);

    // [length:...] metadata header should extract durationMs
    const metaWithLen = p.parseMetadata('[length:00:06]\n' + elrcNoEnd, 'lrc');
    assert.equal(metaWithLen.durationMs, 6000);

    // Load clampEstimatedEndToAudioDuration and drawWaveformForLine from script.js
    const scriptCode = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
    const clampMatch = scriptCode.match(/function clampEstimatedEndToAudioDuration\([\s\S]*?\n\}/);
    const drawMatch = scriptCode.match(/function drawWaveformForLine\([\s\S]*?\n\}/);
    assert.ok(clampMatch, 'clampEstimatedEndToAudioDuration should exist in script.js');
    assert.ok(drawMatch, 'drawWaveformForLine should exist in script.js');

    const rects = [];
    const sampleRate = 1000;
    const audioLenSec = 6.0;
    const pcm = new Float32Array(sampleRate * audioLenSec);
    // Put a clear impulse only at 5.0s..5.1s (sample 5000..5100)
    for (let i = 5000; i < 5100; i++) pcm[i] = 1.0;

    const wfSandbox = {
        Math,
        Number,
        Array,
        Map,
        isWaveformEnabled: true,
        waveformCache: new Map(),
        audioBuffer: {
            sampleRate,
            duration: audioLenSec,
            getChannelData: () => pcm,
        },
        document: {
            createElement: () => ({
                width: 0,
                height: 0,
                getContext: () => ({
                    fillStyle: '',
                    fillRect: (x, y, w, h) => rects.push({ x, y, w, h }),
                }),
                toDataURL: () => 'data:image/png;base64,ok',
            }),
        },
    };
    vm.createContext(wfSandbox);
    vm.runInContext(clampMatch[0] + '\n' + drawMatch[0], wfSandbox);

    // Even BEFORE clamping (line spans 3.04s..8.22s while audio ends at 6.0s),
    // waveform must align 1:1 with time and NOT stretch 3.04s..6.0s across 100% width.
    const fakeContainer = { clientWidth: 1000, clientHeight: 40, style: {} };
    const ok = wfSandbox.drawWaveformForLine(fakeContainer, { id: 3, startMs: 3040, endMs: 8220 });
    assert.equal(ok, true);

    // Exclude the 1px center line (y=20, w=1000, h=1)
    const bars = rects.filter(r => r.w === 2);
    // Audio ends at 6.0s -> expected x = (6000 - 3040) / (8220 - 3040) * 1000 = 571.4px
    const maxBarX = Math.max(...bars.map(b => b.x));
    assert.ok(maxBarX <= 576, `Waveform bars must stop at audio end (~571px), got maxBarX=${maxBarX}`);
    // Impulse at 5.0s..5.1s -> expected x = (5000 - 3040) / 5180 * 1000 = 378px..398px
    const tallBars = bars.filter(b => b.h > 20);
    assert.ok(tallBars.length > 0, 'Should render tall bars at impulse position');
    assert.ok(tallBars.every(b => b.x >= 374 && b.x <= 402), `Impulse bars should align at ~378..398px, got ${tallBars.map(b => b.x)}`);

    // Clamping estimated end to audio duration (5800ms) trims line & last word cleanly
    const clamped = wfSandbox.clampEstimatedEndToAudioDuration(cues, 5800);
    assert.equal(clamped, true);
    assert.equal(cues[2].endMs, 5800);
    assert.equal(cues[2].words[cues[2].words.length - 1].endMs, 5800);
    assert.equal(cues[2]._estimatedEnd, undefined);

    // Explicit end timestamp must never be altered by clampEstimatedEndToAudioDuration
    const clampedExplicit = wfSandbox.clampEstimatedEndToAudioDuration(explicitCues, 5500);
    assert.equal(clampedExplicit, false);
    assert.equal(explicitCues[0].endMs, 5750);

    // Out-of-bounds line starting after audio end should clear background and return true
    const oobContainer = { clientWidth: 500, clientHeight: 40, style: { backgroundImage: 'url(old)' } };
    assert.equal(wfSandbox.drawWaveformForLine(oobContainer, { id: 9, startMs: 7000, endMs: 9000 }), true);
    assert.equal(oobContainer.style.backgroundImage, 'none');

    // Simultaneous duet lines at the end of an ELRC must both keep positive word duration and clamp cleanly
    const duetEndElrc = [
        '[00:03.04]<00:03.04>Main <00:05.22>quiet.',
        '[00:03.04]<00:03.04>(Ooh <00:05.00>ah)',
    ].join('\n');
    const duetCues = p.parseLRC(duetEndElrc);
    assert.equal(duetCues.length, 2);
    assert.ok(duetCues[0].words[1].endMs > duetCues[0].words[1].startMs, 'First terminal duet line must not collapse last word to 0ms');
    assert.equal(duetCues[0]._estimatedEnd, true);
    assert.equal(duetCues[1]._estimatedEnd, true);
    assert.equal(wfSandbox.clampEstimatedEndToAudioDuration(duetCues, 5800), true);
    assert.equal(duetCues[0].endMs, 5800);
    assert.equal(duetCues[1].endMs, 5800);

    // repeatJumpTarget should loop at audio duration when line/word endMs extends past audio duration
    const pickLineMatch = scriptCode.match(/function pickLineAt\([\s\S]*?\n\}/);
    const repeatMatch = scriptCode.match(/function repeatJumpTarget\([\s\S]*?\n\}/);
    assert.ok(pickLineMatch && repeatMatch);
    const loopSandbox = {
        Math,
        lines: [{ id: 1, startMs: 3000, endMs: 9000, words: [{ id: 1, startMs: 5000, endMs: 9000 }] }],
        duration: 6000,
        focusLineId: 1,
        lockedWord: null,
        isRepeat: true,
        isWordRepeat: false,
    };
    vm.createContext(loopSandbox);
    vm.runInContext(pickLineMatch[0] + '\n' + repeatMatch[0], loopSandbox);
    assert.equal(loopSandbox.repeatJumpTarget(5990), 3000, 'Line repeat should loop at audio duration when line.endMs > duration');
    loopSandbox.isRepeat = false;
    loopSandbox.isWordRepeat = true;
    loopSandbox.lockedWord = loopSandbox.lines[0].words[0];
    assert.equal(loopSandbox.repeatJumpTarget(5990), 5000, 'Word repeat should loop at audio duration when word.endMs > duration');

    // Duration tag export includes milliseconds across LRC/ELRC, ASS, VTT, TTML, LyricsFile, and JSON
    const sampleCue = [{ id: 1, startMs: 40, endMs: 1600, text: 'Hello', words: [{ id: 1, text: 'Hello', startMs: 40, endMs: 1600 }] }];
    const durMs = 5842;
    const exportedLrc = p.exportAs(sampleCue, 'lrc_enhanced', durMs, {});
    assert.ok(exportedLrc.includes('[length:00:05.842]'), `Expected millisecond [length] in LRC export, got:\n${exportedLrc}`);
    assert.equal(p.parseMetadata(exportedLrc, 'lrc').durationMs, 5842);

    const exportedAss = p.exportAs(sampleCue, 'ass', durMs, {});
    assert.ok(exportedAss.includes('; Duration: 00:00:05.842'), `Expected millisecond Duration comment in ASS export, got:\n${exportedAss}`);
    assert.equal(p.parseMetadata(exportedAss, 'ass').durationMs, 5842);

    const exportedVtt = p.exportAs(sampleCue, 'vtt', durMs, {});
    assert.ok(exportedVtt.includes('NOTE Duration: 00:00:05.842'));

    const exportedTtml = p.exportAs(sampleCue, 'ttml', durMs, {});
    assert.ok(exportedTtml.includes('dur="00:00:05.842"'));

    const exportedJson = JSON.parse(p.exportAs(sampleCue, 'json', 5842.4, {}));
    assert.equal(exportedJson.metadata.duration_ms, 5842);
});

test('splitLineAtAudioEnd and snapLineToAudioEnd handle overflow words, straddling words, and wordless lines', () => {
    const scriptCode = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
    const splitMatch = scriptCode.match(/function splitLineAtAudioEnd\([\s\S]*?\n\}/);
    const snapMatch = scriptCode.match(/function snapLineToAudioEnd\([\s\S]*?\n\}/);
    assert.ok(splitMatch && snapMatch, 'splitLineAtAudioEnd and snapLineToAudioEnd should exist in script.js');

    const sb = { Math, Number, Array };
    vm.createContext(sb);
    vm.runInContext(splitMatch[0] + '\n' + snapMatch[0], sb);

    // 1) Split a line where a word straddles audio end and another word lies past audio end
    const linesA = [{
        id: 1,
        startMs: 3000,
        endMs: 8500,
        text: 'Hello quiet world',
        words: [
            { id: 1, text: 'Hello', startMs: 3000, endMs: 5000 },
            { id: 2, text: 'quiet', startMs: 5000, endMs: 6500 },
            { id: 3, text: 'world', startMs: 6500, endMs: 8500 },
        ],
    }];
    const resA = sb.splitLineAtAudioEnd(linesA, 1, 6000);
    assert.ok(resA);
    assert.equal(linesA.length, 2);
    assert.equal(linesA[0].startMs, 3000);
    assert.equal(linesA[0].endMs, 6000);
    assert.equal(linesA[0].text, 'Hello quiet');
    assert.equal(linesA[0].words[1].endMs, 6000);
    assert.equal(linesA[1].startMs, 6000);
    assert.equal(linesA[1].endMs, 8500);
    assert.equal(linesA[1].text, 'world');

    // 2) Split a line where the last word overflows past audio end (creates blank overflow tail line)
    const linesB = [{
        id: 1,
        startMs: 3000,
        endMs: 8000,
        text: 'Only end',
        words: [
            { id: 1, text: 'Only', startMs: 3000, endMs: 5000 },
            { id: 2, text: 'end', startMs: 5000, endMs: 8000 },
        ],
    }];
    const resB = sb.splitLineAtAudioEnd(linesB, 1, 6000);
    assert.ok(resB);
    assert.equal(linesB.length, 2);
    assert.equal(linesB[0].endMs, 6000);
    assert.equal(linesB[0].words[1].endMs, 6000);
    assert.equal(linesB[1].startMs, 6000);
    assert.equal(linesB[1].endMs, 8000);
    assert.equal(linesB[1].text, '');

    // 3) Snap a line whose last word extends past audio end (trims cleanly without shifting earlier words)
    const linesC = [{
        id: 1,
        startMs: 3000,
        endMs: 8000,
        text: 'Only end',
        words: [
            { id: 1, text: 'Only', startMs: 3000, endMs: 5000 },
            { id: 2, text: 'end', startMs: 5000, endMs: 8000 },
        ],
    }];
    assert.equal(sb.snapLineToAudioEnd(linesC, 1, 6000), true);
    assert.equal(linesC[0].endMs, 6000);
    assert.equal(linesC[0].words[0].endMs, 5000);
    assert.equal(linesC[0].words[1].endMs, 6000);

    // 4) Snap a line with words starting past audio end (compresses words proportionally into [startMs, audioEndMs])
    const linesD = [{
        id: 1,
        startMs: 3000,
        endMs: 9000,
        text: 'A B C',
        words: [
            { id: 1, text: 'A', startMs: 3000, endMs: 5000 },
            { id: 2, text: 'B', startMs: 5000, endMs: 7000 },
            { id: 3, text: 'C', startMs: 7000, endMs: 9000 },
        ],
    }];
    assert.equal(sb.snapLineToAudioEnd(linesD, 1, 6000), true);
    assert.equal(linesD[0].endMs, 6000);
    assert.equal(linesD[0].words.length, 3);
    assert.ok(linesD[0].words.every(w => w.startMs >= 3000 && w.endMs <= 6000 && w.endMs > w.startMs));
});

test('timeline playback indicator moves in sync with seek bar when resizing word-blocks and lines', () => {
    const code = fs.readFileSync(path.join(ROOT, 'script.js'), 'utf8');
    const extractFn = (name) => {
        const startIdx = code.indexOf(`function ${name}(`);
        assert.ok(startIdx !== -1, `function ${name} should exist in script.js`);
        let depth = 0;
        let inBody = false;
        for (let i = startIdx; i < code.length; i++) {
            const ch = code[i];
            if (ch === '{') { depth++; inBody = true; }
            else if (ch === '}') {
                depth--;
                if (inBody && depth === 0) return code.slice(startIdx, i + 1);
            }
        }
        throw new Error(`Could not find end of function ${name}`);
    };

    const fnSrc = [
        extractFn('posWord'),
        extractFn('bindDrag'),
        extractFn('pickLineAt'),
        extractFn('pickWordAt'),
        extractFn('updateDisplay'),
    ].join('\n\n');

    const makeClassList = () => {
        const set = new Set();
        return {
            add: (...c) => c.forEach(x => set.add(x)),
            remove: (...c) => c.forEach(x => set.delete(x)),
            contains: (c) => set.has(c),
        };
    };

    const docListeners = new Map();
    const winListeners = new Map();
    const addListener = (map, ev, fn) => {
        if (!map.has(ev)) map.set(ev, new Set());
        map.get(ev).add(fn);
    };
    const removeListener = (map, ev, fn) => {
        if (map.has(ev)) map.get(ev).delete(fn);
    };

    const line = {
        id: 1,
        startMs: 1000,
        endMs: 5000,
        text: 'Hello',
        words: [{ id: 10, text: 'Hello', startMs: 1000, endMs: 5000 }],
    };

    const pi = { style: { display: 'none', left: '0%' } };
    const progFill = { style: { width: '0%' } };
    const progKnob = { style: { left: '0%' } };
    const timeDisp = { textContent: '' };
    const timeStartDiv = { textContent: '' };
    const timeEndDiv = { textContent: '' };
    const lh = { onpointerdown: null };
    const rh = { onpointerdown: null };
    const durEl = { textContent: '' };
    const tr = {
        id: 'tc-1',
        classList: makeClassList(),
        querySelector: (sel) => {
            if (sel === '.track-info > div:first-child') return timeStartDiv;
            if (sel === '.track-end-time > div:first-child') return timeEndDiv;
            return null;
        },
    };
    const wordEl = {
        id: 'w-10',
        style: { left: '0%', width: '100%' },
        classList: makeClassList(),
        setPointerCapture: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        closest: (sel) => (sel === '.timeline-track' ? tr : null),
        querySelector: (sel) => {
            if (sel === '.resize-handle.left') return lh;
            if (sel === '.resize-handle.right') return rh;
            if (sel === '.word-duration') return durEl;
            return null;
        },
    };
    const tc = {
        getBoundingClientRect: () => ({ width: 400 }),
    };

    let historyPushed = 0;
    const sandbox = {
        Math,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Set,
        Map,
        performance: { now: () => 0 },
        requestAnimationFrame: (cb) => cb(),
        lines: [line],
        currentTime: 3000, // Seek bar is at 3.0s (50% of [1000, 5000])
        duration: 10000,
        isPlaying: false,
        activeLineId: null,
        focusLineId: null,
        isWordHighlightEnabled: true,
        allowLineOverlap: false,
        timelineWidthScale: 1,
        isTimelineHBarDragging: false,
        activeDragPointers: new Set(),
        manualHScrollUntil: 0,
        lastRenderedActiveId: null,
        lastRenderedPlaying: false,
        audioBuffer: null,
        timeDisp,
        progFill,
        container: null,
        trackEls: { 1: { tr, tc, pi, wordEls: { 10: wordEl } } },
        $: (id) => (id === 'progress-knob' ? progKnob : null),
        fmt: (s) => s.toFixed(2),
        getAudioEndMs: () => 10000,
        updateTrackAudioEndMarker: () => {},
        drawWaveformForLine: () => {},
        pushHistory: () => { historyPushed++; },
        seekMs: () => {},
        togglePlay: () => {},
        document: {
            getElementById: (id) => (id === 'tc-1' ? tr : id === 'w-10' ? wordEl : null),
            addEventListener: (ev, fn) => addListener(docListeners, ev, fn),
            removeEventListener: (ev, fn) => removeListener(docListeners, ev, fn),
        },
        window: {
            addEventListener: (ev, fn) => addListener(winListeners, ev, fn),
            removeEventListener: (ev, fn) => removeListener(winListeners, ev, fn),
        },
    };
    vm.createContext(sandbox);
    vm.runInContext(fnSrc, sandbox, { filename: 'script-drag-indicator.js' });

    const fireDoc = (ev, payload) => {
        for (const fn of [...(docListeners.get(ev) || [])]) fn(payload);
    };

    // Initial state at currentTime = 3000ms inside [1000, 5000] -> 50%
    sandbox.updateDisplay(false);
    assert.equal(pi.style.display, 'block');
    assert.equal(pi.style.left, '50%');
    assert.equal(progFill.style.width, '30%');

    // Bind drag/resize handlers to the word-block
    sandbox.bindDrag(wordEl, line.words[0], line, tc, false, new Map([[line.words[0], wordEl]]));

    // 1) Resize right edge from 5000ms -> 9000ms (+400px on a 400px track of 4000ms span)
    rh.onpointerdown({ button: 0, isPrimary: true, clientX: 400, pointerId: 1, stopPropagation: () => {} });
    fireDoc('pointermove', { clientX: 800 });
    assert.equal(line.endMs, 9000);
    // 3000ms in [1000, 9000] is 25% — indicator must move live during resize
    assert.equal(pi.style.display, 'block');
    assert.equal(pi.style.left, '25%');

    // 2) Shrink right edge down to 2500ms (-250px from start) so currentTime (3000ms) is outside the line
    fireDoc('pointermove', { clientX: 150 });
    assert.equal(line.endMs, 2500);
    assert.equal(pi.style.display, 'none');
    assert.equal(tr.classList.contains('active'), false);

    // 3) Extend right edge back to 5000ms — indicator must reappear at 50%
    fireDoc('pointermove', { clientX: 400 });
    assert.equal(line.endMs, 5000);
    assert.equal(pi.style.display, 'block');
    assert.equal(pi.style.left, '50%');

    fireDoc('pointerup', {});
    assert.equal(historyPushed, 1);
    assert.equal(pi.style.display, 'block');
    assert.equal(pi.style.left, '50%');
});
