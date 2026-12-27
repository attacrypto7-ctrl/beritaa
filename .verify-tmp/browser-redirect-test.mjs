const port = Number(process.argv[2] || 57900);
const LOCAL = 'http://localhost:3000';
const urls = [
  { label: 'slug-tak-dikenal+hash', url: `${LOCAL}/artikel/tidak-ada-00000000`, expectPath: '/' },
  { label: 'slug-tak-dikenal', url: `${LOCAL}/artikel/tidak-ada-sama-sekali`, expectPath: '/' },
  { label: 'slug-lama+hash-valid', url: `${LOCAL}/artikel/judul-lama-yang-berubah-8562ad0e`, expectPath: '/artikel/amrinita-pebulutangkis-indonesia-paling-mengejutkan-di-2026-8562ad0e' },
  { label: 'slug-valid', url: `${LOCAL}/artikel/amrinita-pebulutangkis-indonesia-paling-mengejutkan-di-2026-8562ad0e`, expectPath: '/artikel/amrinita-pebulutangkis-indonesia-paling-mengejutkan-di-2026-8562ad0e' },
];
const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('chrome://'));
if (!page) throw new Error('no page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let nextId = 1;
const pending = new Map();
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id) {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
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
  return r.result?.value;
}
await send('Page.enable');
await send('Runtime.enable');
await send('Network.enable');
// Jangan ubah emulasi; cukup uji navigasi.
for (const test of urls) {
  await send('Page.navigate', { url: test.url }).catch(() => {});
  let state = null;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    const raw = await ev(`JSON.stringify({
      path: location.pathname,
      h1: (document.querySelector('h1') || {}).innerText || null,
      has404: (document.body ? document.body.innerText : '').includes('This page could not be found') || (document.querySelector('h1') || {}).innerText === '404',
      article: !!document.querySelector('article'),
      title: document.title,
      loading: !!document.querySelector('[aria-busy="true"]'),
    })`).catch(() => null);
    if (!raw) continue;
    state = JSON.parse(raw);
    if (state.path === test.expectPath && !state.loading && (state.article || state.path === '/')) break;
  }
  const ok = state && state.path === test.expectPath && !state.has404;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${test.label} | path=${state?.path} h1=${state?.h1} article=${state?.article} has404=${state?.has404} title=${String(state?.title).slice(0, 50)}`);
}
ws.close();
