import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOutput, parseEdits, applyEdits, safeJsonForScript, extractTitle, extractDescription, looksLikeHtml } from '../server/protocol.js';

const SITE = `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>Борода &amp; Ко</title>
<meta name="description" content="Барбершоп в Казани">
<style>
  :root { --accent: #e0b354; }
  h1 { color: var(--accent); }
</style>
</head>
<body>
  <h1>Привет</h1>
  <p>Подсказки: это слово внутри сайта не должно пропасть</p>
</body>
</html>`;

const F = '```';

test('ответ + полный html + подсказки', () => {
  const raw = `Готово! Держи сайт.\n\n${F}html\n${SITE}\n${F}\n\nПОДСКАЗКИ: Поменяй цвет | Добавь отзывы | Как заработать?`;
  const r = parseOutput(raw);
  assert.equal(r.reply, 'Готово! Держи сайт.');
  assert.equal(r.html, SITE);
  assert.equal(r.edits, null);
  assert.deepEqual(r.suggestions, ['Поменяй цвет', 'Добавь отзывы', 'Как заработать?']);
});

test('слово «Подсказки» внутри кода не трогается', () => {
  const r = parseOutput(`Ок\n${F}html\n${SITE}\n${F}`);
  assert.match(r.html, /Подсказки: это слово внутри сайта/);
  assert.deepEqual(r.suggestions, []);
});

test('подсказки в markdown-жирном и с кавычками', () => {
  const r = parseOutput('Ок\n\n**ПОДСКАЗКИ:** «Сделай темнее» | "Добавь цены" | Опубликуй.');
  assert.deepEqual(r.suggestions, ['Сделай темнее', 'Добавь цены', 'Опубликуй']);
  assert.equal(r.reply, 'Ок');
});

test('html без ``` тоже находится', () => {
  const r = parseOutput(`Вот сайт:\n${SITE}\nПОДСКАЗКИ: a | b`);
  assert.equal(r.html, SITE);
  assert.equal(r.reply, 'Вот сайт:');
});

test('блок правок разбирается и применяется', () => {
  const raw = [
    'Перекрасил.',
    '',
    F + 'edit',
    '<<<<<<< SEARCH',
    '  :root { --accent: #e0b354; }',
    '=======',
    '  :root { --accent: #ff4d8d; }',
    '>>>>>>> REPLACE',
    '<<<<<<< SEARCH',
    '  <h1>Привет</h1>',
    '=======',
    '  <h1>Здарова</h1>',
    '>>>>>>> REPLACE',
    F,
    '',
    'ПОДСКАЗКИ: Ещё | Опубликуй',
  ].join('\n');
  const r = parseOutput(raw);
  assert.equal(r.reply, 'Перекрасил.');
  assert.equal(r.edits.length, 2);
  const { html, failed } = applyEdits(SITE, r.edits);
  assert.deepEqual(failed, []);
  assert.match(html, /--accent: #ff4d8d;/);
  assert.match(html, /<h1>Здарова<\/h1>/);
  assert.deepEqual(r.suggestions, ['Ещё', 'Опубликуй']);
});

test('правка с другими отступами и переносами применяется гибко', () => {
  const edits = parseEdits(
    [
      '<<<<<<< SEARCH',
      '<h1>',
      '   Привет',
      '</h1>',
      '=======',
      '<h1>Пока</h1>',
      '>>>>>>> REPLACE',
      '<<<<<<< SEARCH',
      '\t\th1 {   color: var(--accent); }',
      '=======',
      'h1 { color: red; }',
      '>>>>>>> REPLACE',
    ].join('\n')
  );
  const { html, failed } = applyEdits(SITE, edits);
  assert.deepEqual(failed, []);
  assert.match(html, /<h1>Пока<\/h1>/);
  assert.match(html, /h1 \{ color: red; \}/);
});

test('несовпавшая правка попадает в failed', () => {
  const { html, failed } = applyEdits(SITE, [{ search: '<h2>нет такого</h2>', replace: 'x' }, { search: '   ', replace: 'y' }]);
  assert.deepEqual(failed, [0, 1]);
  assert.equal(html, SITE);
});

test('заголовок, описание и проверка html', () => {
  assert.equal(extractTitle(SITE), 'Борода & Ко');
  assert.equal(extractDescription(SITE), 'Барбершоп в Казани');
  assert.ok(looksLikeHtml(SITE));
  assert.ok(!looksLikeHtml('просто текст'));
});

test('safeJsonForScript не даёт закрыть тег script', () => {
  const s = safeJsonForScript({ html: '</script><script>alert(1)</script> ' });
  assert.ok(!s.includes('</script>'));
  assert.ok(!s.includes('<'));
  assert.ok(!s.includes(' '));
  assert.equal(JSON.parse(s).html, '</script><script>alert(1)</script> ');
});
