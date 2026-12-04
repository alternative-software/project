// Проверки по исходному коду, без браузера: ссылки, иконки, шрифты без кириллицы, заглушки, эмодзи, мета-теги.
import { isHtml, extOf } from './files.js';
import { unknownIcons, suggestIcons } from './icons.js';
import { resolveSitePath } from './render.js';

// Популярные шрифты Google без кириллицы (проверено по API Google Fonts).
export const NO_CYRILLIC = new Set(
  [
    'Abril Fatface', 'Afacad', 'Albert Sans', 'Anton', 'Anybody', 'Archivo', 'Archivo Black', 'Archivo Narrow', 'Assistant',
    'Barlow', 'Barlow Condensed', 'Be Vietnam Pro', 'Bebas Neue', 'Big Shoulders Display', 'Bodoni Moda', 'Bricolage Grotesque',
    'Cabin', 'Chivo', 'DM Mono', 'DM Sans', 'DM Serif Display', 'DM Serif Text', 'Darker Grotesque', 'Epilogue',
    'Familjen Grotesk', 'Figtree', 'Fraunces', 'Gelasio', 'Gloock', 'Hanken Grotesk', 'Heebo', 'Instrument Sans',
    'Instrument Serif', 'Josefin Sans', 'Kanit', 'Karla', 'Lato', 'Lexend', 'Libre Baskerville', 'Newsreader', 'Outfit',
    'Plus Jakarta Sans', 'Poppins', 'Quicksand', 'Red Hat Display', 'Rethink Sans', 'Righteous', 'Schibsted Grotesk', 'Sora',
    'Space Grotesk', 'Space Mono', 'Syne', 'Teko', 'Titillium Web', 'Urbanist', 'Work Sans', 'Young Serif',
  ].map((f) => f.toLowerCase())
);

const issue = (severity, code, file, message, extra = {}) => ({ severity, code, page: file, message, ...extra });

function stripNonText(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<svg\b[\s\S]*?<\/svg\s*>/gi, ' ');
}

export function visibleText(html) {
  return stripNonText(html)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function ids(html) {
  const out = new Set();
  for (const m of html.matchAll(/\s(?:id|name)\s*=\s*["']([^"']+)["']/gi)) out.add(m[1]);
  return out;
}

const ATTR_URL = /<([a-z][a-z0-9-]*)\b[^>]*?\s(href|src|poster|action|data-src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
const SRCSET = /\ssrcset\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

function urlsInHtml(html) {
  const clean = stripNonText(html);
  const out = [];
  for (const m of clean.matchAll(ATTR_URL)) out.push({ tag: m[1].toLowerCase(), attr: m[2].toLowerCase(), value: (m[3] ?? m[4] ?? m[5] ?? '').trim() });
  for (const m of clean.matchAll(SRCSET)) {
    for (const part of (m[1] ?? m[2] ?? '').split(',')) {
      const value = part.trim().split(/\s+/)[0];
      if (value) out.push({ tag: 'img', attr: 'srcset', value });
    }
  }
  return out;
}

function urlsInCss(css) {
  const out = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  for (const m of clean.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/gi)) out.push({ tag: 'css', attr: 'url', value: m[2].trim() });
  for (const m of clean.matchAll(/@import\s+(["'])([^"']+)\1/gi)) out.push({ tag: 'css', attr: 'import', value: m[2].trim() });
  return out;
}

const SKIP_SCHEME = /^(mailto|tel|sms|data|blob|about|javascript|whatsapp|tg|viber|skype|geo|maps|intent):/i;

// Куда ведёт относительная ссылка из файла from: путь внутри проекта + якорь.
function resolveLocal(from, value) {
  const base = new URL(`https://site.test/${from}`);
  const u = new URL(value, base);
  let p = u.pathname.replace(/^\/+/, '');
  try {
    p = decodeURIComponent(p);
  } catch {
    // оставляем как есть
  }
  return { path: p, hash: u.hash ? u.hash.slice(1) : '' };
}

function googleFamilies(html) {
  const out = [];
  for (const m of html.matchAll(/https:\/\/fonts\.googleapis\.com\/css2?\?[^"'\s>]+/gi)) {
    const url = m[0].replace(/&amp;/g, '&');
    let params;
    try {
      params = new URL(url).searchParams;
    } catch {
      continue;
    }
    for (const fam of params.getAll('family')) {
      for (const one of fam.split('|')) {
        const name = one.split(':')[0].replace(/\+/g, ' ').trim();
        if (name) out.push(name);
      }
    }
  }
  return out;
}

const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}️/gu;

// files: { путь: содержимое } для текстовых файлов; assets: пути картинок и шрифтов.
export function lintProject(files, assets = []) {
  const issues = [];
  const all = new Set([...Object.keys(files), ...assets]);
  const has = (p) => all.has(p);
  const pages = Object.keys(files).filter(isHtml);
  const idsByPage = new Map(pages.map((p) => [p, ids(files[p])]));

  if (!files['index.html']) issues.push(issue('error', 'no-index', null, 'Нет главной страницы index.html'));

  for (const [file, content] of Object.entries(files)) {
    const ext = extOf(file);
    if (ext !== 'html' && ext !== 'css') continue;
    const urls = ext === 'html' ? urlsInHtml(content) : urlsInCss(content);
    const seen = new Set();
    for (const { tag, attr, value } of urls) {
      if (!value || seen.has(`${attr}:${value}`)) continue;
      seen.add(`${attr}:${value}`);
      if (/\{\{|\$\{/.test(value) || SKIP_SCHEME.test(value)) continue;
      if (/^(https?:)?\/\//i.test(value)) {
        if (/^http:\/\//i.test(value) && tag !== 'a') issues.push(issue('warning', 'insecure-url', file, `Ресурс по http:// не загрузится на сайте с https: ${value}`));
        continue;
      }
      if (value === '#') {
        if (tag === 'a') issues.push(issue('warning', 'dead-link', file, 'Ссылка href="#" никуда не ведёт: укажи раздел (#contacts), страницу, tel: или mailto:'));
        continue;
      }
      if (value.startsWith('#')) {
        const id = value.slice(1);
        if (ext === 'html' && !idsByPage.get(file).has(id) && !['top', 'main'].includes(id)) {
          issues.push(issue('warning', 'missing-anchor', file, `Ссылка ведёт на #${id}, но элемента с id="${id}" на странице нет`));
        }
        continue;
      }
      if (value.startsWith('/')) {
        issues.push(issue('error', 'absolute-path', file, `Путь «${value}» начинается с «/» и сломается после публикации. Пиши относительно: «${value.replace(/^\/+/, '')}»`));
        continue;
      }
      let target;
      try {
        target = resolveLocal(file, value);
      } catch {
        continue;
      }
      const resolved = resolveSitePath(target.path, has);
      if (!resolved) {
        const message = tag === 'a' ? `Ссылка ведёт на «${value}», но такой страницы в проекте нет` : `Файл «${value}» подключён, но его нет в проекте`;
        issues.push(issue('error', 'missing-file', file, message));
        continue;
      }
      if (target.hash && isHtml(resolved) && idsByPage.has(resolved) && !idsByPage.get(resolved).has(target.hash)) {
        issues.push(issue('warning', 'missing-anchor', file, `Ссылка «${value}»: на странице ${resolved} нет элемента с id="${target.hash}"`));
      }
    }
  }

  for (const file of pages) {
    const html = files[file];
    const head = (/<head\b[\s\S]*?<\/head\s*>/i.exec(html) || [''])[0];
    if (!/<html\b[^>]*\slang\s*=\s*["']?[a-z]/i.test(html)) issues.push(issue('warning', 'no-lang', file, 'Нет <html lang="ru">: браузер не поймёт язык, сломаются переносы и озвучка'));
    if (!/<meta\b[^>]*charset/i.test(head)) issues.push(issue('warning', 'no-charset', file, 'Нет <meta charset="utf-8"> — кириллица может превратиться в кракозябры'));
    if (!/<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(head)) issues.push(issue('error', 'no-viewport', file, 'Нет <meta name="viewport" content="width=device-width, initial-scale=1"> — на телефоне сайт будет мелким'));
    const title = (/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head) || [])[1];
    if (!title || !title.trim()) issues.push(issue('warning', 'no-title', file, 'Нет <title>: во вкладке и в поиске будет пусто'));
    if (!/<meta\b[^>]*name\s*=\s*["']description["']/i.test(head)) issues.push(issue('warning', 'no-description', file, 'Нет <meta name="description"> — это текст под ссылкой в поиске и в мессенджерах'));
    if (file === 'index.html') {
      if (!/<link\b[^>]*rel\s*=\s*["'][^"']*icon/i.test(head)) issues.push(issue('info', 'no-favicon', file, 'Нет иконки вкладки (favicon). Сделай favicon.svg в цветах сайта'));
      if (!/property\s*=\s*["']og:title["']/i.test(head)) issues.push(issue('info', 'no-og', file, 'Нет og:title и og:description — ссылка в Телеграме будет без карточки'));
    }
    const h1 = (stripNonText(html).match(/<h1\b/gi) || []).length;
    if (h1 === 0) issues.push(issue('warning', 'no-h1', file, 'На странице нет заголовка <h1>'));
    if (h1 > 1) issues.push(issue('warning', 'many-h1', file, `На странице ${h1} заголовка <h1>, нужен один`));

    for (const name of unknownIcons(html)) {
      const like = suggestIcons(name.toLowerCase());
      issues.push(issue('error', 'unknown-icon', file, `Иконки «${name}» нет в библиотеке${like.length ? `. Похожие: ${like.join(', ')}` : ''}`));
    }

    const text = visibleText(html);
    if (/lorem ipsum|dolor sit amet|consectetur adipiscing/i.test(text)) issues.push(issue('error', 'placeholder', file, 'На странице остался «Lorem ipsum» — нужен настоящий текст'));
    if (/\b(TODO|FIXME)\b/.test(text)) issues.push(issue('error', 'placeholder', file, 'В тексте страницы остались пометки TODO/FIXME'));
    if (/(Ваш|Здесь будет|Тут будет) (текст|заголовок|описание)|Текст текст|\[(Название|Имя|Телефон|Адрес)[^\]]*\]/i.test(text)) {
      issues.push(issue('error', 'placeholder', file, 'На странице остался текст-заглушка вроде «Здесь будет текст» или «[Название]»'));
    }
    const emoji = [...new Set(text.match(EMOJI) || [])];
    if (emoji.length) issues.push(issue('warning', 'emoji', file, `Эмодзи в тексте (${emoji.slice(0, 6).join(' ')}) выглядят дёшево. Замени на иконки <i data-lucide="…">`));

    // Шаблоны вместо настоящих фактов (телефон, адрес, ник) помечены data-fill — напоминаем, что их ждут.
    const fill = [...new Set([...stripNonText(html).matchAll(/\sdata-fill\s*=\s*["']([^"']{1,60})["']/gi)].map((m) => m[1].trim()).filter(Boolean))];
    if (fill.length) issues.push(issue('info', 'fill', file, `Ждут настоящих данных: ${fill.slice(0, 8).join(', ')}${fill.length > 8 ? '…' : ''}. Пришли их агенту — он вставит`, { fields: fill }));
  }

  // Шрифты без кириллицы: текст на русском покажется запасным шрифтом.
  const fontsSeen = new Set();
  for (const [file, content] of Object.entries(files)) {
    if (!['html', 'css'].includes(extOf(file))) continue;
    for (const fam of googleFamilies(content)) {
      const key = fam.toLowerCase();
      if (fontsSeen.has(key)) continue;
      fontsSeen.add(key);
      if (NO_CYRILLIC.has(key)) issues.push(issue('error', 'font-no-cyrillic', file, `В шрифте «${fam}» нет кириллицы — русский текст покажется запасным шрифтом. Возьми шрифт из списка с кириллицей`, { family: fam }));
    }
  }
  return issues;
}
