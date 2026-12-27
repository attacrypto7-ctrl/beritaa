// KABARLOKA link verification via Chrome DevTools Protocol.
// Usage: node .verify-tmp/verify.mjs <port> <desktop|android> [onlyPathsCsv]
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const port = Number(process.argv[2]);
const mode = process.argv[3] || 'desktop';
const onlyPaths = (process.argv[4] || '').split(',').filter(Boolean);
const BASE = (process.env.KL_BASE_URL || 'https://kabarloka.vercel.app').replace(/\/$/, '');
const runLabel = mode + (process.env.KL_RUN_LABEL ? '-' + process.env.KL_RUN_LABEL : '');
const OUT_DIR = path.resolve('.verify-tmp');
const SHOT_DIR = path.join(OUT_DIR, 'screenshots');
mkdirSync(SHOT_DIR, { recursive: true });
const OUT_FILE = path.join(OUT_DIR, `results-${runLabel}.json`);

const SOURCE_PAGES = [
  { path: '/', label: 'Beranda' },
  { path: '/all-article', label: 'Semua Artikel' },
  { path: '/arsip', label: 'Arsip' },
  { path: '/nasional', label: 'Nasional' },
  { path: '/internasional', label: 'Internasional' },
  { path: '/ekonomi', label: 'Ekonomi' },
  { path: '/olahraga', label: 'Olahraga' },
  { path: '/teknologi', label: 'Teknologi' },
  { path: '/hiburan', label: 'Hiburan' },
  { path: '/hukum', label: 'Hukum' },
  { path: '/gaya-hidup', label: 'Gaya Hidup' },
].filter((p) => !onlyPaths.length || onlyPaths.includes(p.path));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => new Date().toISOString();
const log = (...args) => console.log(`[${mode} ${new Date().toISOString().slice(11, 19)}]`, ...args);

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('chrome://'));
if (!page) throw new Error('No page target on port ' + port);
const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
const listeners = new Set();

let inflight = new Map();
let lastNetAt = Date.now();
let clickNet = [];
let responseLog = [];

ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id) {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
    else p.resolve(msg.result);
    return;
  }
  if (msg.method === 'Network.requestWillBeSent') {
    const p = msg.params;
    const u = p.request?.url || '';
    let sameOrigin = false;
    try {
      sameOrigin = new URL(u).origin === BASE;
    } catch {}
    if (sameOrigin && !['Image', 'Font', 'Media'].includes(p.type)) {
      inflight.set(p.requestId, { url: u, type: p.type, ts: Date.now() });
      lastNetAt = Date.now();
    }
  } else if (msg.method === 'Network.loadingFinished' || msg.method === 'Network.loadingFailed') {
    if (inflight.delete(msg.params.requestId)) lastNetAt = Date.now();
  } else if (msg.method === 'Network.responseReceived') {
    const p = msg.params;
    const r = p.response;
    let u = null;
    try {
      u = new URL(r.url);
    } catch {}
    if (u && u.origin === BASE) {
      const entry = {
        url: r.url,
        pathname: u.pathname,
        status: r.status,
        type: p.type,
        mime: r.mimeType,
        ts: Date.now(),
      };
      clickNet.push(entry);
      responseLog.push(entry);
      if (clickNet.length > 300) clickNet = clickNet.slice(-200);
      if (responseLog.length > 2000) responseLog = responseLog.slice(-1000);
      lastNetAt = Date.now();
    }
  }
  for (const fn of listeners) fn(msg);
});

function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

async function ev(expression, awaitPromise = true) {
  const r = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise,
  });
  if (r.exceptionDetails) {
    throw new Error('EVAL: ' + JSON.stringify(r.exceptionDetails).slice(0, 500));
  }
  return r.result?.value;
}

async function waitFor(expression, timeout = 30000, interval = 100) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeout) {
    try {
      if (await ev(expression)) return Date.now() - start;
    } catch (e) {
      lastError = e;
    }
    await sleep(interval);
  }
  throw new Error(`waitFor timeout (${timeout}ms): ${expression}${lastError ? ' | ' + lastError.message : ''}`);
}

async function waitNetworkIdle(idleMs = 600, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (inflight.size === 0 && Date.now() - lastNetAt >= idleMs) return true;
    await sleep(80);
  }
  return false;
}

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
const initScript = `
(() => {
  window.__klClickLog = window.__klClickLog || [];
  if (!window.__klClickHook) {
    window.__klClickHook = true;
    document.addEventListener('click', function (e) {
      try {
        const t = e.target;
        const a = t && t.closest ? t.closest('a') : null;
        let href = null;
        if (a) { try { href = new URL(a.getAttribute('href'), location.href).pathname; } catch (_) {} }
        window.__klClickLog.push({ ts: Date.now(), trusted: e.isTrusted, tag: t ? t.tagName : null, href, x: e.clientX, y: e.clientY });
        if (window.__klClickLog.length > 20) window.__klClickLog.shift();
      } catch (_) {}
    }, true);
  }
})();
`;
await send('Page.addScriptToEvaluateOnNewDocument', { source: initScript }).catch(() => {});

let viewport = null;
if (mode === 'android') {
  await send('Emulation.setDeviceMetricsOverride', {
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    screenWidth: 412,
    screenHeight: 915,
    screenOrientation: { type: 'portraitPrimary', angle: 0 },
  });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Network.setUserAgentOverride', {
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    platform: 'Linux armv8l',
  });
  viewport = { name: 'Android Pixel 7 (emulasi)', width: 412, height: 915, dpr: 2.625, touch: true };
} else {
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1440,
    screenHeight: 900,
  });
  await send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await send('Network.setUserAgentOverride', {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Win32',
  });
  viewport = { name: 'Desktop', width: 1440, height: 900, dpr: 1, touch: false };
}

const state = {
  meta: {
    mode,
    viewport,
    base: BASE,
    startedAt: now(),
    updatedAt: now(),
    sourcePages: SOURCE_PAGES,
  },
  pages: {},
  results: [],
};
for (const p of SOURCE_PAGES) state.pages[p.path] = { label: p.label, hrefs: [], visibleHrefs: [] };

function saveState() {
  state.meta.updatedAt = now();
  writeFileSync(OUT_FILE, JSON.stringify(state, null, 2));
}

async function isListReady(pathname) {
  try {
    return await ev(`(() => {
      if (location.pathname !== ${JSON.stringify(pathname)}) return false;
      if (document.readyState !== 'complete') return false;
      if (document.querySelector('[aria-busy="true"]')) return false;
      return document.querySelectorAll('a[href^="/artikel/"]').length > 0;
    })()`);
  } catch {
    return false;
  }
}

async function waitListReady(pathname) {
  await waitFor(
    `location.pathname === ${JSON.stringify(pathname)} && document.readyState === 'complete'`,
    30000,
    100,
  );
  await waitFor(
    `document.querySelectorAll('a[href^="/artikel/"]').length > 0 && !document.querySelector('[aria-busy="true"]')`,
    30000,
    100,
  );
  await waitNetworkIdle(650, 15000);
  // Let hydration / late DOM updates settle.
  await sleep(450);
  let prev = await ev(`document.querySelectorAll('a[href^="/artikel/"]').length`);
  for (let i = 0; i < 10; i++) {
    await sleep(200);
    const cur = await ev(`document.querySelectorAll('a[href^="/artikel/"]').length`);
    if (cur === prev) break;
    prev = cur;
  }
}

async function navigateTo(pathname) {
  clickNet = [];
  await send('Page.navigate', { url: BASE + pathname }).catch(() => {});
  await waitListReady(pathname);
}

async function goBackTo(pathname) {
  const before = await ev('location.pathname').catch(() => null);
  if (before === pathname) {
    await waitListReady(pathname);
    return 'already';
  }
  await ev('history.back(); 1').catch(() => {});
  try {
    await waitFor(`location.pathname === ${JSON.stringify(pathname)}`, 12000, 80);
    await waitListReady(pathname);
    return 'back';
  } catch {
    await navigateTo(pathname);
    return 'reload';
  }
}

async function extractLinks() {
  const raw = await ev(`JSON.stringify((() => {
    const out = [];
    const seen = new Set();
    for (const a of document.querySelectorAll('a[href]')) {
      let u;
      try { u = new URL(a.getAttribute('href'), location.href); } catch { continue; }
      if (u.origin !== location.origin) continue;
      if (!/^\\/artikel\\/[A-Za-z0-9][A-Za-z0-9_-]{0,159}$/.test(u.pathname)) continue;
      if (seen.has(u.pathname)) continue;
      seen.add(u.pathname);
      const r = a.getBoundingClientRect();
      out.push({
        href: u.pathname,
        title: (a.innerText || a.getAttribute('aria-label') || '').trim().replace(/\\s+/g, ' ').slice(0, 180),
        visible: r.width > 0 && r.height > 0,
      });
    }
    return out;
  })())`);
  return JSON.parse(raw);
}

async function pickTarget(href) {
  const raw = await ev(`JSON.stringify((() => {
    const href = ${JSON.stringify(href)};
    const anchors = [];
    for (const a of document.querySelectorAll('a[href]')) {
      let u;
      try { u = new URL(a.getAttribute('href'), location.href); } catch { continue; }
      if (u.origin === location.origin && u.pathname === href) anchors.push(a);
    }
    const diag = [];
    for (let i = 0; i < anchors.length; i++) {
      const a = anchors[i];
      let hiddenBy = null;
      for (let el = a; el && el !== document.documentElement; el = el.parentElement) {
        if (getComputedStyle(el).display === 'none') { hiddenBy = el.tagName + (el.id ? '#' + el.id : ''); break; }
      }
      if (hiddenBy) {
        diag.push({ i, skip: 'hidden-ancestor', hiddenBy });
        continue;
      }
      const cs = getComputedStyle(a);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.pointerEvents === 'none') {
        diag.push({ i, skip: 'style' });
        continue;
      }
      a.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const rr = a.getBoundingClientRect();
      if (rr.width < 2 || rr.height < 2) {
        diag.push({ i, skip: 'zero' });
        continue;
      }
      const pts = [
        [rr.left + rr.width / 2, rr.top + rr.height / 2],
        [rr.left + Math.min(rr.width * 0.3, 100), rr.top + Math.min(rr.height * 0.35, 70)],
        [rr.left + Math.min(rr.width * 0.7, 220), rr.top + Math.min(rr.height * 0.35, 70)],
        [rr.left + rr.width / 2, rr.top + Math.min(Math.max(14, rr.height * 0.2), rr.height - 4)],
      ];
      for (const [x, y] of pts) {
        if (x < 1 || y < 1 || x > innerWidth - 1 || y > innerHeight - 1) continue;
        const top = document.elementFromPoint(x, y);
        if (top && (top === a || a.contains(top))) {
          return {
            ok: true,
            x: Math.round(x * 100) / 100,
            y: Math.round(y * 100) / 100,
            idx: i,
            anchors: anchors.length,
            topTag: top.tagName,
            scrollY,
            cls: String(a.className).slice(0, 90),
            pagePath: location.pathname,
          };
        }
      }
      diag.push({ i, skip: 'covered' });
    }
    const hiddenOnly = diag.length === anchors.length && diag.every((d) => d.skip === 'hidden-ancestor');
    return { ok: false, anchors: anchors.length, diag, hiddenOnly, pagePath: location.pathname };
  })())`);
  return JSON.parse(raw);
}

async function dispatchClick(x, y) {
  if (mode === 'android') {
    await send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x, y, id: 1, radiusX: 1, radiusY: 1, force: 1 }],
    });
    await sleep(55);
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } else {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await sleep(35);
    await send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      buttons: 1,
      clickCount: 1,
    });
    await sleep(45);
    await send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      buttons: 0,
      clickCount: 1,
    });
  }
}

async function clickArticleLink(href, sourcePath) {
  const attempts = [];
  for (let attempt = 1; attempt <= 4; attempt++) {
    // If an earlier click actually moved us, report success.
    const curPath = await ev('location.pathname').catch(() => null);
    if (curPath === href) return { ok: true, attempts, clickMode: mode === 'android' ? 'touch' : 'mouse' };
    if (curPath !== sourcePath) {
      attempts.push({ attempt, recover: `path=${curPath}` });
      await navigateTo(sourcePath);
    }
    let pick = await pickTarget(href);
    // Di Android, tautan yang hanya ada di mega-menu desktop (display:none) tidak tampil.
    if (!pick.ok && pick.hiddenOnly && mode === 'android') {
      return { ok: false, hiddenOnly: true, attempts: [], clickMode: 'touch' };
    }
    let revealed = null;
    if (!pick.ok && pick.anchors > 0) {
      // Tautan di mega-menu desktop ada di DOM tetapi nonaktif sampai menu dibuka (fokus/hover).
      const rRaw = await ev(`JSON.stringify((() => {
        const href = ${JSON.stringify(href)};
        for (const a of document.querySelectorAll('a[href]')) {
          let u;
          try { u = new URL(a.getAttribute('href'), location.href); } catch (_) { continue; }
          if (u.origin !== location.origin || u.pathname !== href) continue;
          const nav = a.closest('nav');
          if (!nav) continue;
          let w = a;
          while (w.parentElement && w.parentElement !== nav) w = w.parentElement;
          const trigger = w.querySelector('a[aria-controls], button[aria-controls]');
          if (trigger) {
            trigger.focus();
            return { revealed: true, controls: trigger.getAttribute('aria-controls'), label: (trigger.innerText || '').trim() };
          }
        }
        return { revealed: false };
      })())`);
      try { revealed = JSON.parse(rRaw); } catch { revealed = { revealed: false }; }
      if (revealed.revealed) {
        await sleep(320);
        pick = await pickTarget(href);
      }
    }
    if (!pick.ok) {
      attempts.push({ attempt, pick, revealed });
      await sleep(350);
      continue;
    }
    // Re-check the chosen point just before clicking; the feed can re-render.
    await ev('window.__klClickLog = []; 1').catch(() => {});
    await sleep(140);
    const checkRaw = await ev(`JSON.stringify((() => {
      const x = ${pick.x}, y = ${pick.y};
      const el = document.elementFromPoint(x, y);
      const a = el && el.closest ? el.closest('a') : null;
      let href = null;
      if (a) { try { href = new URL(a.getAttribute('href'), location.href).pathname; } catch (_) {} }
      return { ok: href === ${JSON.stringify(href)}, href, tag: el ? el.tagName : null, path: location.pathname, sy: scrollY };
    })())`);
    const check = JSON.parse(checkRaw);
    if (!check.ok || check.path !== sourcePath) {
      attempts.push({ attempt, pick, check, note: 'point-changed' });
      await sleep(200);
      continue;
    }
    clickNet = [];
    const t0 = Date.now();
    await dispatchClick(pick.x, pick.y);

    let navigated = false;
    let earlyMiss = false;
    let lastLog = [];
    for (let t = 0; t < 15000; t += 100) {
      await sleep(100);
      const p = await ev('location.pathname').catch(() => null);
      if (p === href) {
        navigated = true;
        break;
      }
      if (t >= 350 && t < 1500) {
        const logRaw = await ev('JSON.stringify(window.__klClickLog || [])').catch(() => null);
        if (logRaw) {
          lastLog = JSON.parse(logRaw);
          const last = lastLog[lastLog.length - 1];
          if (last && last.href !== href && Date.now() - last.ts < 1500) {
            earlyMiss = true;
            break;
          }
        }
      }
    }
    const ms = Date.now() - t0;
    if (navigated) {
      return { ok: true, attempts: [...attempts, { attempt, pick, check, ms }], clickMode: mode === 'android' ? 'touch' : 'mouse', clickLog: lastLog };
    }
    if (!lastLog.length) {
      const logRaw = await ev('JSON.stringify(window.__klClickLog || [])').catch(() => null);
      if (logRaw) lastLog = JSON.parse(logRaw);
    }
    attempts.push({ attempt, pick, check, ms, earlyMiss, clickLog: lastLog.slice(-3) });
    await sleep(500);
  }
  return { ok: false, attempts, clickMode: mode === 'android' ? 'touch' : 'mouse' };
}

async function waitAndVerifyArticle(href) {
  const tStart = Date.now();
  let bodyAppeared = false;
  let waitError = null;
  try {
    await waitFor(
      `!document.querySelector('[aria-busy="true"]') && (
        !!document.querySelector('article') ||
        [...document.querySelectorAll('h1')].some(h => h.innerText.trim() === '404') ||
        (document.body.innerText || '').includes('This page could not be found')
      )`,
      30000,
      100,
    );
    bodyAppeared = true;
  } catch (e) {
    waitError = e.message;
  }
  // Short settle for metadata / final error boundary.
  await sleep(600);
  const raw = await ev(`JSON.stringify((() => {
    const h1s = [...document.querySelectorAll('h1')].map(h => (h.innerText || '').trim()).filter(Boolean);
    const bodyText = document.body ? (document.body.innerText || '') : '';
    const robotsMeta = document.querySelector('meta[name="robots"]');
    const robots = robotsMeta ? (robotsMeta.getAttribute('content') || '') : '';
    const article = document.querySelector('article');
    const ldTypes = [];
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const j = JSON.parse(s.textContent || '');
        const nodes = Array.isArray(j) ? j : (j['@graph'] || [j]);
        for (const n of nodes) if (n && n['@type']) ldTypes.push(Array.isArray(n['@type']) ? n['@type'].join(',') : n['@type']);
      } catch (_) {}
    }
    return {
      url: location.href,
      path: location.pathname,
      title: document.title,
      h1: h1s[0] || null,
      h1s,
      hasNotFoundText: bodyText.includes('This page could not be found'),
      hasError500: /Application error|Internal Server Error|Terjadi kesalahan/i.test(bodyText),
      robots,
      noindex: /noindex/i.test(robots),
      articlePresent: !!article,
      articleTextLen: article ? (article.innerText || '').trim().length : 0,
      ogType: document.querySelector('meta[property="og:type"]')?.getAttribute('content') || null,
      ldTypes,
      loading: !!document.querySelector('[aria-busy="true"]'),
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, touch: navigator.maxTouchPoints },
      bodyLen: bodyText.length,
    };
  })())`);
  let d;
  try {
    d = JSON.parse(raw);
  } catch (e) {
    d = { url: null, path: null, parseError: String(e), raw: String(raw).slice(0, 300) };
  }

  const relevant = clickNet.filter((r) => {
    if (r.pathname === href) return true;
    return false;
  });
  const docNet = relevant.filter((r) => r.type === 'Document').slice(-1)[0] || null;
  const rscNet = relevant.filter((r) => r.type === 'Fetch' || r.type === 'XHR').slice(-1)[0] || null;
  const httpStatus = docNet ? docNet.status : rscNet ? rscNet.status : null;
  const httpStatusSource = docNet ? 'Document' : rscNet ? rscNet.type : null;

  let verdict = 'LULUS';
  let failureType = null;
  let reason = null;
  const h1Is404 = Array.isArray(d.h1s) && d.h1s.includes('404');
  const hasArticle = !!d.articlePresent && (d.articleTextLen || 0) > 20;
  const is404 = h1Is404 || !!d.hasNotFoundText || (!!d.noindex && !hasArticle);
  if (is404) {
    verdict = 'GAGAL';
    failureType = '404';
    reason = h1Is404 || d.hasNotFoundText
      ? 'Halaman 404 ("This page could not be found")'
      : 'Halaman noindex tanpa konten artikel (404 semu)';
  } else if (d.path !== href) {
    verdict = 'GAGAL';
    failureType = 'url';
    reason = `URL tidak sesuai (${d.path})`;
  } else if (!hasArticle) {
    verdict = 'GAGAL';
    failureType = 'konten';
    reason = waitError ? `Konten artikel tidak muncul: ${waitError.slice(0, 180)}` : 'Konten artikel tidak tampil';
  } else if (!Array.isArray(d.ldTypes) || !d.ldTypes.includes('NewsArticle')) {
    verdict = 'GAGAL';
    failureType = 'konten';
    reason = 'Data terstruktur NewsArticle tidak ditemukan';
  } else if (d.hasError500) {
    verdict = 'GAGAL';
    failureType = 'error';
    reason = 'Pesan error 500 muncul di halaman';
  }

  return {
    verdict,
    failureType,
    reason,
    bodyAppeared,
    waitError: waitError ? waitError.slice(0, 300) : null,
    httpStatus,
    httpStatusSource,
    network: relevant.slice(-6).map((r) => ({ status: r.status, type: r.type, url: r.url })),
    page: d,
    timingMs: Date.now() - tStart,
  };
}

async function captureFailure(href) {
  try {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    const fname = `${runLabel}-fail-${Date.now()}-${href.split('/').pop().slice(-12)}.png`;
    writeFileSync(path.join(SHOT_DIR, fname), Buffer.from(shot.data, 'base64'));
    return fname;
  } catch {
    return null;
  }
}

async function ensureOnSource(sourcePath) {
  const cur = await ev('location.pathname').catch(() => null);
  if (cur !== sourcePath) {
    await navigateTo(sourcePath);
    return 'navigated';
  }
  return 'on-source';
}

const tested = new Map();
const skippedHidden = new Set();
const summary = {
  totalTested: 0,
  passed: 0,
  failed: 0,
  failed404: 0,
  failedOther: 0,
};

saveState();

for (const src of SOURCE_PAGES) {
  log(`PAGE ${src.path} (${src.label}) — mulai`);
  let sourceReady = false;
  for (let navTry = 1; navTry <= 3 && !sourceReady; navTry++) {
    try {
      await navigateTo(src.path);
      sourceReady = true;
    } catch (e) {
      log(`PAGE ${src.path} gagal dimuat (percobaan ${navTry}): ${e.message}`);
      await sleep(1500);
    }
  }
  if (!sourceReady) {
    state.pages[src.path].error = 'Halaman daftar gagal dimuat';
    saveState();
    log(`PAGE ${src.path} DILEWATI — gagal dimuat`);
    continue;
  }

  // First screenshot of first page as viewport evidence.
  if (src.path === SOURCE_PAGES[0].path) {
    try {
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(SHOT_DIR, `${runLabel}-home.png`), Buffer.from(shot.data, 'base64'));
    } catch {}
  }

  const seenOnPage = new Set();
  const skippedOnPage = new Set();
  for (let pass = 0; pass < 3; pass++) {
    let links;
    try {
      links = await extractLinks();
    } catch (e) {
      log(`PAGE ${src.path} extractLinks gagal: ${e.message}`);
      break;
    }
    for (const l of links) {
      if (!seenOnPage.has(l.href)) {
        seenOnPage.add(l.href);
        state.pages[src.path].hrefs.push(l.href);
        if (l.visible) state.pages[src.path].visibleHrefs.push(l.href);
      }
    }
    const fresh = links.filter((l) => !tested.has(l.href) && !skippedOnPage.has(l.href));
    if (!fresh.length) break;
    log(`PAGE ${src.path} pass ${pass + 1}: ${links.length} tautan unik, ${fresh.length} baru diuji`);

    for (const l of fresh) {
      if (tested.has(l.href)) continue;
      const href = l.href;
      const linkStart = Date.now();
      let result;
      try {
        const click = await clickArticleLink(href, src.path);
        if (click.hiddenOnly) {
          skippedOnPage.add(href);
          skippedHidden.add(href);
          state.pages[src.path].hiddenDesktopOnly = state.pages[src.path].hiddenDesktopOnly || [];
          if (!state.pages[src.path].hiddenDesktopOnly.includes(href)) state.pages[src.path].hiddenDesktopOnly.push(href);
          saveState();
          log(`LEWATI (hanya mega-menu desktop, tidak tampil di Android) [${src.path}] ${href}`);
          continue;
        }
        if (!click.ok) {
          result = {
            mode,
            sourcePage: src.path,
            sourceLabel: src.label,
            href,
            fullUrl: BASE + href,
            linkTitle: l.title,
            testedAt: now(),
            verdict: 'GAGAL',
            failureType: 'klik',
            reason: 'Tautan tidak memicu navigasi setelah 4 percobaan klik',
            click,
            timings: { totalMs: Date.now() - linkStart },
          };
        } else {
          const v = await waitAndVerifyArticle(href);
          result = {
            mode,
            sourcePage: src.path,
            sourceLabel: src.label,
            href,
            fullUrl: BASE + href,
            linkTitle: l.title,
            testedAt: now(),
            verdict: v.verdict,
            failureType: v.failureType,
            reason: v.reason,
            httpStatus: v.httpStatus,
            httpStatusSource: v.httpStatusSource,
            clickMode: click.clickMode,
            clickAttempts: click.attempts.length,
            clickTotalMs: click.attempts.reduce((a, x) => a + (x.ms || 0), 0),
            pageUrl: v.page?.url || null,
            pageTitle: v.page?.title || null,
            pageH1: v.page?.h1 || null,
            pageRobots: v.page?.robots || null,
            articlePresent: v.page?.articlePresent || false,
            articleTextLen: v.page?.articleTextLen || 0,
            ldTypes: v.page?.ldTypes || [],
            viewport: v.page?.viewport || null,
            network: v.network,
            bodyAppeared: v.bodyAppeared,
            waitError: v.waitError,
            timings: { totalMs: Date.now() - linkStart },
          };
          if (v.verdict !== 'LULUS') {
            result.screenshot = await captureFailure(href);
          }
          result._backStart = Date.now();
          const backMode = await goBackTo(src.path).catch((e) => {
            result.backError = e.message;
            return 'error';
          });
          result.backMode = backMode;
          result.timings.totalMs = Date.now() - linkStart;
        }
      } catch (e) {
        result = {
          mode,
          sourcePage: src.path,
          sourceLabel: src.label,
          href,
          fullUrl: BASE + href,
          linkTitle: l.title,
          testedAt: now(),
          verdict: 'GAGAL',
          failureType: 'error',
          reason: 'Error saat pengujian: ' + e.message.slice(0, 300),
          timings: { totalMs: Date.now() - linkStart },
        };
        try {
          await ensureOnSource(src.path);
        } catch {}
      }
      delete result._backStart;
      tested.set(href, result);
      state.results.push(result);
      summary.totalTested++;
      if (result.verdict === 'LULUS') summary.passed++;
      else {
        summary.failed++;
        if (result.failureType === '404') summary.failed404++;
        else summary.failedOther++;
      }
      state.meta.summary = { ...summary };
      saveState();
      const icon = result.verdict === 'LULUS' ? 'LULUS' : `GAGAL(${result.failureType})`;
      log(
        `${icon} [${src.path}] ${href} | HTTP=${result.httpStatus ?? '-'} | ${((result.timings?.totalMs || 0) / 1000).toFixed(1)}s | ${result.pageH1 ? result.pageH1.slice(0, 60) : result.reason || ''}`,
      );
    }
  }
  log(`PAGE ${src.path} selesai — total unik diuji=${tested.size}, gagal404=${summary.failed404}, gagalLain=${summary.failedOther}`);
}

state.meta.finishedAt = now();
state.meta.summary = { ...summary };
state.meta.skippedHiddenDesktopOnly = [...skippedHidden].filter((h) => !tested.has(h));
state.meta.allTestedHrefs = [...tested.keys()];
state.meta.failedUrls404 = state.results.filter((r) => r.failureType === '404').map((r) => ({ href: r.href, sourcePage: r.sourcePage, httpStatus: r.httpStatus, pageH1: r.pageH1, screenshot: r.screenshot }));
saveState();
log(`SELESAI ${mode}: diuji=${summary.totalTested}, lulus=${summary.passed}, gagal=${summary.failed} (404=${summary.failed404}, lain=${summary.failedOther}), dilewati-tak-tampil=${state.meta.skippedHiddenDesktopOnly.length}`);
ws.close();
