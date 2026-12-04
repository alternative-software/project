// Иконки на сайтах: агент пишет <i data-lucide="scissors"></i>, а при показе и выгрузке
// мы подставляем настоящую SVG из библиотеки Lucide (ISC) и логотипы соцсетей simple-icons (CC0).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let lib = null;

function load() {
  if (!lib) {
    const data = JSON.parse(fs.readFileSync(path.join(here, 'icons.json'), 'utf8'));
    lib = { icons: data.icons, brands: data.brands || {} };
  }
  return lib;
}

export function hasIcon(name) {
  const { icons, brands } = load();
  if (name.startsWith('brand-')) return Object.hasOwn(brands, name.slice(6));
  return Object.hasOwn(icons, name);
}

export function brandNames() {
  return Object.keys(load().brands);
}

export function iconCount() {
  return Object.keys(load().icons).length;
}

const TAG = /<i\b([^>]*?)\sdata-lucide\s*=\s*(["'])([a-z0-9-]+)\2([^>]*?)\/?>(\s*<\/i>)?/gi;
const ATTR = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const KEEP = /^(class|style|id|role|width|height|stroke-width|title|aria-[a-z-]+|data-[a-z0-9-]+)$/i;

function parseAttrs(s) {
  const out = [];
  for (const m of s.matchAll(ATTR)) {
    const name = m[1];
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    out.push([name.toLowerCase(), value]);
  }
  return out;
}

const escAttr = (v) => String(v).replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

export function iconSvg(name, attrs = []) {
  const { icons, brands } = load();
  const brand = name.startsWith('brand-');
  const key = brand ? name.slice(6) : name;
  const inner = brand ? (brands[key] ? `<path d="${brands[key]}"/>` : null) : icons[key];
  if (inner == null) return null;
  const map = new Map();
  for (const [k, v] of attrs) if (KEEP.test(k) && k !== 'data-lucide') map.set(k, v);
  const cls = `lucide lucide-${name}${map.has('class') ? ' ' + map.get('class') : ''}`;
  map.delete('class');
  const width = map.get('width') || '24';
  const height = map.get('height') || '24';
  map.delete('width');
  map.delete('height');
  const strokeWidth = map.get('stroke-width') || '2';
  map.delete('stroke-width');
  const labelled = map.has('aria-label') || map.has('title');
  const paint = brand
    ? 'fill="currentColor" stroke="none"'
    : `fill="none" stroke="currentColor" stroke-width="${escAttr(strokeWidth)}" stroke-linecap="round" stroke-linejoin="round"`;
  const extra = [...map].map(([k, v]) => ` ${k}="${escAttr(v)}"`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${escAttr(width)}" height="${escAttr(height)}" viewBox="0 0 24 24" ${paint} class="${escAttr(cls)}"${labelled ? ' role="img"' : ' aria-hidden="true"'}${extra}>${inner}</svg>`;
}

// Заменяет все <i data-lucide="…"></i> на SVG. Неизвестные имена оставляет как есть — их покажет проверка.
export function expandIcons(html) {
  if (!html.includes('data-lucide')) return html;
  return html.replace(TAG, (whole, before, _q, name, after) => {
    const svg = iconSvg(name.toLowerCase(), parseAttrs(`${before} ${after}`));
    return svg || whole;
  });
}

export function unknownIcons(html) {
  const missing = new Set();
  for (const m of html.matchAll(TAG)) if (!hasIcon(m[3].toLowerCase())) missing.add(m[3]);
  return [...missing];
}

function distance(a, b) {
  if (Math.abs(a.length - b.length) > 3) return 99;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

// Похожие существующие иконки — подсказка агенту, если он ошибся в имени.
export function suggestIcons(name, limit = 5) {
  const { icons, brands } = load();
  const all = [...Object.keys(icons), ...Object.keys(brands).map((b) => `brand-${b}`)];
  const words = name.split('-').filter((w) => w.length > 2);
  const scored = [];
  for (const candidate of all) {
    const d = distance(name, candidate);
    let score = d <= 2 ? d : 99;
    if (score === 99 && words.length) {
      const hits = words.filter((w) => candidate.split('-').includes(w)).length;
      if (hits) score = 10 - hits + candidate.length / 100;
    }
    if (score < 99) scored.push([score, candidate]);
  }
  return scored
    .sort((x, y) => x[0] - y[0] || x[1].length - y[1].length)
    .slice(0, limit)
    .map((x) => x[1]);
}
