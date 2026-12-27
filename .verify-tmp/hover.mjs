const port = Number(process.argv[2] || 57900);
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('chrome://'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } });
await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }); });
function send(method, params = {}) { const id = nextId++; return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function ev(expression) { const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails)); return r.result.value; }
await send('Runtime.enable');
await send('Page.enable');

const info = JSON.parse(await ev(`(() => {
  window.scrollTo(0, 0);
  const a = [...document.querySelectorAll('a[href^="/artikel/"]')].find(a => a.className.includes('flex h-full'));
  a.scrollIntoView({block:'center', behavior:'instant'});
  const r = a.getBoundingClientRect();
  const cx = r.left + r.width/2, cy = r.top + r.height/2;
  const top = document.elementFromPoint(cx, cy);
  return JSON.stringify({href:a.getAttribute('href'), cx, cy, sy:scrollY, top: top ? top.tagName + '|' + top.className + '|inA=' + !!top.closest('a') : null});
})()`));
console.log('before move', info);
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.cx, y: info.cy });
await sleep(200);
console.log('after move', await ev(`(() => { const top = document.elementFromPoint(${info.cx}, ${info.cy}); return JSON.stringify({sy:scrollY, top: top ? top.tagName + '|' + top.className + '|inA=' + !!top.closest('a') + '|html=' + top.outerHTML.slice(0,300) : null}); })()`));
await ev(`window.__ev=[]; ['pointerover','pointerenter','pointermove','pointerdown','mousedown','click'].forEach(t=>document.addEventListener(t,e=>window.__ev.push({t,target:e.target.tagName,cls:String(e.target.className).slice(0,120),closestA:e.target.closest?.('a')?.getAttribute('href')||null}),true)); 1`);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.cx, y: info.cy, button: 'left', buttons: 1, clickCount: 1 });
await sleep(50);
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.cx, y: info.cy, button: 'left', buttons: 0, clickCount: 1 });
await sleep(800);
console.log('after click', await ev(`JSON.stringify({ev:window.__ev, href:location.href})`));
ws.close();
