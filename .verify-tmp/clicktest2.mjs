const port = Number(process.argv[2]);
const mode = process.argv[3] || 'desktop';

const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('chrome://'));
if (!page) throw new Error('no page target');
console.log('target', page.id, page.url, page.webSocketDebuggerUrl);
const ws = new WebSocket(page.webSocketDebuggerUrl);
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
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

await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
if (mode === 'android') {
  await send('Emulation.setDeviceMetricsOverride', {
    width: 412,
    height: 915,
    deviceScaleFactor: 2.625,
    mobile: true,
    screenWidth: 412,
    screenHeight: 915,
  });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await send('Network.setUserAgentOverride', {
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    platform: 'Linux armv8l',
  });
} else {
  await send('Emulation.setDeviceMetricsOverride', {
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
    if (msg.method === 'Page.loadEventFired') {
      listeners.delete(fn);
      resolve();
    }
  };
  listeners.add(fn);
});
await send('Page.navigate', { url: 'https://kabarloka.vercel.app/' });
await loaded;
await waitFor(`document.querySelectorAll('a[href^="/artikel/"]').length >= 1 && !document.querySelector('[aria-busy="true"]')`, 30000);
await sleep(500);
const links = await ev(`JSON.stringify([...new Set([...document.querySelectorAll('a[href^="/artikel/"]')].map(a => a.getAttribute('href')))])`);
const href = JSON.parse(links)[0];
console.log('picked', href, 'width', await ev('innerWidth'), 'focus', await ev('document.hasFocus()'));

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
      return JSON.stringify({ok:true, cx, cy, count:anchors.length, topTag:top.tagName, cls:a.className, idx:anchors.indexOf(a), sy:scrollY});
    }
  }
  return JSON.stringify({ok:false, count:anchors.length});
})()`;
const pick = JSON.parse(await ev(pickExpr));
console.log('pick', pick);
if (!pick.ok) throw new Error('no clickable anchor');
await sleep(150);
console.log('preclick', await ev(`JSON.stringify({sy:scrollY, top:document.elementFromPoint(${pick.cx},${pick.cy})?.tagName, topCls:document.elementFromPoint(${pick.cx},${pick.cy})?.className, inAnchor: (() => { const el=document.elementFromPoint(${pick.cx},${pick.cy}); const a=el?.closest('a'); return a ? {href:a.getAttribute('href'), text:a.innerText.slice(0,40)} : null; })(), w:innerWidth, h:innerHeight})`));
await ev(`window.__ev=[]; ['pointerdown','mousedown','mouseup','click','touchstart','touchend'].forEach(t=>document.addEventListener(t,e=>window.__ev.push({t,trusted:e.isTrusted,target:e.target.tagName,x:e.clientX||e.touches?.[0]?.clientX,y:e.clientY||e.touches?.[0]?.clientY,closestA:e.target.closest?.('a')?.getAttribute('href')||null}),true)); 1`);
net.length = 0;
const t0 = Date.now();
if (mode === 'android') {
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pick.cx, y: pick.cy, id: 1, radiusX: 1, radiusY: 1, force: 1 }] });
  await sleep(60);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
} else {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pick.cx, y: pick.cy });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pick.cx, y: pick.cy, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(50);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pick.cx, y: pick.cy, button: 'left', buttons: 0, clickCount: 1 });
}
await sleep(300);
console.log('after click 300ms', await ev(`JSON.stringify({href:location.href,ev:window.__ev})`));
await sleep(700);
console.log('after click 1s', await ev(`JSON.stringify({href:location.href,focus:document.hasFocus(),active:document.activeElement?.tagName,ev:window.__ev})`));
try {
  const navMs = await waitFor(`location.pathname === ${JSON.stringify(href)}`, 8000, 80);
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
} catch (e) {
  console.log('ERR', e.message, 'url', await ev('location.href'));
}
ws.close();
