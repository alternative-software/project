// Выгрузка проекта в ZIP: HTML с готовыми SVG вместо <i data-lucide>, плюс все картинки.
import { zipSync, strToU8 } from 'fflate';
import { isHtml, sortPaths, slugify } from './files.js';
import { prepareHtml } from './render.js';

const README = (title, date) => `${title}

Сайт собран в Шарите ${date}. Это обычные статические файлы: HTML, CSS и картинки.

Как открыть: распакуй архив и открой index.html в браузере.
Как выложить бесплатно: перетащи папку на app.netlify.com/drop, или загрузи файлы
в репозиторий GitHub и включи GitHub Pages (Settings → Pages).

Иконки: Lucide (ISC, lucide.dev). Логотипы соцсетей: simple-icons (CC0).
`;

// files: [{ path, content?: string, data?: Uint8Array }]
export function buildZip({ title = 'Сайт', files, date = new Date() }) {
  const entries = {};
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const p of sortPaths([...byPath.keys()])) {
    const f = byPath.get(p);
    if (p === 'DESIGN.md') continue; // рабочие заметки агента, не часть сайта
    if (f.content != null) {
      const text = isHtml(p) ? prepareHtml(f.content, { mode: 'export' }) : f.content;
      entries[p] = [strToU8(text), { level: 6 }];
    } else if (f.data) {
      // картинки уже сжаты — второй раз не жмём
      entries[p] = [new Uint8Array(f.data.buffer, f.data.byteOffset, f.data.byteLength), { level: 0 }];
    }
  }
  const stamp = date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  entries['README.txt'] = [strToU8(README(title, stamp)), { level: 6 }];
  return Buffer.from(zipSync(entries, { mtime: date }));
}

// Имя архива: латиница, цифры и дефисы.
export function zipName(title, slug) {
  return `${slugify(title) || slug || 'site'}.zip`;
}
