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
