const port = Number(process.argv[2]);
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('chrome://'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id) {
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  }
});
await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
function send(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
}
await send('Runtime.enable');
await send('Page.enable');

const info = JSON.parse(await ev(`(() => {
  window.__ev = [];
  ['pointerdown','mousedown','pointerup','mouseup','click','touchstart','touchend'].forEach(t => document.addEventListener(t, e => window.__ev.push({t, trusted:e.isTrusted, target:e.target.tagName, x:e.clientX||e.touches?.[0]?.clientX, y:e.clientY||e.touches?.[0]?.clientY, def:e.defaultPrevented}), true));
  const a = [...document.querySelectorAll('a[href^="/artikel/"]')].find(a => { const r=a.getBoundingClientRect(); return r.top > 100 && r.bottom < innerHeight; });
  if (!a) return JSON.stringify({none:true});
  const r = a.getBoundingClientRect();
  window.__a = a;
  return JSON.stringify({href:a.getAttribute('href'), x:r.left+r.width/2, y:r.top+r.height/2, rect:{x:r.x,y:r.y,w:r.width,h:r.height}, top:document.elementFromPoint(r.left+r.width/2, r.top+r.height/2)?.tagName, scrollY, vw:innerWidth, vh:innerHeight});
})()`));
console.log('info', info);
if (info.none) { ws.close(); process.exit(0); }
const x = info.x, y = info.y;
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
await sleep(80);
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
await sleep(500);
console.log('after cdppm', await ev(`JSON.stringify({ev:window.__ev, href:location.href})`));
await ev(`window.__ev = []`);
await ev(`window.__a.click()`);
await sleep(800);
console.log('after js click', await ev(`JSON.stringify({ev:window.__ev, href:location.href, h1:document.querySelector('h1')?.innerText})`));
ws.close();
