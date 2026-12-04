// Файлы проекта: проверка путей, типы, лимиты. Файлы живут в базе, а не на диске,
// поэтому агент физически не может выйти за пределы своего проекта.

export const LIMITS = {
  maxFiles: 80,
  maxTextBytes: 400_000, // один текстовый файл
  maxTotalText: 2_500_000, // все текстовые файлы проекта
  maxAssetBytes: 8_000_000, // одна картинка
  maxAssets: 40,
};

const TEXT_TYPES = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  webmanifest: 'application/manifest+json; charset=utf-8',
};

const BINARY_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
  woff: 'font/woff',
};

export class FileError extends Error {
  constructor(message) {
    super(message);
    this.code = 'bad_file';
  }
}

const SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

// Приводит путь к виду «папка/файл.ext» и отказывает во всём подозрительном.
export function normalizePath(input) {
  if (typeof input !== 'string') throw new FileError('Путь к файлу должен быть строкой');
  let p = input.trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  p = p.replace(/^\/+/, '').replace(/\/{2,}/g, '/');
  if (!p) throw new FileError('Пустой путь к файлу');
  if (p.length > 160) throw new FileError('Слишком длинный путь');
  const parts = p.split('/');
  if (parts.length > 4) throw new FileError('Слишком глубокая вложенность папок (не больше трёх)');
  for (const part of parts) {
    if (part === '.' || part === '..') throw new FileError('В пути нельзя использовать «..»');
    if (!SEGMENT.test(part)) throw new FileError(`Недопустимое имя «${part}»: только латиница, цифры, точка, дефис и подчёркивание`);
  }
  if (!extOf(p)) throw new FileError('У файла должно быть расширение');
  return p;
}

export function extOf(p) {
  const m = /\.([a-z0-9]+)$/i.exec(p);
  return m ? m[1].toLowerCase() : '';
}

export function isTextPath(p) {
  return Object.hasOwn(TEXT_TYPES, extOf(p));
}

export function isAssetPath(p) {
  return Object.hasOwn(BINARY_TYPES, extOf(p));
}

export function mimeFor(p) {
  const ext = extOf(p);
  return TEXT_TYPES[ext] || BINARY_TYPES[ext] || 'application/octet-stream';
}

export function isHtml(p) {
  const ext = extOf(p);
  return ext === 'html';
}

// Проверка текстового файла перед записью.
export function checkTextFile(path, content) {
  const p = normalizePath(path);
  if (!isTextPath(p)) {
    const ext = extOf(p);
    if (isAssetPath(p)) throw new FileError(`Файл .${ext} — это картинка или шрифт; их загружает пользователь, писать текстом нельзя`);
    throw new FileError(`Тип .${ext} не поддерживается. Можно: ${Object.keys(TEXT_TYPES).join(', ')}`);
  }
  if (typeof content !== 'string') throw new FileError('Содержимое файла должно быть строкой');
  const size = Buffer.byteLength(content, 'utf8');
  if (size > LIMITS.maxTextBytes) throw new FileError(`Файл больше ${Math.round(LIMITS.maxTextBytes / 1000)} КБ — раздели его на части`);
  return { path: p, size };
}

const TRANSLIT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };

// «Фото хлеба» → «foto-hleba»: латиница, цифры и дефисы.
export function slugify(text, max = 48) {
  return String(text || '')
    .toLowerCase()
    .split('')
    .map((c) => (Object.hasOwn(TRANSLIT, c) ? TRANSLIT[c] : c))
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '');
}

// Безопасное имя для загруженной картинки: assets/<имя>.<ext>
export function assetName(original, mime, taken) {
  const extByMime = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
  const ext = extByMime[mime];
  if (!ext) throw new FileError('Можно загружать только картинки PNG, JPG, WEBP, GIF или AVIF');
  let base = slugify(String(original || 'photo').replace(/\.[^.]*$/, ''), 40);
  if (!base) base = 'photo';
  let name = `assets/${base}.${ext}`;
  for (let i = 2; taken.has(name); i++) name = `assets/${base}-${i}.${ext}`;
  return name;
}

// Размер картинки по заголовку файла (PNG, JPEG, GIF, WEBP) — чтобы агент знал пропорции фото.
export function imageSize(buf) {
  try {
    if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'GIF') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    if (buf.length > 30 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
      const kind = buf.toString('ascii', 12, 16);
      if (kind === 'VP8X') return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
      if (kind === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      if (kind === 'VP8L') {
        const b = buf.readUInt32LE(21);
        return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
      }
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buf[i + 1];
        const len = buf.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
        }
        i += 2 + len;
      }
    }
  } catch {
    // битый файл — размер неизвестен
  }
  return null;
}

// Сравнение двух версий текста: сколько строк добавлено и удалено (для «+120 −4» в интерфейсе).
export function diffStat(before, after) {
  const a = before ? before.split('\n') : [];
  const b = after ? after.split('\n') : [];
  const count = new Map();
  for (const line of a) count.set(line, (count.get(line) || 0) + 1);
  let added = 0;
  for (const line of b) {
    const n = count.get(line) || 0;
    if (n > 0) count.set(line, n - 1);
    else added++;
  }
  let removed = 0;
  for (const n of count.values()) removed += n;
  return { added, removed };
}

// Порядок файлов в дереве: сначала index.html, потом остальные страницы, стили, скрипты, остальное.
export function sortPaths(paths) {
  const rank = (p) => {
    if (p === 'index.html') return 0;
    if (p === 'DESIGN.md') return 9;
    const ext = extOf(p);
    if (p.startsWith('assets/')) return 8;
    if (ext === 'html') return 1;
    if (ext === 'css') return 2;
    if (ext === 'js' || ext === 'mjs') return 3;
    return 5;
  };
  return [...paths].sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));
}
