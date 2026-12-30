const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { spawn } = require('node:child_process');

const chromePath = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const screenshotDir = process.env.SCREENSHOT_DIR || '';
const delay = ms => new Promise(r => setTimeout(r, ms));
const root = process.env.SITE_DIR || __dirname;
const base = process.env.SITE_URL || '';

async function main() {
  let server = null, url = base;
  if (!base) {
    const types = { '.html': 'text/html; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8' };
    server = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = path.join(root, p);
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('nope'); return; }
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      res.end(fs.readFileSync(file));
    });
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    url = 'http://127.0.0.1:' + server.address().port + '/';
  }
  const manifest = base ? await (await fetch(new URL('scripts/index.json', url))).json()
    : JSON.parse(fs.readFileSync(path.join(root, 'scripts/index.json'), 'utf8'));
  const textOf = async item => base ? (await (await fetch(new URL('scripts/' + item.file, url))).text()).trim()
    : fs.readFileSync(path.join(root, 'scripts', item.file), 'utf8').trim();
  const norm = t => t.replace(/\s+/g, ' ').trim();

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'teleprompter-lib-'));
  const chrome = spawn(chromePath, [
    '--headless=new','--no-sandbox','--disable-gpu','--disable-dev-shm-usage',
    '--no-first-run','--no-default-browser-check','--remote-debugging-port=0',
    '--user-data-dir='+profile,'--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required','about:blank'
  ], {stdio:'ignore'});
  let ws;
  try {
    let port;
    for (let i = 0; i < 100; i++) {
      try { port = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]; if (port) break; } catch (_) {}
      await delay(100);
    }
    assert.ok(port, 'Chrome started');
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json')).json();
    ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let id = 0;
    const pending = new Map(), errors = [], external = [], requests = [];
    const origin = new URL(url).origin;
    ws.onmessage = e => {
      const msg = JSON.parse(e.data);
      if (msg.id && pending.has(msg.id)) {
        const p = pending.get(msg.id); pending.delete(msg.id);
        if (msg.error) p.reject(new Error(JSON.stringify(msg.error))); else p.resolve(msg.result);
      }
      if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') errors.push(JSON.stringify(msg.params.args));
      if (msg.method === 'Network.requestWillBeSent') {
        const u = msg.params.request.url;
        requests.push(u);
        if (!u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:') && u !== 'about:blank') external.push(u);
      }
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const n = ++id; pending.set(n, { resolve, reject }); ws.send(JSON.stringify({ id: n, method, params }));
    });
    const ev = async expression => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const wait = async (expression, label = expression) => {
      for (let i = 0; i < 80; i++) { if (await ev(expression)) return; await delay(100); }
      throw new Error('Timed out: ' + label + ' ' + JSON.stringify({ errors, external }));
    };
    const click = selector => ev('document.querySelector(' + JSON.stringify(selector) + ').click()');
    const scriptText = () => ev("[...document.querySelectorAll('#script p')].map(p=>p.textContent).join(' ')");
    async function shot(name) {
      if (!screenshotDir) return;
      fs.mkdirSync(screenshotDir, { recursive: true });
      const r = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(screenshotDir, name + '.png'), Buffer.from(r.data, 'base64'));
    }
    async function open(query = '', { clear = false } = {}) {
      await send('Page.navigate', { url: 'about:blank' });
      if (clear) { await send('Page.navigate', { url }); await wait("location.href.startsWith('http') && document.readyState==='complete'"); await ev("localStorage.clear()"); }
      await send('Page.navigate', { url: url + query });
      await wait("location.href.startsWith('http') && document.readyState==='complete' && !!document.querySelector('#script .w')");
      await delay(700);
    }
    const cameraOk = () => ev("(()=>{const v=document.querySelector('#video');return !!v.srcObject && v.videoWidth>0;})()");

    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await send('Browser.grantPermissions', { origin, permissions: ['videoCapture', 'audioCapture'] });

    assert.ok(manifest.length >= 4, 'manifest has seeded scripts');

    // 1. First open, nothing picked: newest script shown.
    await open('', { clear: true });
    const newest = manifest[0];
    assert.equal(norm(await scriptText()), norm(await textOf(newest)), 'first open shows newest');
    assert.ok(await cameraOk(), 'fake camera running');
    const tb = await ev("(()=>{const b=document.querySelector('#scriptsBtn').getBoundingClientRect();return {l:b.left,r:b.right,w:b.width,vw:innerWidth,sw:document.documentElement.scrollWidth}})()");
    assert.ok(tb.l >= 0 && tb.r <= tb.vw && tb.sw <= tb.vw, 'Scripts button fits: ' + JSON.stringify(tb));
    await shot('lib-1-first-open-newest');
    console.log('PASS first open shows newest:', newest.id);

    // 2. Scripts panel lists titles newest first.
    await click('#scriptsBtn');
    await wait("document.querySelector('#library').open && document.querySelectorAll('#libraryList button').length>0");
    const titles = await ev("[...document.querySelectorAll('#libraryList .libTitle')].map(e=>e.textContent)");
    assert.deepEqual(titles, manifest.map(m => m.title));
    await shot('lib-2-scripts-panel');
    console.log('PASS panel lists', titles.length, 'titles newest first');

    // 3. Move forward, then tap another script: loads and resets to top.
    await click('#libraryCloseBtn');
    await ev("document.querySelectorAll('#script .w')[12].click()");
    const moved = await ev("document.querySelector('.current').dataset.index");
    assert.ok(Number(moved) > 0, 'moved forward');
    await click('#scriptsBtn');
    await wait("document.querySelector('#library').open");
    const second = manifest[1];
    await ev("document.querySelector('#libraryList button[data-id=" + JSON.stringify(second.id) + "]').click()");
    await wait("!document.querySelector('#library').open");
    await delay(300);
    assert.equal(norm(await scriptText()), norm(await textOf(second)), 'tapped script loaded');
    assert.equal(await ev("document.querySelector('.current').dataset.index"), '0', 'reset to top');
    assert.equal(await ev("new URLSearchParams(location.search).get('s')"), second.id, 'URL updated to ?s=');
    await shot('lib-3-picked-second');
    console.log('PASS tap loads', second.id, 'and resets to top');

    // 4. Reload without param keeps the picked script.
    await open('');
    assert.equal(norm(await scriptText()), norm(await textOf(second)), 'picked script persists');
    console.log('PASS picked script persists on reload');

    // 5. ?s=<id> opens that script directly.
    const third = manifest[2];
    await open('?s=' + encodeURIComponent(third.id));
    assert.equal(norm(await scriptText()), norm(await textOf(third)), '?s opens script');
    await shot('lib-4-url-param');
    console.log('PASS ?s=' + third.id + ' opens directly');

    // 6. Paste/save still works and is kept on reload.
    await click('#toggleBtn');
    await click('#editBtn');
    await ev("document.querySelector('#editorText').value = 'My own pasted script for testing.\\n\\nSecond line here.'");
    await click('#saveBtn');
    await delay(200);
    assert.match(await scriptText(), /My own pasted script/);
    await open('');
    assert.match(await scriptText(), /My own pasted script/, 'custom script kept');
    await click('#scriptsBtn');
    await wait("document.querySelector('#library').open && document.querySelectorAll('#libraryList button').length>0");
    await ev("document.querySelector('#libraryList button[data-id=" + JSON.stringify(newest.id) + "]').click()");
    await wait("!document.querySelector('#library').open");
    await delay(300);
    assert.equal(norm(await scriptText()), norm(await textOf(newest)), 'library pick replaces custom');
    console.log('PASS paste/save works, custom kept on reload, library pick still works');

    // 7. Offline: manifest fetch fails -> saved script stays.
    await send('Network.setBlockedURLs', { urls: ['*/scripts/*'] });
    await open('');
    assert.equal(norm(await scriptText()), norm(await textOf(newest)), 'offline keeps saved script');
    await click('#scriptsBtn');
    await wait("document.querySelector('#library').open");
    await delay(500);
    console.log('OFFLINE panel status:', await ev("document.querySelector('#libraryStatus').textContent"));
    await send('Network.setBlockedURLs', { urls: [] });
    console.log('PASS offline falls back to saved script');

    const cspErrors = errors.filter(e => !/Failed to load resource|net::ERR_INTERNET_DISCONNECTED|ERR_FAILED/.test(e));
    assert.deepEqual(cspErrors, [], 'no page errors');
    assert.deepEqual(external, [], 'no external requests');
    console.log('Library requests seen:', [...new Set(requests.filter(u => u.includes('/scripts/')))].join(', '));
    console.log('PASS no page errors or external requests');
  } finally {
    try { ws && ws.close(); } catch (_) {}
    chrome.kill();
    if (server) server.close();
  }
}
main().catch(e => { console.error(e); process.exit(1); });
