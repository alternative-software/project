import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lintProject, visibleText } from '../server/lint.js';
import { cleanSite } from './helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const codes = (issues, severity) => issues.filter((i) => !severity || i.severity === severity).map((i) => i.code);

test('правильный сайт проходит без ошибок и замечаний', () => {
  assert.deepEqual(lintProject(cleanSite()), []);
});

test('демо-сайт «Опара» чистый, кроме напоминания о настоящих данных', () => {
  const dir = path.join(root, 'demo-sites/opara');
  const { files: names } = JSON.parse(fs.readFileSync(path.join(dir, 'demo.json'), 'utf8'));
  const files = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]));
  const issues = lintProject(files);
  assert.deepEqual(codes(issues), ['fill']);
  assert.ok(issues[0].fields.includes('Телефон'));
});

test('битые ссылки, абсолютные пути и якоря', () => {
  const site = cleanSite({ body: '<h1>Я</h1><a href="about.html">О нас</a><a href="#prices">Цены</a><a href="#">Пусто</a><img src="/assets/a.jpg" alt=""><a href="index.html#contacts">К</a><section id="real"></section>' });
  site['styles.css'] += '.x{background:url(img/bg.png)}';
  const issues = lintProject(site);
  assert.ok(issues.some((i) => i.code === 'missing-file' && /about\.html/.test(i.message)));
  assert.ok(issues.some((i) => i.code === 'missing-file' && /img\/bg\.png/.test(i.message) && i.page === 'styles.css'));
  assert.ok(issues.some((i) => i.code === 'absolute-path' && i.severity === 'error'));
  assert.ok(issues.some((i) => i.code === 'missing-anchor' && /prices/.test(i.message)));
  assert.ok(issues.some((i) => i.code === 'missing-anchor' && /contacts/.test(i.message)));
  assert.ok(issues.some((i) => i.code === 'dead-link'));
});

test('мета-теги, заголовки и язык', () => {
  const files = { 'index.html': '<html><head><title></title></head><body><h1>a</h1><h1>b</h1></body></html>' };
  const found = codes(lintProject(files));
  for (const c of ['no-lang', 'no-charset', 'no-viewport', 'no-title', 'no-description', 'no-favicon', 'no-og', 'many-h1']) assert.ok(found.includes(c), c);
  assert.equal(lintProject(files).find((i) => i.code === 'no-viewport').severity, 'error');
});

test('шрифты без кириллицы, иконки, заглушки, эмодзи', () => {
  const site = cleanSite({ body: '<h1>Привет 🚀</h1><p>Lorem ipsum dolor sit amet</p><p>[Название компании]</p><i data-lucide="pone"></i>' });
  site['index.html'] = site['index.html'].replace('</head>', '<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400&amp;family=Onest&display=swap" rel="stylesheet"></head>');
  const issues = lintProject(site);
  const font = issues.find((i) => i.code === 'font-no-cyrillic');
  assert.equal(font.family, 'Poppins');
  assert.ok(!issues.some((i) => i.code === 'font-no-cyrillic' && i.family === 'Onest'));
  assert.match(issues.find((i) => i.code === 'unknown-icon').message, /phone/);
  assert.equal(issues.filter((i) => i.code === 'placeholder').length, 2);
  assert.ok(issues.some((i) => i.code === 'emoji' && i.severity === 'warning'));
});

test('data-fill: одно напоминание на страницу со списком полей', () => {
  const site = cleanSite({ body: '<h1>a</h1><a href="tel:+79000000000" data-fill="Телефон">+7</a><span data-fill="Адрес">ул.</span><b data-fill="Телефон">x</b>' });
  const fill = lintProject(site).filter((i) => i.code === 'fill');
  assert.equal(fill.length, 1);
  assert.equal(fill[0].severity, 'info');
  assert.deepEqual(fill[0].fields, ['Телефон', 'Адрес']);
});

test('visibleText не видит скрипты, стили и SVG', () => {
  assert.equal(visibleText('<style>a{}</style><p>Привет,&nbsp;мир</p><script>x()</script><svg><text>t</text></svg>'), 'Привет, мир');
});
