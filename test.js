const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const start = html.indexOf('/* MATCHER-START */');
const end = html.indexOf('/* MATCHER-END */');
assert.ok(start >= 0 && end > start, 'matching engine is embedded in index.html');
const mod = { exports: {} };
vm.runInNewContext(html.slice(start, end), { module: mod });
const M = mod.exports;
const plain = x => Array.from(x);

const SAMPLE = JSON.parse(html.match(/const SAMPLE = (.*);/)[1]);

function after(text, phrase) {
  const norm = plain(M.normalize(text));
  const p = plain(M.normalize(phrase));
  for (let i = 0; i <= norm.length - p.length; i++) {
    if (p.every((w, j) => norm[i + j] === w)) return i + p.length;
  }
  throw new Error('Phrase not found: ' + phrase);
}

test('loads the PG County sample script', () => {
  assert.match(SAMPLE, /^Prices didn't crash in Prince George's County\./);
  assert.match(SAMPLE, /slash valuation\.$/);
});

test('normalizes case, punctuation, numbers, and web addresses', () => {
  assert.deepEqual(plain(M.normalize("PRICES didn’t crash!")), ['prices','didnt','crash']);
  assert.deepEqual(plain(M.normalize('33%')), plain(M.normalize('thirty-three percent')));
  assert.deepEqual(plain(M.normalize('2.7')), ['two','point','seven']);
  assert.deepEqual(plain(M.normalize('$430,000')), plain(M.normalize('four hundred and thirty thousand dollars')));
  assert.deepEqual(plain(M.normalize('timothycampbell.netlify.app/valuation')),
    ['timothycampbell','dot','netlify','dot','app','slash','valuation']);
});

test('normal reading advances word by word to the end', () => {
  const m = M.createMatcher(SAMPLE);
  let i = 0;
  for (const w of M.normalize(SAMPLE)) {
    m.feed([w]);
    i++;
    assert.equal(m.position, i, 'word: ' + w);
  }
  assert.equal(m.position, m.length);
});

test('recognizes digits spoken for numbers written as words', () => {
  const m = M.createMatcher(SAMPLE);
  const spoken = SAMPLE
    .replace('four hundred thirty thousand dollars', '$430,000')
    .replace('thirty-three percent', '33%')
    .replace('two point seven', '2.7')
    .replace('three point eight', '3.8');
  m.feed(spoken);
  assert.equal(m.position, m.length);
});

test('a pause leaves the position unchanged and reading resumes', () => {
  const m = M.createMatcher(SAMPLE);
  m.feed("Prices didn't crash");
  const p = m.position;
  assert.equal(p, 3);
  m.feed('');
  m.feed([]);
  assert.equal(m.position, p);
  m.feed("in Prince George's County.");
  assert.equal(m.position, after(SAMPLE, "Prince George's County"));
});

test('skips a sentence and re-finds the reader ahead', () => {
  const m = M.createMatcher(SAMPLE);
  m.feed("Prices didn't crash in Prince George's County. Here's what did change.");
  const before = m.position;
  m.feed('The median sold price');
  assert.ok(m.position > before);
  assert.equal(m.position, after(SAMPLE, 'The median sold price'));
  m.feed('just under four hundred thirty thousand dollars');
  assert.equal(m.position, after(SAMPLE, 'four hundred thirty thousand dollars'));
});

test('recovers from a longer skip within forty words', () => {
  const m = M.createMatcher(SAMPLE);
  const target = 'unchanged from last November.';
  assert.ok(after(SAMPLE, target) <= 45);
  m.feed(target);
  assert.equal(m.position, after(SAMPLE, target));
});

test('tolerates a small misheard or missed word', () => {
  const m = M.createMatcher(SAMPLE);
  m.feed('Prices didnt cras in Prince Georges County');
  assert.equal(m.position, after(SAMPLE, "Prince George's County"));
  const m2 = M.createMatcher("I'm Timothy Campbell with eXp Realty.");
  m2.feed("I'm Campbell with eXp Realty");
  assert.equal(m2.position, m2.length);
});

test('stumbles and repeats do not move backward', () => {
  const m = M.createMatcher(SAMPLE);
  m.feed("Prices didn't didn't crash crash in Prince George's County.");
  const p = after(SAMPLE, "Prince George's County");
  assert.equal(m.position, p);
  for (const w of ["Prices", "didn't", "crash", "in", "Prince", "George's", "County."]) {
    const before = m.position;
    m.feed(w);
    assert.ok(m.position >= before);
    assert.equal(m.position, p);
  }
  m.feed("Here's what did change.");
  assert.equal(m.position, after(SAMPLE, "Here's what did change"));
});

test('noise does not move the script', () => {
  const m = M.createMatcher(SAMPLE);
  m.feed("Prices didn't crash");
  const p = m.position;
  for (const noise of ['banana', 'um', 'uh', 'xylophone', 'traffic outside', 'the', 'hello', 'orange']) {
    m.feed(noise);
    assert.equal(m.position, p, 'noise: ' + noise);
  }
});

test('does not jump to a phrase beyond the wider window', () => {
  const filler = Array.from({length: 70}, (_, i) => 'filler' + String.fromCharCode(97 + i % 26) + String.fromCharCode(97 + Math.floor(i / 26))).join(' ');
  const m = M.createMatcher('Opening words here. ' + filler + ' purple elephants dance tonight.');
  m.feed('purple elephants dance tonight');
  assert.equal(m.position, 0);
});

test('manual positioning can return to an earlier word', () => {
  const m = M.createMatcher(SAMPLE);
  m.feed("Prices didn't crash");
  m.setPosition(0);
  assert.equal(m.position, 0);
});

test('Markdown loading extracts the teleprompter section', () => {
  const md = '# Title\n\nInternal notes.\n\n## Teleprompter text\nHello **Maryland**.\n\n## CTA\nOther text.';
  assert.equal(M.markdownToText(md, 'script.md'), 'Hello Maryland.');
  assert.equal(M.markdownToText('Plain text.', 'script.txt'), 'Plain text.');
});

test('page is self-contained', () => {
  assert.equal((html.match(/<script\b/g) || []).length, 2);
  assert.doesNotMatch(html, /<(?:script|link|img|iframe)\b[^>]*\b(?:src|href)=["']https?:/i);
  assert.doesNotMatch(html, /XMLHttpRequest|@import|url\(\s*["']?https?:/i);
  // Same-origin library fetches only: every fetch() must target a relative scripts/ path.
  const fetches = html.match(/\bfetch\s*\([^\n]*/g) || [];
  assert.ok(fetches.length > 0);
  for (const f of fetches) assert.match(f, /^fetch\((?:'scripts\/index\.json'|'scripts\/' \+ encodeURIComponent\(item\.file\)), \{ cache: 'no-store'/);
  assert.match(html, /connect-src 'self';/);
});
