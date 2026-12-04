// Сборка интерфейса: иконки для UI из библиотеки Lucide + бандл esbuild (CodeMirror и модули из src/).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, context } from 'esbuild';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_ICONS = `arrow-left arrow-up arrow-right plus x check chevron-down chevron-right chevron-up loader-circle square paperclip
image image-plus upload download globe external-link copy refresh-cw rotate-ccw history monitor smartphone file file-code
file-text braces paintbrush file-image folder pencil trash-2 circle-alert triangle-alert info circle-check eye search play
ticket panel-bottom message-square code brain list-checks circle-stop file-plus file-pen file-x file-search wrench
ellipsis-vertical link house zap folder-open shield-check badge-check scan-eye`.split(/\s+/);

const lib = JSON.parse(fs.readFileSync(path.join(root, 'server/icons.json'), 'utf8'));
const picked = Object.fromEntries(UI_ICONS.map((n) => [n, lib.icons[n]]));
fs.mkdirSync(path.join(root, 'src/generated'), { recursive: true });
fs.writeFileSync(path.join(root, 'src/generated/icons.js'), `// Сгенерировано scripts/build.mjs из Lucide (ISC).\nexport default ${JSON.stringify(picked)};\n`);

const options = {
  entryPoints: [path.join(root, 'src/main.js')],
  bundle: true,
  minify: true,
  format: 'esm',
  target: 'es2022',
  outfile: path.join(root, 'public/dist/app.js'),
  legalComments: 'none',
  logLevel: 'info',
};

if (process.argv.includes('--watch')) {
  const ctx = await context({ ...options, minify: false, sourcemap: 'inline' });
  await ctx.watch();
  console.log('Слежу за src/…');
} else {
  await build(options);
}
