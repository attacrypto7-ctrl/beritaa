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
const headers = { apikey: key, Authorization: `Bearer ${key}` };
for (const source of ['editorial', 'api']) {
  const r = await fetch(`${url}/rest/v1/articles?select=id&source=eq.${source}`, {
    headers: { ...headers, Prefer: 'count=exact', Range: '0-0' },
  });
  console.log(`source=${source} count-range=${r.headers.get('content-range')}`);
}
const r = await fetch(
  `${url}/rest/v1/articles?select=slug,title,category,source,external_id,published_at,thumbnail_url&source=eq.api&order=published_at.desc&limit=8`,
  { headers },
);
const rows = await r.json();
for (const row of rows) {
  console.log(JSON.stringify({
    slug: row.slug,
    cat: row.category,
    ext: row.external_id,
    pub: row.published_at,
    thumb: Boolean(row.thumbnail_url),
    title: (row.title || '').slice(0, 60),
  }));
}
const bad = await fetch(`${url}/rest/v1/articles?select=slug&source=eq.api&external_id=is.null`, {
  headers: { ...headers, Prefer: 'count=exact', Range: '0-0' },
});
console.log('api rows without external_id:', bad.headers.get('content-range'));
