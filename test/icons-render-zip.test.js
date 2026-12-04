import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { expandIcons, unknownIcons, suggestIcons, hasIcon, iconCount, brandNames } from '../server/icons.js';
import { prepareHtml, resolveSitePath, badgeHtml } from '../server/render.js';
import { buildZip, zipName } from '../server/zip.js';
import { tinyPng } from './helpers.js';

test('библиотека иконок загружена', () => {
  assert.ok(iconCount() > 1500);
  assert.ok(hasIcon('phone'));
  assert.ok(hasIcon('brand-telegram'));
  assert.ok(!hasIcon('brand-myspace'));
  assert.ok(brandNames().includes('discord'));
});

test('expandIcons превращает <i data-lucide> в SVG и сохраняет нужные атрибуты', () => {
  const out = expandIcons('<p><i data-lucide="phone" class="ic" stroke-width="1.5" aria-label="Позвонить"></i> звонок</p>');
  assert.match(out, /^<p><svg [^>]*class="lucide lucide-phone ic"/);
  assert.match(out, /stroke-width="1.5"/);
  assert.match(out, /role="img"/);
  assert.doesNotMatch(out, /data-lucide/);
  assert.match(out, /<\/svg> звонок<\/p>$/);

  const brand = expandIcons('<i data-lucide="brand-telegram"></i>');
  assert.match(brand, /fill="currentColor" stroke="none"/);
  assert.match(brand, /aria-hidden="true"/);

  const unknown = '<i data-lucide="no-such-icon"></i>';
  assert.equal(expandIcons(unknown), unknown);
});

test('unknownIcons и suggestIcons помогают агенту исправить имя', () => {
  assert.deepEqual(unknownIcons('<i data-lucide="phone"></i><i data-lucide="pone"></i><i data-lucide="brand-telegram"></i>'), ['pone']);
  assert.ok(suggestIcons('pone').includes('phone'));
  assert.ok(suggestIcons('telegram').includes('brand-telegram'));
});

test('prepareHtml: превью получает мост, проверка — быстрые анимации, выгрузка — только SVG', () => {
  const html = '<!doctype html><html><head><title>t</title></head><body><i data-lucide="check"></i></body></html>';
  const preview = prepareHtml(html, { mode: 'preview' });
  assert.match(preview, /x\.sharit=1/);
  assert.match(preview, /localStorage/);
  assert.match(preview, /<svg /);
  const qa = prepareHtml(html, { mode: 'qa' });
  assert.match(qa, /__sharit_qa/);
  assert.doesNotMatch(qa, /x\.sharit=1/);
  const exported = prepareHtml(html, { mode: 'export' });
  assert.doesNotMatch(exported, /<script>/);
  assert.match(exported, /<svg /);
  const withBadge = prepareHtml(html, { mode: 'sandboxed', badge: true, appUrl: 'https://sharit.example' });
  assert.match(withBadge, /data-sharit-badge[\s\S]*<\/body>/);
  assert.match(badgeHtml('https://sharit.example/'), /href="https:\/\/sharit\.example\/\?ref=badge"/);
});

test('resolveSitePath находит страницу по адресу', () => {
  const files = new Set(['index.html', 'about.html', 'blog/index.html', 'assets/a b.jpg']);
  const has = (p) => files.has(p);
  assert.equal(resolveSitePath('', has), 'index.html');
  assert.equal(resolveSitePath('about', has), 'about.html');
  assert.equal(resolveSitePath('about.html', has), 'about.html');
  assert.equal(resolveSitePath('blog/', has), 'blog/index.html');
  assert.equal(resolveSitePath('blog', has), 'blog/index.html');
  assert.equal(resolveSitePath('assets/a%20b.jpg', has), 'assets/a b.jpg');
  assert.equal(resolveSitePath('../index.html', has), null);
  assert.equal(resolveSitePath('nope.html', has), null);
});

test('buildZip: готовые SVG, картинки как есть, без DESIGN.md и с README', () => {
  const png = tinyPng();
  const zip = buildZip({
    title: 'Опара',
    date: new Date('2026-12-04T12:00:00Z'),
    files: [
      { path: 'index.html', content: '<html><body><i data-lucide="phone"></i></body></html>' },
      { path: 'styles.css', content: 'body{}' },
      { path: 'DESIGN.md', content: '# заметки' },
      { path: 'assets/photo.png', data: png },
    ],
  });
  const entries = unzipSync(new Uint8Array(zip));
  assert.deepEqual(Object.keys(entries).sort(), ['README.txt', 'assets/photo.png', 'index.html', 'styles.css']);
  const index = strFromU8(entries['index.html']);
  assert.match(index, /<svg /);
  assert.doesNotMatch(index, /sharit=1/);
  assert.deepEqual(Buffer.from(entries['assets/photo.png']), png);
  assert.match(strFromU8(entries['README.txt']), /Опара/);
  assert.equal(zipName('Пекарня «Опара»', 'abc'), 'pekarnya-opara.zip');
  assert.equal(zipName('!!!', 'abc'), 'abc.zip');
});
