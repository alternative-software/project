// Проверка в настоящем Chromium. Если браузера нет (не установлен Playwright), тесты пропускаются.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQA, formatReport } from '../server/qa.js';
import { cleanSite } from './helpers.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const qa = createQA();
let ready = false;

before(async () => {
  ready = await qa.available();
});
after(() => qa.close());

const site = (files, assets = {}) => ({
  files,
  assets: Object.keys(assets),
  loadAsset: (p) => assets[p] || null,
});

test('демо-сайт «Опара» проходит проверку на компьютере и телефоне', { timeout: 90_000 }, async (t) => {
  if (!ready) return t.skip(`нет браузера: ${qa.lastError()}`);
  const dir = path.join(root, 'demo-sites/opara');
  const { files: names } = JSON.parse(fs.readFileSync(path.join(dir, 'demo.json'), 'utf8'));
  const files = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]));
  const r = await qa.check(site(files), { screenshots: 'both', thumb: true });
  assert.equal(r.browser, true);
  assert.equal(r.counts.errors, 0, formatReport(r));
  assert.equal(r.counts.warnings, 0, formatReport(r));
  assert.deepEqual([...new Set(r.screenshots.map((s) => s.viewport))].sort(), ['desktop', 'mobile']);
  assert.ok(r.thumb?.length > 1000, 'есть обложка для списка проектов');
});

test('проверка находит то, что видно только в браузере', { timeout: 90_000 }, async (t) => {
  if (!ready) return t.skip(`нет браузера: ${qa.lastError()}`);
  const files = cleanSite({
    body: [
      '<h1>Проверка</h1>',
      '<div style="width:1800px;height:20px;background:#eee">слишком широкий блок</div>',
      '<p style="color:#d6d6d6;background:#fff;font-size:16px">Светло-серый текст, который почти не видно на белом фоне.</p>',
      '<img src="assets/bad.png" alt="Битая картинка" width="200" height="100">',
      '<script>window.noSuchFunction()</script>',
    ].join(''),
  });
  const assets = { 'assets/bad.png': { data: Buffer.from('это не картинка, а текст'), mime: 'image/png' } };
  const r = await qa.check(site(files, assets), { screenshots: 'none' });
  const codes = new Set(r.issues.map((i) => i.code));
  for (const c of ['overflow-x', 'contrast', 'broken-image', 'js-error']) assert.ok(codes.has(c), `${c}\n${formatReport(r)}`);
  // На компьютере и телефоне вылезает на разное число пикселей — это две записи.
  const overflow = r.issues.filter((i) => i.code === 'overflow-x');
  assert.deepEqual(overflow.flatMap((i) => i.viewports).sort(), ['desktop', 'mobile']);
  assert.match(overflow.find((i) => i.viewports.includes('mobile')).message, /шире экрана на 1410px[\s\S]*правый край 1800px/);
  assert.match(formatReport(r), /Ошибка в скрипте/);
});
