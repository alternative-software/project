// Самопроверка сайта в настоящем браузере: вёрстка на компьютере и телефоне, контраст, шрифты,
// битые картинки, ошибки скриптов, невидимые блоки. Плюс скриншоты, которые агент рассматривает сам.
import { createRequire } from 'node:module';
import { prepareHtml, resolveSitePath, SANDBOX_CSP, notFoundPage } from './render.js';
import { isHtml, mimeFor } from './files.js';
import { lintProject } from './lint.js';

const require = createRequire(import.meta.url);

const ORIGIN = 'https://site.test';
// Сайт в проверке живёт на выдуманном адресе, файлы отдаём из базы. Наружу — только к известным сервисам.
const EXTERNAL_OK = new Set([
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'images.unsplash.com',
  'plus.unsplash.com',
  'images.pexels.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'api-maps.yandex.ru',
  'yastatic.net',
  'www.youtube.com',
  'www.youtube-nocookie.com',
  'i.ytimg.com',
  'player.vimeo.com',
]);

export const VIEWPORTS = {
  desktop: { label: 'компьютер', width: 1440, height: 900, scale: 0.5 },
  mobile: { label: 'телефон', width: 390, height: 844, scale: 1 },
};
const SHOT_MAX = 2400; // высота одного куска скриншота, пикселей картинки
const SHOT_PARTS = { desktop: 3, mobile: 4 };
const MAX_PAGES = 6;

function loadPlaywright() {
  for (const name of ['playwright', 'playwright-core']) {
    try {
      return require(name);
    } catch {
      // пробуем следующий
    }
  }
  return null;
}

function semaphore(n) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= n || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn()
      .then(resolve, reject)
      .finally(() => {
        active--;
        next();
      });
  };
  return (fn) =>
    new Promise((resolve, reject) => {
      queue.push({ fn, resolve, reject });
      next();
    });
}

// ---------- то, что выполняется внутри страницы ----------
// Функция уходит в браузер как текст: никаких внешних переменных.
async function revealPass() {
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const H = innerHeight;
  for (let y = 0, i = 0; i < 60; i++, y += Math.round(H * 0.7)) {
    const max = document.documentElement.scrollHeight - H;
    window.scrollTo(0, Math.min(y, Math.max(0, max)));
    await frame();
    await sleep(30);
    if (y >= max) break;
  }
  await sleep(120);
  window.scrollTo(0, 0);
  await frame();
  const pending = [...document.images].filter((img) => !img.complete);
  const settled = (img) =>
    new Promise((r) => {
      img.addEventListener('load', r, { once: true });
      img.addEventListener('error', r, { once: true });
    });
  await Promise.race([Promise.all(pending.map(settled)), sleep(3000)]);
  await Promise.race([document.fonts.ready, sleep(3000)]);
}

async function scanPage({ mobile }) {
  const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const W = document.documentElement.clientWidth;
  const H = innerHeight;
  const issues = [];
  const styles = new Map();
  const cs = (el) => {
    let s = styles.get(el);
    if (!s) styles.set(el, (s = getComputedStyle(el)));
    return s;
  };
  const short = (el) => {
    const parts = [];
    for (let n = el, i = 0; n && n.nodeType === 1 && i < 3; n = n.parentElement, i++) {
      let s = n.tagName.toLowerCase();
      if (s === 'body' || s === 'html') break;
      if (n.id) {
        parts.unshift(`${s}#${n.id}`);
        break;
      }
      const cls = [...n.classList].filter((c) => !/^(is-|has-|js-)/.test(c)).slice(0, 2);
      if (cls.length) s += `.${cls.join('.')}`;
      parts.unshift(s);
    }
    return parts.join(' > ');
  };
  const locate = (el) => {
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.documentElement; n = n.parentElement) {
      let i = 1;
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === n.tagName) i++;
      parts.unshift(`${n.tagName.toLowerCase()}:nth-of-type(${i})`);
    }
    return parts.join('>');
  };
  const add = (severity, code, message, el, extra = {}) =>
    issues.push({ severity, code, message, selector: el ? short(el) : undefined, locator: el ? locate(el) : undefined, ...extra });
  const ownText = (el) => {
    let t = '';
    for (const n of el.childNodes) if (n.nodeType === 3) t += n.nodeValue;
    return t.replace(/\s+/g, ' ').trim();
  };
  const snip = (t) => (t.length > 44 ? `${t.slice(0, 42)}…` : t);
  const plural = (n, [one, few, many]) => {
    const a = n % 10;
    const b = n % 100;
    return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many;
  };
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE|OPTION|HEAD|META|LINK|BR|IFRAME|CANVAS|VIDEO|AUDIO|IMG|PICTURE|SOURCE|svg)$/;
  const all = [...document.body.querySelectorAll('*')].filter((el) => !SKIP.test(el.tagName) && !(el instanceof SVGElement) && !el.closest('[data-sharit-badge]'));
  const opacityOf = (el) => {
    let o = 1;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) o *= parseFloat(cs(n).opacity);
    return o;
  };
  const texts = [];
  for (const el of all) {
    const t = ownText(el);
    if (t.length < 2) continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 2 || r.height <= 2) continue;
    const s = cs(el);
    if (s.display === 'none') continue;
    texts.push({ el, t });
  }

  // 1. Прокрутка вбок и обрезанный текст.
  const clipped = (el) => {
    for (let n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      if (/(hidden|clip|auto|scroll)/.test(cs(n).overflowX)) return true;
      if (cs(n).position === 'fixed') return true;
    }
    return false;
  };
  const docW = document.documentElement.scrollWidth;
  if (docW > W + 1) {
    const culprits = [];
    let firstCulprit = null;
    for (const el of all) {
      const r = el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2 || cs(el).position === 'fixed') continue;
      if (r.right > W + 1 && !clipped(el)) {
        const p = el.parentElement;
        const pr = p && p !== document.body ? p.getBoundingClientRect() : null;
        if (pr && pr.right > W + 1 && !clipped(p)) continue;
        culprits.push(`${short(el)} (правый край ${Math.round(r.right)}px)`);
        if (!firstCulprit) firstCulprit = el;
        if (culprits.length >= 3) break;
      }
    }
    add('error', 'overflow-x', `Страница шире экрана на ${docW - W}px — появляется прокрутка вбок${culprits.length ? `. Виноваты: ${culprits.join('; ')}` : ''}`, firstCulprit);
  } else {
    const cut = texts.filter(({ el }) => {
      const r = el.getBoundingClientRect();
      return r.left < W - 1 && r.right > W + 4 && !clipped(el);
    });
    if (cut.length) add('error', 'text-cut', `Текст обрезан правым краем экрана: «${snip(cut[0].t)}»${cut.length > 1 ? ` и ещё ${cut.length - 1}` : ''}`, cut[0].el);
  }

  // 2. Невидимые блоки: анимация появления так и не сработала.
  const MENU = /(menu|nav|drawer|modal|popup|dialog|tooltip|dropdown|toast|lightbox|slide|swiper|carousel|tab|burger|overlay|offcanvas)/i;
  const invisible = texts.filter(({ el }) => {
    if (el.closest('header,nav,dialog,[role=dialog],[aria-hidden=true],[hidden],[role=tabpanel],details:not([open])')) return false;
    for (let n = el; n && n !== document.body; n = n.parentElement) if (MENU.test(typeof n.className === 'string' ? n.className : '') || MENU.test(n.id || '')) return false;
    return cs(el).visibility === 'hidden' || opacityOf(el) < 0.05;
  });
  if (invisible.length) {
    add('warning', 'invisible', `${invisible.length} ${plural(invisible.length, ['блок', 'блока', 'блоков'])} с текстом так и не ${invisible.length === 1 ? 'стал видимым' : 'стали видимыми'} — скорее всего, не сработала анимация появления. Например: «${snip(invisible[0].t)}». Текст должен быть виден и без анимации`, invisible[0].el);
  }

  // 3. Контраст текста: проходим страницу экран за экраном и смотрим, что лежит под текстом.
  const cv = document.createElement('canvas');
  cv.width = cv.height = 1;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  const colors = new Map();
  const rgba = (str) => {
    let v = colors.get(str);
    if (v) return v;
    cx.clearRect(0, 0, 1, 1);
    cx.fillStyle = '#000';
    cx.fillStyle = str;
    cx.fillRect(0, 0, 1, 1);
    const d = cx.getImageData(0, 0, 1, 1).data;
    v = [d[0], d[1], d[2], d[3] / 255];
    colors.set(str, v);
    return v;
  };
  const lum = (c) => {
    const f = (x) => {
      x /= 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const ratio = (a, b) => {
    const la = lum(a);
    const lb = lum(b);
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const blend = (top, bottom) => [0, 1, 2].map((i) => top[i] * top[3] + bottom[i] * (1 - top[3]));
  const hex = (c) => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  const ancestors = (el) => {
    const out = [];
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) out.push(n);
    return out;
  };
  const backgroundAt = (el, x, y) => {
    const stack = document.elementsFromPoint(x, y);
    const i = stack.indexOf(el);
    const below = i === -1 ? ancestors(el) : stack.slice(i);
    const layers = [];
    for (const n of below) {
      if (n instanceof SVGElement && n !== el) return null;
      if (/^(IMG|VIDEO|CANVAS|IFRAME|PICTURE)$/.test(n.tagName)) return null;
      const s = cs(n);
      if (s.backgroundImage && s.backgroundImage !== 'none') return null;
      const c = rgba(s.backgroundColor);
      if (c[3] > 0.01) {
        layers.push(c);
        if (c[3] > 0.99) break;
      }
    }
    let base = [255, 255, 255];
    for (let k = layers.length - 1; k >= 0; k--) base = blend(layers[k], base);
    return base;
  };
  const firstLine = (el) => {
    const tn = [...el.childNodes].find((n) => n.nodeType === 3 && n.nodeValue.trim());
    if (!tn) return null;
    const range = document.createRange();
    range.selectNodeContents(tn);
    const rects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    return rects[0] || null;
  };
  const contrastPairs = new Map();
  const small = [];
  const fontsUsed = new Map();
  const docH = document.documentElement.scrollHeight;
  const queue = texts
    .slice(0, 900)
    .map((x) => ({ ...x, top: x.el.getBoundingClientRect().top + scrollY }))
    .sort((a, b) => a.top - b.top);
  let qi = 0;
  for (let y = 0, screens = 0; y < docH && screens < 40 && qi < queue.length; y += Math.round(H * 0.85), screens++) {
    window.scrollTo(0, y);
    await frame();
    const sy = scrollY;
    while (qi < queue.length && queue[qi].top < sy + H * 0.85) {
      const { el, t } = queue[qi++];
      const s = cs(el);
      const size = parseFloat(s.fontSize);
      const family = s.fontFamily.split(',')[0].trim().replace(/^["']|["']$/g, '');
      const f = fontsUsed.get(family.toLowerCase()) || { name: family, cyr: false, el, count: 0 };
      f.count++;
      if (/[а-яё]/i.test(t)) f.cyr = true;
      fontsUsed.set(family.toLowerCase(), f);
      if (size < 12.95 && opacityOf(el) > 0.05) small.push({ el, t, size });
      if (s.visibility === 'hidden') continue;
      const op = opacityOf(el);
      if (op < 0.05) continue;
      if (s.webkitBackgroundClip === 'text' || s.backgroundClip === 'text') continue;
      if (el.closest('button:disabled,[aria-disabled=true],input:disabled')) continue;
      const line = firstLine(el);
      if (!line) continue;
      const x = Math.min(Math.max(line.left + Math.min(line.width, 40) / 2, 1), W - 2);
      const yy = line.top + line.height / 2;
      if (yy < 1 || yy > H - 2) continue;
      const bg = backgroundAt(el, x, yy);
      if (!bg) continue;
      const fg0 = rgba(s.color);
      const fg = blend([fg0[0], fg0[1], fg0[2], fg0[3] * op], bg);
      const r = ratio(fg, bg);
      const weight = parseInt(s.fontWeight, 10) || 400;
      const large = size >= 24 || (size >= 18.5 && weight >= 700);
      const need = large ? 3 : 4.5;
      if (r >= need - 0.05) continue;
      const key = `${hex(fg)}|${hex(bg)}|${large ? 1 : 0}`;
      const p = contrastPairs.get(key) || { fg: hex(fg), bg: hex(bg), ratio: r, need, large, count: 0, el, t };
      p.count++;
      contrastPairs.set(key, p);
    }
  }
  window.scrollTo(0, 0);
  await frame();
  const pairs = [...contrastPairs.values()].sort((a, b) => a.ratio - b.ratio).slice(0, 6);
  for (const p of pairs) {
    const sev = p.ratio < (p.large ? 2 : 3) ? 'error' : 'warning';
    add(
      sev,
      'contrast',
      `Плохо читается: «${snip(p.t)}» — ${p.fg} на ${p.bg}, контраст ${p.ratio.toFixed(1)}:1 (нужно от ${p.need}:1)${p.count > 1 ? `, таких мест ${p.count}` : ''}`,
      p.el
    );
  }
  if (small.length) {
    const min = Math.min(...small.map((s) => s.size));
    add('warning', 'small-text', `Мелкий текст ${Math.round(min * 10) / 10}px (меньше 13px): «${snip(small[0].t)}»${small.length > 1 ? ` и ещё ${small.length - 1}` : ''}`, small[0].el);
  }

  // 4. Длина строк (только на компьютере).
  if (!mobile) {
    let worst = null;
    for (const el of document.querySelectorAll('p,li,blockquote,dd,figcaption')) {
      const text = el.textContent.replace(/\s+/g, ' ').trim();
      if (text.length < 160) continue;
      const s = cs(el);
      const size = parseFloat(s.fontSize);
      const lh = s.lineHeight === 'normal' ? size * 1.25 : parseFloat(s.lineHeight);
      const h = el.getBoundingClientRect().height - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom);
      const lines = Math.round(h / lh);
      if (lines < 2) continue;
      const cpl = Math.round(text.length / lines);
      if (cpl > 92 && (!worst || cpl > worst.cpl)) worst = { el, cpl };
    }
    if (worst) add('warning', 'line-length', `Слишком длинные строки текста — около ${worst.cpl} знаков. Удобно до 70: ограничь ширину (max-width: 65ch)`, worst.el);
  }

  // 5. Кнопки и ссылки, по которым трудно попасть пальцем (только на телефоне).
  if (mobile) {
    const tiny = [];
    for (const el of document.querySelectorAll('a[href],button,select,textarea,input:not([type=hidden]):not([type=checkbox]):not([type=radio]),[role=button],summary')) {
      if (el.closest('[data-sharit-badge]')) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 2 || r.height <= 2) continue;
      const s = cs(el);
      if (s.visibility === 'hidden' || opacityOf(el) < 0.05) continue;
      if (r.bottom < 0 || r.left >= W || r.right <= 0) continue;
      const parent = el.parentElement;
      if (s.display === 'inline' && parent && ownText(parent).length > 0) continue; // ссылка внутри текста
      if (r.height < 32 || r.width < 32) tiny.push(el);
    }
    if (tiny.length) {
      const r = tiny[0].getBoundingClientRect();
      add('warning', 'tap-target', `${tiny.length} ${plural(tiny.length, ['ссылка или кнопка', 'ссылки или кнопки', 'ссылок или кнопок'])} меньше 32px — пальцем попасть трудно. Например ${short(tiny[0])} (${Math.round(r.width)}×${Math.round(r.height)}px)`, tiny[0]);
    }
  }

  // 6. Картинки: битые, растянутые, мыльные, без alt.
  const broken = [];
  let stretched = null;
  let blurry = null;
  let noAlt = 0;
  for (const img of document.images) {
    if (img.closest('[data-sharit-badge]')) continue;
    const src = img.currentSrc || img.src;
    if (!src) continue;
    if (!img.hasAttribute('alt')) noAlt++;
    if (img.complete && img.naturalWidth === 0) {
      broken.push({ src, el: img });
      continue;
    }
    const r = img.getBoundingClientRect();
    if (!img.naturalWidth || r.width < 24 || r.height < 24) continue;
    const fit = cs(img).objectFit;
    if (fit === 'fill' && !stretched) {
      const a1 = img.naturalWidth / img.naturalHeight;
      const a2 = r.width / r.height;
      if (Math.abs(a1 / a2 - 1) > 0.04) stretched = img;
    }
    if (!blurry && r.width > 240 && img.naturalWidth * 1.25 < r.width && !/\.svg(\?|$)/i.test(src)) blurry = { img, w: img.naturalWidth, rw: Math.round(r.width) };
  }
  if (stretched) add('warning', 'image-stretched', 'Картинка растянута и искажена. Добавь object-fit: cover (или задай нужные пропорции)', stretched);
  if (blurry) add('warning', 'image-blurry', `Картинка шириной ${blurry.w}px растянута до ${blurry.rw}px — будет мыльной`, blurry.img);
  if (noAlt) add('info', 'image-alt', `${noAlt} ${plural(noAlt, ['картинка', 'картинки', 'картинок'])} без alt — для поиска и незрячих добавь описание (alt="" у декоративных)`, null);

  // 7. Шрифты: подключён ли, загрузился ли, есть ли кириллица.
  const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-sans-serif|ui-serif|ui-monospace|ui-rounded|-apple-system|blinkmacsystemfont|math|emoji|fangsong|inherit|initial|arial|helvetica|helvetica neue|georgia|times new roman|times|verdana|tahoma|segoe ui|courier new|courier|trebuchet ms|impact|menlo|monaco|consolas|sf pro text|sf pro display)$/i;
  const coversCyr = (range) =>
    String(range || 'U+0-10FFFF')
      .split(',')
      .some((part) => {
        const m = /U\+([0-9a-f?]+)(?:-([0-9a-f]+))?/i.exec(part.trim());
        if (!m) return false;
        const lo = parseInt(m[1].replace(/\?/g, '0'), 16);
        const hi = m[2] ? parseInt(m[2], 16) : m[1].includes('?') ? parseInt(m[1].replace(/\?/g, 'f'), 16) : lo;
        return lo <= 0x430 && hi >= 0x430;
      });
  const faces = new Map();
  for (const f of document.fonts) {
    const fam = f.family.replace(/^["']|["']$/g, '').toLowerCase();
    const e = faces.get(fam) || { loaded: 0, error: 0, total: 0, cyr: false };
    e.total++;
    if (f.status === 'loaded') e.loaded++;
    if (f.status === 'error') e.error++;
    if (coversCyr(f.unicodeRange)) e.cyr = true;
    faces.set(fam, e);
  }
  const fonts = [];
  for (const [key, u] of fontsUsed) {
    if (GENERIC.test(key)) continue;
    const f = faces.get(key);
    fonts.push({ family: u.name, faces: f ? f.total : 0, loaded: f ? f.loaded : 0 });
    if (!f) add('warning', 'font-missing', `Шрифт «${u.name}» указан в CSS, но не подключён — вместо него показан запасной. Подключи его через Google Fonts`, u.el, { family: u.name });
    else if (f.loaded === 0 && f.error > 0) add('error', 'font-failed', `Шрифт «${u.name}» не загрузился — проверь ссылку на Google Fonts и название`, u.el, { family: u.name });
    else if (u.cyr && !f.cyr) add('error', 'font-no-cyrillic', `В шрифте «${u.name}» нет кириллицы — русский текст показан запасным шрифтом`, u.el, { family: u.name });
  }

  return {
    issues,
    broken: broken.map((b) => ({ src: b.src, selector: short(b.el), locator: locate(b.el) })),
    height: document.documentElement.scrollHeight,
    title: document.title,
    fonts,
  };
}

// ---------- сборка отчёта ----------
const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };

function mergeIssues(list) {
  const out = new Map();
  for (const it of list) {
    const key = `${it.page}|${it.code}|${it.message}|${it.selector || ''}`;
    const prev = out.get(key);
    if (prev) {
      for (const v of it.viewports || []) if (!prev.viewports.includes(v)) prev.viewports.push(v);
    } else out.set(key, { ...it, viewports: [...(it.viewports || [])] });
  }
  // Одна и та же проблема на компьютере и телефоне, но с разными цифрами — оставляем обе: так видно, где хуже.
  return [...out.values()].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || String(a.page).localeCompare(String(b.page)));
}

function where(it) {
  const v = (it.viewports || []).map((k) => VIEWPORTS[k]?.label).filter(Boolean);
  return [it.page, v.length === 2 ? 'компьютер и телефон' : v[0]].filter(Boolean).join(', ');
}

export function formatReport(result, { limit = 24 } = {}) {
  const { issues } = result;
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');
  const infos = issues.filter((i) => i.severity === 'info');
  const lines = [];
  const scope = result.pagesChecked?.length ? ` Проверены: ${result.pagesChecked.join(', ')}.` : '';
  if (!result.browser) lines.push(`Браузерная проверка недоступна (${result.browserError || 'нет браузера'}) — проверен только код.`);
  lines.push(errors.length || warnings.length ? `Найдено: ошибок ${errors.length}, замечаний ${warnings.length}.${scope}` : `Ошибок и замечаний нет.${scope}`);
  let shown = 0;
  const block = (title, list) => {
    if (!list.length) return;
    lines.push('', title);
    for (const it of list) {
      if (shown >= limit) {
        lines.push(`…и ещё ${list.length - list.indexOf(it)}`);
        break;
      }
      shown++;
      lines.push(`- [${where(it)}] ${it.message}${it.selector && !it.message.includes(it.selector) ? ` (${it.selector})` : ''}`);
    }
  };
  block('Ошибки — исправь обязательно:', errors);
  block('Замечания — исправь, если это не задумано:', warnings);
  block('К сведению:', infos);
  return lines.join('\n');
}

export function countIssues(issues) {
  const c = { errors: 0, warnings: 0, infos: 0 };
  for (const i of issues) {
    if (i.severity === 'error') c.errors++;
    else if (i.severity === 'warning') c.warnings++;
    else c.infos++;
  }
  return c;
}

// ---------- сама проверка ----------
export function createQA({ chromiumPath = process.env.CHROMIUM_PATH || '', concurrency = 2, log = () => {} } = {}) {
  let browserPromise = null;
  let lastError = '';
  const limit = semaphore(concurrency);

  async function getBrowser() {
    if (!browserPromise) {
      const pw = loadPlaywright();
      if (!pw) {
        lastError = 'не установлен Playwright: npm i playwright && npx playwright install chromium';
        throw new Error(lastError);
      }
      browserPromise = pw.chromium
        .launch({ executablePath: chromiumPath || undefined, args: ['--disable-dev-shm-usage', '--font-render-hinting=none'] })
        .then((b) => {
          b.on('disconnected', () => {
            browserPromise = null;
          });
          return b;
        })
        .catch((e) => {
          browserPromise = null;
          lastError = `браузер не запустился: ${String(e.message || e).split('\n')[0]}`;
          throw new Error(lastError);
        });
    }
    return browserPromise;
  }

  async function newContext(browser, key, site, blocked) {
    const vp = VIEWPORTS[key];
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.scale,
      isMobile: key === 'mobile',
      hasTouch: key === 'mobile',
      locale: 'ru-RU',
      timezoneId: 'Europe/Moscow',
      colorScheme: 'light',
    });
    await ctx.route('**/*', async (route) => {
      const url = route.request().url();
      let u;
      try {
        u = new URL(url);
      } catch {
        return route.abort('blockedbyclient');
      }
      if (u.origin === ORIGIN) {
        let p = null;
        try {
          p = resolveSitePath(u.pathname, site.has);
        } catch {
          p = null;
        }
        if (!p) return route.fulfill({ status: 404, contentType: 'text/html; charset=utf-8', body: notFoundPage() });
        const f = site.get(p);
        if (!f) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
        if (f.content != null) {
          const body = isHtml(p) ? prepareHtml(f.content, { mode: 'qa' }) : f.content;
          const headers = isHtml(p) ? { 'Content-Security-Policy': SANDBOX_CSP } : {};
          return route.fulfill({ status: 200, contentType: mimeFor(p), headers, body });
        }
        return route.fulfill({ status: 200, contentType: f.mime || mimeFor(p), body: f.data });
      }
      if (u.protocol === 'https:' && (!u.port || u.port === '443') && EXTERNAL_OK.has(u.hostname)) return route.continue();
      blocked.add(url);
      return route.abort('blockedbyclient');
    });
    return ctx;
  }

  async function shoot(page, key, height) {
    const vp = VIEWPORTS[key];
    const shots = [];
    await page.evaluate(() => window.scrollTo(0, 0));
    if (key === 'desktop') {
      const buf = await page.screenshot({ type: 'jpeg', quality: 80, scale: 'css', timeout: 15000 });
      shots.push({ viewport: key, kind: 'first-screen', label: `Компьютер ${vp.width}px, первый экран (как видит посетитель)`, width: vp.width, height: vp.height, data: buf });
    }
    const chunkCss = Math.floor(SHOT_MAX / vp.scale);
    const total = Math.max(height, vp.height);
    const parts = Math.min(SHOT_PARTS[key], Math.ceil(total / chunkCss));
    for (let i = 0; i < parts; i++) {
      const top = i * chunkCss;
      const h = Math.min(chunkCss, total - top);
      if (h < 40) break;
      const buf = await page.screenshot({ type: 'jpeg', quality: 72, fullPage: true, scale: 'device', clip: { x: 0, y: top, width: vp.width, height: h }, timeout: 20000 });
      const label =
        key === 'desktop'
          ? `Компьютер ${vp.width}px, вся страница (уменьшено вдвое), часть ${i + 1} из ${parts}: ${top}–${top + h}px`
          : `Телефон ${vp.width}px, вся страница, часть ${i + 1} из ${parts}: ${top}–${top + h}px`;
      shots.push({ viewport: key, kind: 'full', label, width: Math.round(vp.width * vp.scale), height: Math.round(h * vp.scale), data: buf });
    }
    if (parts * chunkCss < total) shots[shots.length - 1].label += ` (страница длиннее — показаны первые ${parts * chunkCss}px из ${total})`;
    return shots;
  }

  async function inspect(ctx, key, pagePath, { screenshots, thumb, blocked }) {
    const page = await ctx.newPage();
    const errors = [];
    const failed = [];
    page.on('pageerror', (e) => errors.push(String(e?.message || e).split('\n')[0].slice(0, 240)));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const t = m.text();
      if (/Failed to load resource|ERR_BLOCKED_BY_CLIENT|sandboxed|allow-same-origin/i.test(t)) return;
      errors.push(t.split('\n')[0].slice(0, 240));
    });
    page.on('requestfailed', (r) => {
      const f = r.failure()?.errorText || '';
      if (/ERR_BLOCKED_BY_CLIENT|ERR_ABORTED/.test(f)) return;
      failed.push({ url: r.url(), type: r.resourceType(), error: f });
    });
    page.on('response', (r) => {
      if (r.status() >= 400) failed.push({ url: r.url(), type: r.request().resourceType(), status: r.status() });
    });
    const out = { issues: [], shots: [], thumb: null, height: 0, title: '', fonts: [] };
    try {
      await page.goto(`${ORIGIN}/${pagePath}`, { waitUntil: 'load', timeout: 20000 });
    } catch (e) {
      out.issues.push({ severity: 'error', code: 'load-failed', message: `Страница не загрузилась: ${String(e.message || e).split('\n')[0]}` });
      await page.close().catch(() => {});
      return out;
    }
    await page.evaluate(revealPass).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
    let scan = null;
    try {
      scan = await page.evaluate(scanPage, { mobile: key === 'mobile' });
    } catch (e) {
      out.issues.push({ severity: 'info', code: 'scan-failed', message: `Не получилось проверить вёрстку: ${String(e.message || e).split('\n')[0]}` });
    }
    if (scan) {
      out.issues.push(...scan.issues);
      out.height = scan.height;
      out.title = scan.title;
      out.fonts = scan.fonts;
      for (const b of scan.broken) {
        if (blocked.has(b.src)) {
          out.issues.push({ severity: 'info', code: 'external-image', message: `Картинка с внешнего сайта не проверена: ${b.src.slice(0, 90)}. Надёжнее загрузить её в проект`, selector: b.selector, locator: b.locator });
        } else {
          const local = b.src.startsWith(ORIGIN) ? b.src.slice(ORIGIN.length + 1) : b.src;
          out.issues.push({ severity: 'error', code: 'broken-image', message: `Картинка не загрузилась: ${local.slice(0, 120)}`, selector: b.selector, locator: b.locator });
        }
      }
    }
    for (const e of [...new Set(errors)].slice(0, 5)) out.issues.push({ severity: 'error', code: 'js-error', message: `Ошибка в скрипте: ${e}` });
    const seen = new Set();
    for (const f of failed) {
      if (seen.has(f.url)) continue;
      seen.add(f.url);
      const local = f.url.startsWith(ORIGIN);
      const name = local ? f.url.slice(ORIGIN.length + 1) : f.url.slice(0, 100);
      if (f.type === 'image' && scan?.broken?.some((b) => b.src === f.url)) continue; // уже в broken-image
      if (local) out.issues.push({ severity: 'error', code: 'missing-file', message: `Файл не найден: ${name}${f.status ? ` (${f.status})` : ''}` });
      else if (/fonts\.(googleapis|gstatic)\.com/.test(f.url)) out.issues.push({ severity: 'info', code: 'net-fonts', message: 'Не удалось скачать шрифты Google — проверка шрифтов неполная' });
      else out.issues.push({ severity: 'warning', code: 'external-failed', message: `Внешний ресурс не загрузился: ${name}` });
    }
    if (thumb) {
      await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
      out.thumb = await page.screenshot({ type: 'jpeg', quality: 70, scale: 'device', timeout: 15000 }).catch(() => null);
    }
    if (screenshots) out.shots = await shoot(page, key, out.height).catch(() => []);
    await page.close().catch(() => {});
    return out;
  }

  // site: { files: {путь: текст}, assets: [пути], loadAsset(path) → {data, mime} }
  async function check(site, { page = 'index.html', screenshots = 'both', thumb = false, pages = null } = {}) {
    const started = Date.now();
    const issues = lintProject(site.files, site.assets).map((i) => ({ ...i, viewports: [] }));
    const all = new Set([...Object.keys(site.files), ...site.assets]);
    const has = (p) => all.has(p);
    const get = (p) => {
      if (Object.hasOwn(site.files, p)) return { content: site.files[p] };
      return site.loadAsset(p);
    };
    const htmlPages = Object.keys(site.files).filter(isHtml);
    const target = resolveSitePath(page || 'index.html', has);
    const toCheck = (pages || [target, ...htmlPages.filter((p) => p !== target)]).filter(Boolean).filter(isHtml).slice(0, MAX_PAGES);
    const result = { browser: false, browserError: '', issues: [], screenshots: [], thumb: null, pagesChecked: toCheck, page: target, ms: 0 };
    if (!toCheck.length) {
      result.issues = mergeIssues(issues);
      result.counts = countIssues(result.issues);
      return result;
    }
    const want = new Set(screenshots === 'both' ? ['desktop', 'mobile'] : screenshots === 'none' ? [] : [screenshots]);
    await limit(async () => {
      let browser;
      try {
        browser = await getBrowser();
      } catch (e) {
        result.browserError = e.message;
        return;
      }
      result.browser = true;
      const fontsByPage = {};
      for (const key of ['desktop', 'mobile']) {
        const blocked = new Set();
        const ctx = await newContext(browser, key, { has, get }, blocked);
        try {
          for (const p of toCheck) {
            const r = await inspect(ctx, key, p, { screenshots: p === target && want.has(key), thumb: thumb && key === 'desktop' && p === toCheck[0], blocked });
            for (const it of r.issues) issues.push({ ...it, page: p, viewports: [key] });
            result.screenshots.push(...r.shots.map((s) => ({ ...s, page: p })));
            if (r.thumb) result.thumb = r.thumb;
            if (key === 'desktop') fontsByPage[p] = r.fonts;
          }
        } catch (e) {
          log('qa', e);
          issues.push({ severity: 'info', code: 'qa-crashed', page: null, viewports: [key], message: `Проверка прервалась: ${String(e.message || e).split('\n')[0]}` });
        } finally {
          await ctx.close().catch(() => {});
        }
      }
      result.fonts = fontsByPage;
    });
    // Шрифт без кириллицы находят и разбор кода, и браузер — оставляем одну запись. Так же с битыми картинками.
    const seenFont = new Set();
    const missing = new Set(issues.filter((i) => i.code === 'missing-file').map((i) => (/«([^»]+)»/.exec(i.message) || [])[1]));
    const deduped = issues.filter((i) => {
      if (i.code === 'broken-image' && missing.has((/: (\S+)$/.exec(i.message) || [])[1])) return false;
      if (i.code !== 'font-no-cyrillic' && i.code !== 'net-fonts') return true;
      const k = `${i.code}|${(i.family || '').toLowerCase()}`;
      if (seenFont.has(k)) return false;
      seenFont.add(k);
      return true;
    });
    // Если шрифты Google не скачались, «шрифт не загрузился» — не вина сайта.
    const netFonts = deduped.some((i) => i.code === 'net-fonts');
    result.issues = mergeIssues(netFonts ? deduped.filter((i) => i.code !== 'font-failed') : deduped);
    result.counts = countIssues(result.issues);
    result.ms = Date.now() - started;
    return result;
  }

  return {
    check,
    async available() {
      try {
        await getBrowser();
        return true;
      } catch {
        return false;
      }
    },
    lastError: () => lastError,
    async close() {
      const b = browserPromise;
      browserPromise = null;
      if (b) await b.then((x) => x.close()).catch(() => {});
    },
  };
}
