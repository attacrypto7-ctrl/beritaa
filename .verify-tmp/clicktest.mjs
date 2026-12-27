const port = Number(process.argv[2]);
const mode = process.argv[3] || 'desktop';

const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
const listeners = new Set();
const net = [];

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
    if (msg.method === 'Network.responseReceived') {
      const r = msg.params.response;
      if (r.url.startsWith('https://kabarloka.vercel.app')) {
        net.push({ url: r.url, status: r.status, type: msg.params.type, mime: r.mimeType, t: Date.now() });
      }
    }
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ev(expression) {
  const r = await s('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('EVAL: ' + JSON.stringify(r.exceptionDetails));
  return r.result.value;
}

async function waitFor(expression, timeout = 30000, interval = 100) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await ev(expression)) return Date.now() - start;
    } catch {}
    await sleep(interval);
  }
  throw new Error('waitFor timeout: ' + expression);
}

await s('Page.enable');
await s('Runtime.enable');
await s('Network.enable');
await s('Page.bringToFront').catch(() => {});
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
await waitFor(`document.querySelectorAll('a[href^="/artikel/"]').length >= 1 && !document.querySelector('[aria-busy="true"]')`, 30000);
await sleep(500);
const links = await ev(`JSON.stringify([...new Set([...document.querySelectorAll('a[href^="/artikel/"]')].map(a => a.getAttribute('href')))])`);
const href = JSON.parse(links)[0];
console.log('picked', href, 'width', await ev('innerWidth'));

// Pick a clickable anchor instance
const pickExpr = `(() => {
  const href = ${JSON.stringify(href)};
  const anchors = [...document.querySelectorAll('a[href]')].filter(a => a.getAttribute('href') === href);
  for (const a of anchors) {
    const r = a.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    a.scrollIntoView({block:'center', inline:'center', behavior:'instant'});
    const rr = a.getBoundingClientRect();
    const cx = rr.left + rr.width / 2, cy = rr.top + rr.height / 2;
    const top = document.elementFromPoint(cx, cy);
    if (top && (top === a || a.contains(top))) {
      return JSON.stringify({ok:true, cx, cy, count:anchors.length, topTag:top.tagName});
    }
    console.log('candidate covered', JSON.stringify({idx: anchors.indexOf(a), rect:{x:rr.x,y:rr.y,w:rr.width,h:rr.height}, top: top ? top.tagName + '.' + top.className : null}));
  }
  return JSON.stringify({ok:false, count:anchors.length, diag: anchors.map(a => { const r=a.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height,cls:a.className,ti:a.getAttribute('tabindex')}; })});
})()`;
const pick = JSON.parse(await ev(pickExpr));
console.log('pick', pick);
if (!pick.ok) throw new Error('no clickable anchor');
await sleep(100);
net.length = 0;
const t0 = Date.now();
if (mode === 'android') {
  await s('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pick.cx, y: pick.cy, id: 1, radiusX: 1, radiusY: 1, force: 1 }] });
  await sleep(60);
  await s('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
} else {
  await s('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pick.cx, y: pick.cy });
  await s('Input.dispatchMouseEvent', { type: 'mousePressed', x: pick.cx, y: pick.cy, button: 'left', clickCount: 1 });
  await sleep(50);
  await s('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pick.cx, y: pick.cy, button: 'left', clickCount: 1 });
}
await sleep(1000);
console.log('after click 1s', await ev(`JSON.stringify({href:location.href,scrollY,active:document.activeElement?.tagName})`));
const navMs = await waitFor(`location.pathname === ${JSON.stringify(href)}`, 15000, 80);
console.log('navMs', navMs, 'total', Date.now() - t0);
const settleMs = await waitFor(`!!document.querySelector('h1') && !document.querySelector('[aria-busy="true"]')`, 20000, 100);
await sleep(400);
console.log('settleMs', settleMs);
console.log('state', await ev(`JSON.stringify({href:location.href,h1:document.querySelector('h1')?.innerText,body404:document.body.innerText.includes('This page could not be found'),robots:document.querySelector('meta[name=robots]')?.content,title:document.title,article:!!document.querySelector('article')})`));
console.log('net', JSON.stringify(net));
const back0 = Date.now();
await ev(`history.back()`);
await waitFor(`location.pathname === '/'`, 15000, 80);
const backMs = Date.now() - back0;
await waitFor(`document.querySelectorAll('a[href^="/artikel/"]').length >= 1 && !document.querySelector('[aria-busy="true"]')`, 15000, 100);
console.log('backMs', backMs, 'backState', await ev(`JSON.stringify({href:location.href,h1:document.querySelector('h1')?.innerText,links:document.querySelectorAll('a[href^="/artikel/"]').length})`));
await send('Target.closeTarget', { targetId });
ws.close();
