import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePath, checkTextFile, slugify, assetName, imageSize, diffStat, sortPaths, isTextPath, isAssetPath, mimeFor, FileError, LIMITS } from '../server/files.js';
import { tinyPng } from './helpers.js';

test('normalizePath приводит путь к виду папка/файл', () => {
  assert.equal(normalizePath('index.html'), 'index.html');
  assert.equal(normalizePath('./css/site.css'), 'css/site.css');
  assert.equal(normalizePath('/assets//photo.jpg'), 'assets/photo.jpg');
  assert.equal(normalizePath('assets\\logo.png'), 'assets/logo.png');
});

test('normalizePath отказывает во всём подозрительном', () => {
  for (const bad of ['', '../secret.html', 'a/../../b.html', 'a/./b.html', 'нет-латиницы.html', 'file', 'a/b/c/d/e.html', 'x'.repeat(170) + '.html', '.env.html', 'with space.html']) {
    assert.throws(() => normalizePath(bad), FileError, bad);
  }
  assert.throws(() => normalizePath(42), FileError);
});

test('типы файлов: текст и картинки', () => {
  assert.ok(isTextPath('index.html'));
  assert.ok(isTextPath('favicon.svg'));
  assert.ok(!isTextPath('photo.jpg'));
  assert.ok(isAssetPath('photo.webp'));
  assert.equal(mimeFor('styles.css'), 'text/css; charset=utf-8');
  assert.equal(mimeFor('a.unknown'), 'application/octet-stream');
});

test('checkTextFile проверяет тип и размер', () => {
  assert.deepEqual(checkTextFile('index.html', 'привет'), { path: 'index.html', size: 12 });
  assert.throws(() => checkTextFile('photo.png', 'x'), /картинка или шрифт/);
  assert.throws(() => checkTextFile('archive.zip', 'x'), /не поддерживается/);
  assert.throws(() => checkTextFile('index.html', null), /строкой/);
  assert.throws(() => checkTextFile('big.html', 'x'.repeat(LIMITS.maxTextBytes + 1)), /раздели/);
});

test('slugify переводит кириллицу в латиницу', () => {
  assert.equal(slugify('Фото хлеба №1'), 'foto-hleba-1');
  assert.equal(slugify('  Пекарня «Опара»  '), 'pekarnya-opara');
  assert.equal(slugify('Щука и ёж'), 'schuka-i-ezh');
  assert.equal(slugify('!!!'), '');
  assert.equal(slugify('очень длинное название пекарни на петроградской', 10), 'ochen-dlin');
});

test('assetName даёт безопасное имя и не перезаписывает чужие файлы', () => {
  const taken = new Set(['assets/foto.jpg']);
  assert.equal(assetName('Фото.JPG', 'image/jpeg', taken), 'assets/foto-2.jpg');
  assert.equal(assetName('', 'image/png', new Set()), 'assets/photo.png');
  assert.equal(assetName('...', 'image/webp', new Set()), 'assets/photo.webp');
  assert.throws(() => assetName('a.pdf', 'application/pdf', new Set()), FileError);
});

test('imageSize читает размеры из заголовка', () => {
  assert.deepEqual(imageSize(tinyPng(640, 480)), { width: 640, height: 480 });
  const gif = Buffer.from('GIF89a\x20\x00\x10\x00\x00\x00\x00\x00', 'latin1');
  assert.deepEqual(imageSize(gif), { width: 32, height: 16 });
  assert.equal(imageSize(Buffer.from('не картинка')), null);
});

test('diffStat считает добавленные и удалённые строки', () => {
  assert.deepEqual(diffStat('', 'a\nb'), { added: 2, removed: 0 });
  assert.deepEqual(diffStat('a\nb\nc', 'a\nc\nd'), { added: 1, removed: 1 });
  assert.deepEqual(diffStat('a\na', 'a'), { added: 0, removed: 1 });
});

test('sortPaths: главная первой, DESIGN.md и картинки в конце', () => {
  assert.deepEqual(sortPaths(['DESIGN.md', 'assets/a.jpg', 'script.js', 'styles.css', 'about.html', 'index.html', 'favicon.svg']), [
    'index.html',
    'about.html',
    'styles.css',
    'script.js',
    'favicon.svg',
    'assets/a.jpg',
    'DESIGN.md',
  ]);
});
