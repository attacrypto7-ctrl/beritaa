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
const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
const run = Date.now().toString(36);
const base = {
  title: 'Probe constraint sementara',
  excerpt: 'Baris uji sementara untuk memeriksa constraint tabel articles.',
  content: [{ type: 'paragraph', text: 'Isi uji sementara.' }],
  category: 'nasional',
  author_name: 'Probe',
  published_at: new Date().toISOString(),
  thumbnail_url: '',
  thumbnail_hint: 'Probe',
  tags: ['nasional'],
  is_breaking: false,
  is_featured: false,
};
async function post(row, qs = 'on_conflict=slug') {
  const r = await fetch(`${url}/rest/v1/articles?${qs}&select=id,slug,title,source,external_id`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify(row),
  });
  return { status: r.status, body: (await r.text()).slice(0, 300) };
}
const candidates = ['editorial', 'gnews', 'rss', 'feed', 'external', 'api', 'newsapi', 'nyt', 'antara', 'tempo', 'cnn', 'cnnindonesia', 'detik', 'sindonews', 'currents', 'mediastack', 'aggregator', 'scrape', 'crawler', 'automated', 'import', 'sync', 'partner', 'other', 'news'];
for (const candidate of candidates) {
  const res = await post({ ...base, slug: `zz-probe-${run}-${candidate}`, source: candidate, external_id: `p${run}` });
  console.log('SOURCE', candidate, '->', res.status, res.status >= 400 ? res.body.slice(0, 160) : 'OK');
}
// slug uniqueness + external_id uniqueness with editorial source
const slugA = `zz-probe-${run}-slug`;
const a1 = await post({ ...base, slug: slugA, source: 'editorial', external_id: `hash-${run}`, title: 'Probe A1' });
console.log('slug insert 1:', a1.status, a1.body);
const a2 = await post({ ...base, slug: slugA, source: 'editorial', external_id: `hash-${run}`, title: 'Probe A2' }, 'on_conflict=slug');
console.log('slug conflict ignore:', a2.status, a2.body);
const a3 = await post({ ...base, slug: slugA + '-b', source: 'editorial', external_id: `hash-${run}`, title: 'Probe A3' });
console.log('same external_id new slug:', a3.status, a3.body);
// update by external_id check
const rDel = await fetch(`${url}/rest/v1/articles?slug=like.zz-probe-${run}*`, {
  method: 'DELETE',
  headers: { ...headers, Prefer: 'return=representation' },
});
const delBody = await rDel.text();
console.log('cleanup deleted count:', (() => { try { return JSON.parse(delBody).length; } catch { return delBody.slice(0, 200); } })());
const rCount = await fetch(`${url}/rest/v1/articles?select=id`, { headers: { ...headers, Prefer: 'count=exact', Range: '0-0' } });
console.log('count-range after cleanup:', rCount.headers.get('content-range'));
