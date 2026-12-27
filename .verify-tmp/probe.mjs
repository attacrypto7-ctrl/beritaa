// Minimal CDP probe: attach to a fresh target in a running agent-browser Chrome.
const port = Number(process.argv[2] || 57900);
const mode = process.argv[3] || 'desktop';

const list = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(list.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
const listeners = new Set();

ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id) {
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  } else {
    for (const fn of listeners) fn(msg);
  }
});

function send(method, params = {}, sessionId) {
  const id = nextId++;
  const payload = { id, method, params };
  if (sessionId) payload.sessionId = sessionId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify(payload));
  });
}

await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve, { once: true });
  ws.addEventListener('error', reject, { once: true });
});

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const s = (method, params = {}) => send(method, params, sessionId);

await s('Page.enable');
await s('Runtime.enable');
await s('Network.enable');
if (mode === 'android') {
  await s('Emulation.setDeviceMetricsOverride', {
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    screenWidth: 412,
    screenHeight: 915,
  });
  await s('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await s('Network.setUserAgentOverride', {
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    platform: 'Linux armv8l',
  });
} else {
  await s('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
    screenWidth: 1440,
    screenHeight: 900,
  });
}

const loaded = new Promise((resolve) => {
  const fn = (msg) => {
    if (msg.method === 'Page.loadEventFired' && msg.sessionId === sessionId) {
      listeners.delete(fn);
      resolve();
    }
  };
  listeners.add(fn);
});
await s('Page.navigate', { url: 'https://kabarloka.vercel.app/' });
await loaded;
await new Promise((r) => setTimeout(r, 2500));
const res = await s('Runtime.evaluate', {
  expression: `JSON.stringify({
    href: location.href,
    title: document.title,
    w: innerWidth, h: innerHeight, dpr: devicePixelRatio,
    touch: navigator.maxTouchPoints,
    ua: navigator.userAgent,
    links: new Set([...document.querySelectorAll('a[href^="/artikel/"]')].map(a => a.getAttribute('href'))).size,
    mobileNav: !!document.querySelector('[aria-label*="menu" i], button[aria-label*="Menu" i]')
  })`,
  returnByValue: true,
});
console.log(mode, 'RESULT', res.result.value);
await send('Target.closeTarget', { targetId });
ws.close();
