import { categories } from '@/data/categories';
import { isValidArticleSlug } from '@/lib/article-route';
import type {
  Article,
  ArticleContent,
  CategorySlug,
  MegaMenuArticle,
  SearchIndexItem,
} from '@/lib/types';
import {
  getAllNewsArticles,
  getCategoryFeed,
  getNewsArticleBySlug,
  getNytMostPopularArticles,
  hasFullStory,
  isRoutableArticle,
  localizeArticles,
  newsArticleHash,
  selectPublishableArticles,
  stripAntaraBoilerplate,
} from '@/lib/gnews';
import {
  createAdminClient,
  isSupabaseAdminConfigured,
} from '@/utils/supabase/server';

/**
 * Sumber data portal.
 *
 * 1. Supabase — artikel yang ditulis redaksi lewat dashboard admin.
 * 2. GNews API — pasokan berita terkini dari seluruh kategori.
 *
 * Tidak ada lagi artikel statis/dummy: kalau kedua sumber kosong, halaman
 * menampilkan empty state, bukan berita contoh.
 */

const ARTICLE_COLUMNS = [
  'id',
  'slug',
  'title',
  'excerpt',
  'content',
  'category',
  'author_id',
  'author_name',
  'published_at',
  'thumbnail_url',
  'thumbnail_hint',
  'tags',
  'is_breaking',
  'is_featured',
].join(',');

const STORED_COLUMNS = `${ARTICLE_COLUMNS},source,external_id`;

/** Penanda baris feed di tabel `articles`: hanya `editorial` dan `api`. */
const FEED_SOURCE = 'api';
const FEED_META_TYPE = 'feed-meta';
const STORED_ARTICLES_LIMIT = 500;
const DETAIL_TRANSLATED_BLOCKS = 12;

const CATEGORY_SLUGS = new Set<string>(categories.map((item) => item.slug));

const DEFAULT_THUMBNAIL =
  'https://images.unsplash.com/photo-1585829365295-ab7cd400c167?auto=format&fit=crop&q=80&w=1200';

const DEFAULT_AVATAR =
  'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?auto=format&fit=crop&crop=faces&q=80&w=96&h=96';

interface ArticleRow {
  id: string;
  slug: string;
  title: string;
  excerpt: string | null;
  content: unknown;
  category: string;
  author_id: string | null;
  author_name: string | null;
  published_at: string;
  thumbnail_url: string | null;
  thumbnail_hint: string | null;
  tags: string[] | null;
  is_breaking: boolean | null;
  is_featured: boolean | null;
}

interface StoredArticleRow extends ArticleRow {
  source: string | null;
  external_id: string | null;
}

interface StoredFeedMeta {
  sourceUrl?: string;
  sourceName?: string;
  contentLanguage?: string;
}

function parseContent(value: unknown): ArticleContent[] {
  let parsed = value;

  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return [];
    }
  }

  if (!Array.isArray(parsed)) return [];

  const blocks: ArticleContent[] = [];

  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;

    const block = item as Record<string, unknown>;
    const type = block.type;

    if (type === 'image') {
      if (typeof block.imageUrl !== 'string' || !block.imageUrl) continue;

      blocks.push({
        type,
        imageUrl: block.imageUrl,
        imageAlt:
          typeof block.imageAlt === 'string' ? block.imageAlt : undefined,
        caption:
          typeof block.caption === 'string' ? block.caption : undefined,
      });
      continue;
    }

    if (type === 'paragraph' || type === 'heading' || type === 'quote') {
      if (typeof block.text !== 'string') continue;
      const text = stripAntaraBoilerplate(block.text).trim();
      if (text) blocks.push({ type, text });
    }
  }

  return blocks;
}

function estimateReadTime(content: ArticleContent[], excerpt: string): number {
  const text = [
    ...content.map((block) => block.text ?? block.caption ?? ''),
    excerpt,
  ]
    .join(' ')
    .trim();

  if (!text) return 1;

  const words = text.split(/\s+/).length;
  return Math.max(1, Math.ceil(words / 200));
}

function mapArticleRow(row: ArticleRow): Article | null {
  if (
    typeof row.id !== 'string' ||
    typeof row.slug !== 'string' ||
    typeof row.title !== 'string' ||
    typeof row.published_at !== 'string' ||
    !row.id.trim() ||
    !row.title.trim() ||
    !isValidArticleSlug(row.slug)
  ) {
    return null;
  }

  const category = row.category?.replace(/_/g, '-') as CategorySlug;
  if (!CATEGORY_SLUGS.has(category)) return null;

  const content = parseContent(row.content);
  const excerpt = row.excerpt?.trim() || '';

  if (content.length === 0 && excerpt) {
    content.push({ type: 'paragraph', text: excerpt });
  }

  const tags = (row.tags ?? []).filter(
    (tag): tag is string => typeof tag === 'string' && tag.length > 0,
  );

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt,
    content,
    category,
    author: {
      id: row.author_id ?? `redaksi-${row.id}`,
      name: row.author_name?.trim() || 'Redaksi KABARLOKA',
      role: 'Reporter KABARLOKA',
      avatarUrl: DEFAULT_AVATAR,
    },
    publishedAt: row.published_at,
    readTime: estimateReadTime(content, excerpt),
    thumbnailUrl: row.thumbnail_url?.trim() || DEFAULT_THUMBNAIL,
    thumbnailAlt: row.thumbnail_hint?.trim() || `Ilustrasi: ${row.title}`,
    tags: tags.length > 0 ? tags : [category],
    isBreaking: Boolean(row.is_breaking),
    isFeatured: Boolean(row.is_featured),
  };
}

/**
 * Artikel feed (`source = 'api'`) menyimpan metadata asal-usul di blok pertama
 * `content`, karena kolom `source` bertipe enum dan tidak punya kolom URL.
 * Blok ini diabaikan `parseContent` sehingga tidak ikut dirender.
 */
function extractFeedMeta(value: unknown): StoredFeedMeta | null {
  let parsed = value;

  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return null;
    }
  }

  if (!Array.isArray(parsed)) return null;

  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const block = item as Record<string, unknown>;
    if (block.type !== FEED_META_TYPE) continue;

    return {
      sourceUrl: typeof block.sourceUrl === 'string' ? block.sourceUrl : undefined,
      sourceName: typeof block.sourceName === 'string' ? block.sourceName : undefined,
      contentLanguage:
        typeof block.contentLanguage === 'string' ? block.contentLanguage : undefined,
    };
  }

  return null;
}

/** Baris feed (`source = 'api'`) → Article, termasuk metadata asal berita. */
function mapFeedRow(row: StoredArticleRow): Article | null {
  if (
    typeof row.id !== 'string' ||
    typeof row.slug !== 'string' ||
    typeof row.title !== 'string' ||
    typeof row.published_at !== 'string' ||
    !row.id.trim() ||
    !row.title.trim() ||
    !isValidArticleSlug(row.slug)
  ) {
    return null;
  }

  const category = row.category?.replace(/_/g, '-') as CategorySlug;
  if (!CATEGORY_SLUGS.has(category)) return null;

  const content = parseContent(row.content);
  const excerpt = row.excerpt?.trim() || '';

  if (content.length === 0 && excerpt) {
    content.push({ type: 'paragraph', text: excerpt });
  }

  const meta = extractFeedMeta(row.content);
  const tags = (row.tags ?? []).filter(
    (tag): tag is string => typeof tag === 'string' && tag.length > 0,
  );
  const hash = newsArticleHash(row.slug) ?? row.external_id?.trim() ?? row.id;
  const sourceName =
    meta?.sourceName?.trim() || row.author_name?.trim() || 'Redaksi KABARLOKA';

  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    excerpt,
    content,
    category,
    author: {
      id: `source-${hash}`,
      name: row.author_name?.trim() || sourceName,
      role: `Sumber: ${sourceName}`,
      avatarUrl: '',
    },
    publishedAt: row.published_at,
    readTime: estimateReadTime(content, excerpt),
    thumbnailUrl: row.thumbnail_url?.trim() || '',
    thumbnailAlt: row.thumbnail_hint?.trim() || row.title,
    tags: tags.length > 0 ? tags : [category],
    isBreaking: Boolean(row.is_breaking),
    isFeatured: Boolean(row.is_featured),
    sourceUrl: meta?.sourceUrl?.trim() || undefined,
    sourceName,
    contentLanguage: meta?.contentLanguage?.trim() || 'id',
  };
}

/** Bentuk baris tabel `articles` untuk artikel feed. */
function toFeedRow(article: Article, hash: string) {
  return {
    slug: article.slug,
    title: article.title,
    excerpt: article.excerpt || '',
    content: [
      {
        type: FEED_META_TYPE,
        sourceUrl: article.sourceUrl ?? '',
        sourceName: article.sourceName ?? '',
        contentLanguage: article.contentLanguage ?? 'id',
      },
      ...article.content,
    ],
    category: article.category,
    author_name: article.author.name || article.sourceName || 'Redaksi KABARLOKA',
    source: FEED_SOURCE,
    external_id: hash,
    thumbnail_url: article.thumbnailUrl || '',
    thumbnail_hint: article.thumbnailAlt || article.title,
    tags: article.tags.length > 0 ? article.tags : [article.category],
    is_breaking: Boolean(article.isBreaking),
    is_featured: Boolean(article.isFeatured),
    published_at: article.publishedAt,
  };
}

/** Artikel tulisan redaksi dari Supabase (kosong bila belum dikonfigurasi). */
export async function getEditorialArticles(
  category?: CategorySlug,
): Promise<Article[]> {
  if (!isSupabaseAdminConfigured()) return [];

  try {
    const supabase = createAdminClient();
    const base = supabase
      .from('articles')
      .select(ARTICLE_COLUMNS)
      .eq('source', 'editorial')
      .order('published_at', { ascending: false });

    const { data, error } = category
      ? await base.eq('category', category)
      : await base;

    if (error) {
      console.warn('[articles] Supabase fetch failed:', error.message);
      return [];
    }

    return ((data ?? []) as unknown as ArticleRow[])
      .map((row) => mapArticleRow(row))
      .filter((article): article is Article => article !== null);
  } catch (error) {
    console.warn(
      '[articles] Supabase is unavailable:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return [];
  }
}

/**
 * Seluruh artikel yang tersimpan permanen di Supabase: tulisan redaksi dan
 * artikel feed yang pernah tampil.
 */
async function getStoredArticles(category?: CategorySlug): Promise<Article[]> {
  if (!isSupabaseAdminConfigured()) return [];

  try {
    const supabase = createAdminClient();
    const base = supabase
      .from('articles')
      .select(STORED_COLUMNS)
      .order('published_at', { ascending: false })
      .limit(STORED_ARTICLES_LIMIT);

    const { data, error } = category
      ? await base.eq('category', category)
      : await base;

    if (error) {
      console.warn('[articles] Supabase fetch failed:', error.message);
      return [];
    }

    return ((data ?? []) as unknown as StoredArticleRow[])
      .map((row) =>
        row.source === FEED_SOURCE ? mapFeedRow(row) : mapArticleRow(row),
      )
      .filter(
        (article): article is Article =>
          article !== null && isRoutableArticle(article),
      );
  } catch (error) {
    console.warn(
      '[articles] Supabase is unavailable:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return [];
  }
}

/**
 * Simpan artikel feed ke tabel `articles` secara permanen.
 *
 * `external_id` (hash URL) adalah kunci unik. Baris yang sudah ada tidak
 * ditimpa (`ignoreDuplicates`), sehingga slug artikel terkunci setelah
 * tersimpan. Konflik unik lain (mis. judul kembar) dilewati per baris tanpa
 * menggagalkan artikel lain.
 */
const persistedFeedHashes = new Set<string>();

export async function persistFeedArticles(articles: Article[]): Promise<void> {
  if (!isSupabaseAdminConfigured() || articles.length === 0) return;

  const rows: ReturnType<typeof toFeedRow>[] = [];
  const batchHashes = new Set<string>();

  for (const article of articles) {
    if (!isRoutableArticle(article)) continue;
    const hash = newsArticleHash(article.slug);
    if (!hash || persistedFeedHashes.has(hash) || batchHashes.has(hash)) continue;
    batchHashes.add(hash);
    rows.push(toFeedRow(article, hash));
  }

  if (rows.length === 0) return;

  const markPersisted = (row: { external_id: string }) =>
    persistedFeedHashes.add(row.external_id);

  try {
    const supabase = createAdminClient();
    const { error } = await supabase
      .from('articles')
      .upsert(rows, { onConflict: 'external_id', ignoreDuplicates: true });

    if (!error) {
      rows.forEach(markPersisted);
      return;
    }

    if (error.code !== '23505') {
      console.warn('[articles] gagal menyimpan artikel feed:', error.message);
      return;
    }

    // Ada judul/slug kembar di batch: ulangi per baris agar sisanya tetap masuk.
    for (const row of rows) {
      const { error: rowError } = await supabase
        .from('articles')
        .upsert([row], { onConflict: 'external_id', ignoreDuplicates: true });

      if (!rowError || rowError.code === '23505') {
        // 23505 = sudah ada baris dengan slug/judul yang sama; jangan diulang.
        markPersisted(row);
      } else {
        console.warn('[articles] gagal menyimpan artikel feed:', rowError.message);
      }
    }
  } catch (error) {
    console.warn(
      '[articles] gagal menyimpan artikel feed:',
      error instanceof Error ? error.message : 'unknown error',
    );
  }
}

/** Satu artikel tersimpan berdasarkan slug persis. */
async function getStoredArticleBySlug(slug: string): Promise<Article | null> {
  if (!isSupabaseAdminConfigured()) return null;

  try {
    const supabase = createAdminClient();
    const { data, error } = await supabase
      .from('articles')
      .select(STORED_COLUMNS)
      .eq('slug', slug)
      .maybeSingle();

    if (error) {
      console.warn(`[article:${slug}] Supabase fetch failed:`, error.message);
      return null;
    }
    if (!data) return null;

    const row = data as unknown as StoredArticleRow;
    const mapped = row.source === FEED_SOURCE ? mapFeedRow(row) : mapArticleRow(row);
    return mapped && isRoutableArticle(mapped) ? mapped : null;
  } catch (error) {
    console.warn(
      `[article:${slug}] Supabase is unavailable:`,
      error instanceof Error ? error.message : 'unknown error',
    );
    return null;
  }
}

/** Fallback bila slug artikel feed berubah: cari lewat hash di akhir slug. */
async function getStoredArticleByHash(hash: string): Promise<Article | null> {
  if (!isSupabaseAdminConfigured()) return null;

  try {
    const supabase = createAdminClient();
    const { data, error } = await supabase
      .from('articles')
      .select(STORED_COLUMNS)
      .eq('external_id', hash)
      .limit(1);

    if (error) {
      console.warn(`[article:hash:${hash}] Supabase fetch failed:`, error.message);
      return null;
    }

    let row = (data?.[0] as unknown as StoredArticleRow | undefined) ?? null;

    if (!row) {
      const bySuffix = await supabase
        .from('articles')
        .select(STORED_COLUMNS)
        .like('slug', `%-${hash}`)
        .order('created_at', { ascending: true })
        .limit(1);
      row = (bySuffix.data?.[0] as unknown as StoredArticleRow | undefined) ?? null;
    }

    if (!row) return null;
    const mapped = row.source === FEED_SOURCE ? mapFeedRow(row) : mapArticleRow(row);
    return mapped && isRoutableArticle(mapped) ? mapped : null;
  } catch (error) {
    console.warn(
      `[article:hash:${hash}] Supabase is unavailable:`,
      error instanceof Error ? error.message : 'unknown error',
    );
    return null;
  }
}

/** Detail artikel menerjemahkan lebih banyak paragraf daripada kartu feed. */
async function localizeDetail(article: Article, lang: string): Promise<Article> {
  const [localized] = await localizeArticles(
    [article],
    lang,
    DETAIL_TRANSLATED_BLOCKS,
  );
  return localized ?? article;
}

/** Identitas artikel: hash URL untuk artikel feed, slug untuk artikel redaksi. */
function articleIdentity(article: Article): string {
  const hash = newsArticleHash(article.slug);
  return hash ? `hash:${hash}` : `slug:${article.slug}`;
}

function mergeArticles(primary: Article[], secondary: Article[]): Article[] {
  const seen = new Set(primary.map(articleIdentity));

  return [
    ...primary,
    ...secondary.filter((article) => !seen.has(articleIdentity(article))),
  ];
}

function sortByDate(articles: Article[]): Article[] {
  return [...articles].sort(
    (a, b) =>
      new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime(),
  );
}

/**
 * Beranda: artikel tersimpan didahulukan, sisanya berita feed terbaru.
 * Artikel berisi utuh didahulukan agar hero & slider tidak diisi artikel
 * galeri foto/ringkasan pendek; tiga teratas ditandai featured.
 */
export async function getHomepageArticles(lang = 'id'): Promise<Article[]> {
  const [stored, news] = await Promise.all([
    getStoredArticles(),
    getAllNewsArticles(lang).catch(() => []),
  ]);
  await persistFeedArticles(news);

  const merged = sortByDate(mergeArticles(stored, news));
  // Hanya artikel dengan isi nyata yang tampil; ringkasan pendek dibuang.
  const ranked = selectPublishableArticles(merged);

  return localizeArticles(
    ranked.map((article, index) => ({
      ...article,
      isFeatured: index < 3 || (article.isFeatured && hasFullStory(article)),
    })),
    lang,
  );
}

/** Semua artikel satu kategori: redaksi + GNews, urut terbaru. */
export async function getArticlesByCategory(
  category: CategorySlug,
  lang = 'id',
): Promise<Article[]> {
  // Berita satwa liar/kejadian alam yang direklasifikasi dari gaya-hidup
  // tetap perlu tampil di kategori tujuannya (hiburan).
  const storedPromise = getStoredArticles(category);
  let news = await getCategoryFeed(category, lang);
  // Feed gaya-hidup kini bisa memuat artikel yang direklasifikasi ke hiburan;
  // halaman gaya-hidup hanya menampilkan artikel yang tetap gaya-hidup.
  if (category === 'gaya-hidup') {
    news = news.filter((article) => article.category === 'gaya-hidup');
  }
  if (category === 'hiburan') {
    const extra = await getCategoryFeed('gaya-hidup', lang).catch(
      () => [] as Article[],
    );
    news = [
      ...news,
      ...extra.filter((article) => article.category === 'hiburan'),
    ];
  }
  await persistFeedArticles(news);
  const stored = await storedPromise;

  return localizeArticles(
    selectPublishableArticles(sortByDate(mergeArticles(stored, news))),
    lang,
  );
}

/** Seluruh artikel untuk halaman arsip & indeks pencarian. */
export async function getAllArticles(lang = 'id'): Promise<Article[]> {
  const [stored, news] = await Promise.all([
    getStoredArticles(),
    getAllNewsArticles(lang).catch(() => []),
  ]);
  await persistFeedArticles(news);

  return localizeArticles(
    selectPublishableArticles(sortByDate(mergeArticles(stored, news))),
    lang,
  );
}

/**
 * Resolver tunggal halaman detail (dipakai juga metadata).
 *
 * Urutan: baris tersimpan (redaksi + feed permanen) → fallback hash di akhir
 * slug bila slug berubah → feed langsung yang lalu disimpan permanen.
 */
export async function getArticleBySlug(
  slug: string,
  lang = 'id',
  options: { enrich?: boolean } = {},
): Promise<Article | null> {
  if (!isValidArticleSlug(slug)) return null;

  const stored = await getStoredArticleBySlug(slug);
  if (stored) return localizeDetail(stored, lang);

  const hash = newsArticleHash(slug);
  if (hash) {
    const byHash = await getStoredArticleByHash(hash);
    if (byHash) return localizeDetail(byHash, lang);
  }

  const live = await getNewsArticleBySlug(slug, lang, options).catch(
    () => null,
  );
  if (!live) return null;

  await persistFeedArticles([live]);
  return live;
}

/** Berita terkait dari kategori yang sama, dilengkapi kategori lain. */
export async function getRelatedArticles(
  article: Article,
  limit = 4,
  lang = 'id',
): Promise<Article[]> {
  const [sameCategory, latest] = await Promise.all([
    getArticlesByCategory(article.category, lang),
    getAllArticles(lang).catch(() => []),
  ]);

  const related = sameCategory.filter((item) => item.slug !== article.slug);
  const seen = new Set(related.map((item) => item.slug));

  for (const item of latest) {
    if (related.length >= limit) break;
    if (item.slug === article.slug || seen.has(item.slug)) continue;
    if (!isRoutableArticle(item)) continue;
    seen.add(item.slug);
    related.push(item);
  }

  return related.filter(isRoutableArticle).slice(0, limit);
}

/** Breaking ticker: berita < 3 jam, atau 6 terbaru bila tidak ada. */
export async function getBreakingArticles(lang = 'id'): Promise<Article[]> {
  const all = await getAllArticles(lang);
  const breaking = all.filter((article) => article.isBreaking);

  return (breaking.length > 0 ? breaking : all).slice(0, 6);
}

/**
 * Sidebar "Terpopuler".
 *
 * Mengambil dari jalur eksternal BERBEDA (NYT Most Popular / most viewed),
 * bukan slice dari getAllArticles. Fallback aman ke [] bila sumber luar
 * lambat/gagal — Sidebar menangani fallback ke artikel terbaru.
 */
export async function getPopularArticles(
  limit = 5,
  lang = 'id',
): Promise<Article[]> {
  try {
    const raw = await Promise.race<Article[]>([
      getNytMostPopularArticles(),
      new Promise<Article[]>((resolve) =>
        setTimeout(() => resolve([]), 5000),
      ),
    ]);

    if (raw.length === 0) return [];

    const deduped: Article[] = [];
    const seen = new Set<string>();
    for (const article of raw) {
      const key = article.slug;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(article);
    }

    const publishable = selectPublishableArticles(
      deduped.sort(
        (a, b) =>
          new Date(b.publishedAt).getTime() -
          new Date(a.publishedAt).getTime(),
      ),
    );

    if (publishable.length === 0) return [];

    const localized = await localizeArticles(
      publishable.slice(0, limit * 2),
      lang,
    );

    const popular = localized.slice(0, limit);
    await persistFeedArticles(popular);

    return popular;
  } catch (error) {
    console.warn(
      '[articles] getPopularArticles fallback:',
      error instanceof Error ? error.message : 'unknown error',
    );
    return [];
  }
}

/** Indeks pencarian header, dibangun dari artikel nyata. */
export async function getSearchIndex(
  lang = 'id',
): Promise<SearchIndexItem[]> {
  const all = await getAllArticles(lang);

  return all.slice(0, 80).map((article) => ({
    slug: article.slug,
    title: article.title,
    category: article.category,
    publishedAt: article.publishedAt,
    thumbnailUrl: article.thumbnailUrl,
  }));
}

/** Empat berita terbaru per kategori untuk mega menu header. */
export async function getMegaMenuArticles(
  lang = 'id',
): Promise<Record<string, MegaMenuArticle[]>> {
  const entries = await Promise.all(
    categories.map(async (category) => {
      const storedPromise = getStoredArticles(category.slug);
      let news = await getCategoryFeed(category.slug, lang);
      if (category.slug === 'gaya-hidup') {
        news = news.filter((article) => article.category === 'gaya-hidup');
      }
      if (category.slug === 'hiburan') {
        const extra = await getCategoryFeed('gaya-hidup', lang).catch(
          () => [] as Article[],
        );
        news = [
          ...news,
          ...extra.filter((article) => article.category === 'hiburan'),
        ];
      }
      await persistFeedArticles(news);
      const stored = await storedPromise;
      const merged = sortByDate(mergeArticles(stored, news));
      const articles = await localizeArticles(
        merged.filter(isRoutableArticle),
        lang,
      );
      const items: MegaMenuArticle[] = articles
        .slice(0, 4)
        .map((article) => ({
          id: article.id,
          slug: article.slug,
          title: article.title,
          thumbnailUrl: article.thumbnailUrl,
          thumbnailAlt: article.thumbnailAlt,
          publishedAt: article.publishedAt,
        }));

      return [category.slug, items] as const;
    }),
  );

  return Object.fromEntries(entries);
}
