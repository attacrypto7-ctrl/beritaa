// Retest 404 URLs on Android emulation by opening them directly.
const port = Number(process.argv[2] || 59578);
const argUrls = process.argv.slice(3);
const urls = (argUrls.length
  ? argUrls
  : [
      '/artikel/durian-ri-bisa-diekspor-utuh-ke-china-c632110f',
      '/artikel/danantara-beri-jaminan-utang-bank-adhi-rp-1-t-20d6dace',
    ]
).map((p) => (p.startsWith('http') ? p : 'https://kabarloka.vercel.app' + p));
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('chrome://'));
if (!page) throw new Error('no page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
let docs = [];
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id) {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    return;
  }
  if (msg.method === 'Network.responseReceived' && msg.params.type === 'Document') {
    docs.push({ url: msg.params.response.url, status: msg.params.response.status });
  }
});
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});
function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300));
  return r.result?.value;
}
async function waitFor(expr, timeout, interval = 100) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await ev(expr)) return true;
    } catch {}
    await sleep(interval);
  }
  return false;
}
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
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
const out = [];
for (const url of urls) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    docs = [];
    await send('Page.navigate', { url }).catch(() => {});
    await waitFor(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`, 25000);
    await waitFor(
      `!document.querySelector('[aria-busy="true"]') && (
        !!document.querySelector('article') ||
        [...document.querySelectorAll('h1')].some(h => h.innerText.trim() === '404') ||
        (document.body.innerText || '').includes('This page could not be found')
      )`,
      20000,
    );
    await sleep(700);
    const raw = await ev(`JSON.stringify((() => {
      const h1s = [...document.querySelectorAll('h1')].map(h => (h.innerText || '').trim()).filter(Boolean);
      const body = document.body ? (document.body.innerText || '') : '';
      return {
        h1: h1s[0] || null,
        body404: body.includes('This page could not be found'),
        article: !!document.querySelector('article'),
        robots: document.querySelector('meta[name="robots"]')?.getAttribute('content') || '',
        title: document.title,
        path: location.pathname,
        viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, touch: navigator.maxTouchPoints },
      };
    })())`);
    const d = JSON.parse(raw);
    const doc = docs.filter((x) => { try { return new URL(x.url).pathname === new URL(url).pathname; } catch { return false; } }).slice(-1)[0] || null;
    const verdict = d.h1 === '404' || d.body404 || !d.article ? 'GAGAL_404' : 'LULUS';
    out.push({ url, attempt, verdict, docStatus: doc?.status ?? null, ...d });
    console.log(JSON.stringify({ attempt, url: d.path, verdict, status: doc?.status ?? null, h1: d.h1, article: d.article, robots: d.robots, title: d.title, viewport: d.viewport }));
    await sleep(800);
  }
}
ws.close();
