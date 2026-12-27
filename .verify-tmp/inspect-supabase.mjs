import { readFileSync } from 'node:fs';
const env = {};
for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (!m) continue;
  let v = m[2].trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[m[1]] = v;
}
const url = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY;
console.log('url set:', !!url, 'key set:', !!key, 'key kind:', key ? (key.startsWith('sb_secret') ? 'sb_secret' : key.split('.').length === 3 ? 'jwt' : 'other') : 'none');
const headers = { apikey: key, Authorization: `Bearer ${key}` };
try {
  const spec = await (await fetch(`${url}/rest/v1/`, { headers })).json();
  console.log('TABLES:', Object.keys(spec.paths || {}).filter((p) => p !== '/').join(', '));
  const defs = spec.definitions || spec.components?.schemas || {};
  for (const [name, def] of Object.entries(defs)) {
    console.log('SCHEMA', name, '=>', Object.entries(def.properties || {}).map(([k, v]) => `${k}:${v.type || v.format || JSON.stringify(v).slice(0, 80)}${v.description ? ' /*' + v.description.slice(0, 100) + '*/' : ''}`).join(' | '));
  }
} catch (e) { console.log('openapi err', e.message); }
for (const t of ['articles', 'news_articles', 'feed_articles']) {
  try {
    const r = await fetch(`${url}/rest/v1/${t}?select=*&limit=1`, { headers });
    console.log('TABLE', t, 'status', r.status, r.status === 200 ? 'OK' : (await r.text()).slice(0, 200));
    if (r.status === 200) console.log('ROW', JSON.stringify(await r.json()).slice(0, 900));
  } catch (e) { console.log('TABLE', t, 'err', e.message); }
}
