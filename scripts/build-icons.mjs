// Собирает server/icons.json из пакета lucide-static (ISC): имя иконки → внутренняя разметка SVG.
// Запуск: node scripts/build-icons.mjs <путь к node_modules/lucide-static>
import fs from 'node:fs';
import path from 'node:path';

const src = process.argv[2];
if (!src || !fs.existsSync(path.join(src, 'icons'))) {
  console.error('Укажи путь к lucide-static: node scripts/build-icons.mjs ./node_modules/lucide-static');
  process.exit(1);
}
const version = JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')).version;
const out = {};
for (const file of fs.readdirSync(path.join(src, 'icons')).sort()) {
  if (!file.endsWith('.svg')) continue;
  const svg = fs.readFileSync(path.join(src, 'icons', file), 'utf8');
  const inner = svg
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/^[\s\S]*?<svg[^>]*>/, '')
    .replace(/<\/svg>\s*$/, '')
    .replace(/\s*\n\s*/g, '')
    .replace(/\s+\/>/g, '/>')
    .trim();
  out[file.slice(0, -4)] = inner;
}
const target = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../server/icons.json');
fs.writeFileSync(target, JSON.stringify({ version, license: 'ISC, lucide.dev', icons: out }));
console.log(`icons: ${Object.keys(out).length}, ${(fs.statSync(target).size / 1024).toFixed(0)} KB → ${target}`);
