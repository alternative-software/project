// Поиск фото для сайтов: Pexels или Unsplash — если на сервере есть ключ.
// Без ключа инструмента нет, и агент работает с загруженными фото и SVG-иллюстрациями.

const ORIENT = { landscape: 'landscape', portrait: 'portrait', square: 'square' };

function pexels(key, fetchImpl) {
  return {
    provider: 'Pexels',
    async search(query, { orientation, count }) {
      const u = new URL('https://api.pexels.com/v1/search');
      u.searchParams.set('query', query);
      u.searchParams.set('per_page', String(count));
      u.searchParams.set('locale', 'ru-RU');
      if (ORIENT[orientation]) u.searchParams.set('orientation', ORIENT[orientation]);
      const res = await fetchImpl(u, { headers: { Authorization: key }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Pexels ответил ${res.status}`);
      const data = await res.json();
      return (data.photos || []).map((p) => ({
        url: `${p.src.original}?auto=compress&cs=tinysrgb&w=1920`,
        preview: `${p.src.original}?auto=compress&cs=tinysrgb&w=480`,
        width: p.width,
        height: p.height,
        alt: p.alt || '',
        author: p.photographer || '',
        page: p.url,
        credit: false,
      }));
    },
  };
}

function unsplash(key, fetchImpl) {
  return {
    provider: 'Unsplash',
    async search(query, { orientation, count }) {
      const u = new URL('https://api.unsplash.com/search/photos');
      u.searchParams.set('query', query);
      u.searchParams.set('per_page', String(count));
      u.searchParams.set('content_filter', 'high');
      if (ORIENT[orientation]) u.searchParams.set('orientation', orientation === 'square' ? 'squarish' : orientation);
      const res = await fetchImpl(u, { headers: { Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1' }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`Unsplash ответил ${res.status}`);
      const data = await res.json();
      return (data.results || []).map((p) => ({
        url: `${p.urls.raw}&w=1920&q=80&auto=format&fit=max`,
        preview: `${p.urls.raw}&w=480&q=70&auto=format&fit=max`,
        width: p.width,
        height: p.height,
        alt: p.alt_description || p.description || '',
        author: p.user?.name || '',
        page: p.links?.html || '',
        credit: true, // Unsplash просит подписывать автора
      }));
    },
  };
}

export function createPhotos({ pexelsKey = process.env.PEXELS_API_KEY, unsplashKey = process.env.UNSPLASH_ACCESS_KEY, fetchImpl = globalThis.fetch } = {}) {
  if (pexelsKey) return pexels(pexelsKey, fetchImpl);
  if (unsplashKey) return unsplash(unsplashKey, fetchImpl);
  return null;
}

// Ответ агенту: список фото текстом и маленькие превью, чтобы он выбирал глазами.
export function photosToolResult(provider, query, photos) {
  if (!photos.length) return [{ type: 'text', text: `По запросу «${query}» ничего не нашлось. Попробуй другие слова, лучше по-английски.` }];
  const lines = [`${provider}: ${photos.length} фото по запросу «${query}». Вставляй адрес из поля url как есть.`];
  photos.forEach((p, i) => {
    lines.push(`${i + 1}. ${p.width}×${p.height}${p.alt ? `, «${p.alt}»` : ''}${p.author ? `, автор ${p.author}` : ''}\n   url: ${p.url}`);
  });
  if (photos.some((p) => p.credit)) lines.push(`Правила ${provider}: подпиши автора мелким текстом в подвале — «Фото: имя, ${provider}».`);
  const content = [{ type: 'text', text: lines.join('\n') }];
  photos.forEach((p, i) => {
    content.push({ type: 'text', text: `Превью ${i + 1}:` });
    content.push({ type: 'image', source: { type: 'url', url: p.preview } });
  });
  return content;
}
