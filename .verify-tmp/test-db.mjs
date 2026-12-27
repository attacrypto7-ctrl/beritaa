import { readFileSync } from 'node:fs';
const env = {};
for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (!m) continue;
  let v = m[2].trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  env[m[1]] = v;
}
const supaUrl = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY;
const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
const LOCAL = 'http://localhost:3000';

// --- 1) Kunci slug: upsert dengan external_id sama & slug/judul baru harus no-op.
const hash = '8562ad0e';
let r = await fetch(`${supaUrl}/rest/v1/articles?external_id=eq.${hash}&select=slug,title,source`, { headers });
const before = (await r.json())[0];
console.log('LOCK before:', JSON.stringify(before));
r = await fetch(`${supaUrl}/rest/v1/articles?on_conflict=external_id`, {
  method: 'POST',
  headers: { ...headers, Prefer: 'resolution=ignore-duplicates,return=representation' },
  body: JSON.stringify({
    slug: `amrinita-slug-baru-${hash}`,
    title: 'Amri/Nita, Pebulutangkis Indonesia Paling Mengejutkan di 2026 (judul baru)',
    excerpt: 'Uji kunci slug: baris ini tidak boleh menggantikan slug lama.',
    content: [{ type: 'paragraph', text: 'Uji kunci slug.' }],
    category: 'olahraga',
    author_name: 'Uji',
    source: 'api',
    external_id: hash,
    published_at: new Date().toISOString(),
    thumbnail_url: '',
    thumbnail_hint: 'Uji',
    tags: ['olahraga'],
    is_breaking: false,
    is_featured: false,
  }),
});
const lockBody = await r.text();
console.log('LOCK upsert status:', r.status, 'body:', lockBody.slice(0, 120));
r = await fetch(`${supaUrl}/rest/v1/articles?external_id=eq.${hash}&select=slug,title,source`, { headers });
const after = (await r.json())[0];
console.log('LOCK after :', JSON.stringify(after));
console.log('LOCK result:', JSON.stringify(after) === JSON.stringify(before) ? 'SLUG TETAP (OK)' : 'BERUBAH (GAGAL)');
// Bersihkan bila sampai ada baris baru (seharusnya tidak ada).
await fetch(`${supaUrl}/rest/v1/articles?slug=like.amrinita-slug-baru-*&source=eq.api`, { method: 'DELETE', headers });

// --- 2) Artikel arsip sintetis: hanya ada di DB, tidak ada di feed.
const run = Date.now().toString(36);
const synHash = (Date.now() & 0xffffffff).toString(16).padStart(8, '0');
const synSlug = `arsip-sintetis-uji-${run}-${synHash}`;
const synTitle = `Arsip Sintetis Uji ${run}`;
const para1 = 'Artikel sintetis ini hanya disimpan di database untuk menguji resolver halaman detail tanpa bergantung pada feed berita eksternal yang sedang aktif.';
const para2 = 'Isi paragraf kedua cukup panjang agar artikel dianggap memiliki badan berita utuh oleh aturan kelayakan yang sama dengan halaman daftar dan sitemap.';
r = await fetch(`${supaUrl}/rest/v1/articles?select=id,slug`, {
  method: 'POST',
  headers: { ...headers, Prefer: 'return=representation' },
  body: JSON.stringify({
    slug: synSlug,
    title: synTitle,
    excerpt: para1,
    content: [
      { type: 'feed-meta', sourceUrl: 'https://example.com/sintetis', sourceName: 'Uji Sintetis', contentLanguage: 'id' },
      { type: 'paragraph', text: para1 },
      { type: 'paragraph', text: para2 },
      { type: 'paragraph', text: 'Paragraf ketiga menambah jumlah kata dan kalimat sehingga artikel ini lolos sebagai berita utuh di semua halaman daftar maupun halaman detail.' },
    ],
    category: 'nasional',
    author_name: 'Uji Sintetis',
    source: 'api',
    external_id: synHash,
    published_at: new Date().toISOString(),
    thumbnail_url: '',
    thumbnail_hint: 'Uji sintetis',
    tags: ['nasional'],
    is_breaking: false,
    is_featured: false,
  }),
});
const synBody = await r.text();
console.log('SYN insert status:', r.status, synBody.slice(0, 160));
const page = await (await fetch(`${LOCAL}/artikel/${synSlug}`)).text();
console.log('SYN DB-only resolve:', page.includes(synTitle) ? 'ARTIKEL TAMPIL (OK)' : 'TIDAK TAMPIL (GAGAL)', '| NewsArticle:', page.includes('"@type":"NewsArticle"') || page.includes('\\"@type\\":\\"NewsArticle\\"'));
const oldSlug = `judul-lama-sintetis-${synHash}`;
const oldPage = await (await fetch(`${LOCAL}/artikel/${oldSlug}`)).text();
console.log('SYN hash fallback:', oldPage.includes(`/artikel/${synSlug}`) ? 'REDIRECT KE SLUG KANONIS (OK)' : 'TIDAK ADA REDIRECT (GAGAL)', '| artikel:', oldPage.includes(synTitle));
// Sertakan di sitemap? Cek juga /arsip dan /all-article memuat artikel dari DB.
const arsip = await (await fetch(`${LOCAL}/arsip`)).text();
console.log('SYN di /arsip:', arsip.includes(synSlug) ? 'ADA (OK)' : 'TIDAK ADA');
const allArt = await (await fetch(`${LOCAL}/all-article`)).text();
console.log('SYN di /all-article:', allArt.includes(synSlug) ? 'ADA (OK)' : 'TIDAK ADA');
const sitemap = await (await fetch(`${LOCAL}/sitemap.xml`)).text();
console.log('SYN di /sitemap.xml:', sitemap.includes(synSlug) ? 'ADA (OK)' : 'TIDAK ADA');
// Cleanup synthetic row.
r = await fetch(`${supaUrl}/rest/v1/articles?external_id=eq.${synHash}`, { method: 'DELETE', headers });
console.log('SYN cleanup status:', r.status);
