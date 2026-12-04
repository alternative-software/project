import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JsonStringStreamer, extractStringField, sanitizeAssistantContent, validateInput, buildHistory, toolsFor, pickInlineTexts, createAgent } from '../server/agent.js';
import { scriptedClient, fakeStream } from '../server/demo.js';
import { memoryWorkspace, stubQA, cleanSite } from './helpers.js';

test('JsonStringStreamer восстанавливает файл из кусков JSON точь-в-точь', () => {
  const content = 'Строка с "кавычками", \\ обратным слэшем,\nпереносом\tтабом, эмодзи 🍞 и управляющим символом \u0001 — конец.';
  const json = JSON.stringify({ path: 'index.html', content, extra: 'хвост' });
  for (const size of [1, 2, 3, 7, 50, 1000]) {
    const s = new JsonStringStreamer('content');
    let out = '';
    for (let i = 0; i < json.length; i += size) out += s.push(json.slice(i, i + size));
    assert.equal(out, content, `кусками по ${size}`);
    assert.equal(s.push('ещё'), '');
  }
});

test('extractStringField ждёт, пока строка придёт целиком', () => {
  assert.equal(extractStringField('{"path":"ind', 'path'), null);
  assert.equal(extractStringField('{"path":"index.html","content":"<h', 'path'), 'index.html');
  assert.equal(extractStringField('{"path":"a\\"b.html"}', 'path'), 'a"b.html');
});

test('sanitizeAssistantContent: до блока fallback остаётся только текст', () => {
  const content = [
    { type: 'thinking', thinking: '…' },
    { type: 'text', text: 'начал' },
    { type: 'tool_use', id: 'a', name: 'write_file', input: {} },
    { type: 'fallback' },
    { type: 'text', text: 'продолжаю' },
    { type: 'tool_use', id: 'b', name: 'write_file', input: {} },
  ];
  const { content: out, dropped } = sanitizeAssistantContent(content);
  assert.deepEqual(out.map((b) => b.type), ['text', 'fallback', 'text', 'tool_use']);
  assert.deepEqual(dropped, ['a']);
  const plain = [{ type: 'text', text: 'x' }];
  assert.equal(sanitizeAssistantContent(plain).content, plain);
});

test('validateInput проверяет параметры инструментов', () => {
  assert.equal(validateInput('write_file', { path: 'a.html', content: '' }), null);
  assert.match(validateInput('write_file', { path: 'a.html' }), /content/);
  assert.match(validateInput('edit_file', { path: 'a', old_string: 'x', new_string: 'y', replace_all: 'да' }), /replace_all/);
  assert.equal(validateInput('check_site', {}), null);
  assert.match(validateInput('check_site', { screenshots: 'all' }), /screenshots/);
  assert.match(validateInput('read_file', []), /объектом/);
  assert.match(validateInput('rm_rf', {}), /Нет инструмента/);
});

test('инструменты: потоковые параметры, фотосток — только когда подключён', () => {
  assert.deepEqual(toolsFor({ photos: null }).map((t) => t.name), ['write_file', 'edit_file', 'read_file', 'delete_file', 'check_site']);
  assert.ok(toolsFor({ photos: {} }).some((t) => t.name === 'find_photos'));
  assert.ok(toolsFor({ photos: null }).every((t) => t.eager_input_streaming === true));
});

test('buildHistory склеивает реплики и начинает с человека', () => {
  const h = buildHistory([
    { role: 'assistant', text: 'старое' },
    { role: 'user', text: 'а' },
    { role: 'user', text: 'б' },
    { role: 'assistant', text: 'в' },
    { role: 'user', text: 'без ответа' },
  ]);
  assert.deepEqual(h, [
    { role: 'user', content: 'а\n\nб' },
    { role: 'assistant', content: 'в' },
  ]);
});

test('pickInlineTexts: маленький проект целиком, большой — только главное', () => {
  const small = [{ path: 'index.html', text: true, size: 10 }, { path: 'a.jpg', text: false, size: 99 }];
  assert.deepEqual(Object.keys(pickInlineTexts(small, () => 'x')), ['index.html']);
  const big = [
    { path: 'index.html', text: true, size: 40_000 },
    { path: 'styles.css', text: true, size: 30_000 },
    { path: 'about.html', text: true, size: 30_000 },
  ];
  assert.deepEqual(Object.keys(pickInlineTexts(big, () => 'x')), ['index.html', 'styles.css']);
});

function collect() {
  const events = [];
  return { events, onEvent: (e) => events.push(e), types: () => events.map((e) => e.type) };
}

test('агент пишет файлы, автопроверка находит ошибку, агент исправляет', async () => {
  const site = cleanSite();
  const seen = [];
  const client = scriptedClient(
    (messages, call) => {
      seen.push(structuredClone(messages));
      if (call === 0) {
        return {
          content: [
            { type: 'text', text: 'Делаю сайт.' },
            { type: 'tool_use', name: 'write_file', input: { path: 'index.html', content: site['index.html'] } },
            { type: 'tool_use', name: 'write_file', input: { path: 'favicon.svg', content: site['favicon.svg'] } },
          ],
        };
      }
      if (call === 1) return { content: [{ type: 'text', text: 'Готово.' }] };
      if (call === 2) return { content: [{ type: 'tool_use', name: 'write_file', input: { path: 'styles.css', content: site['styles.css'] } }] };
      return { content: [{ type: 'text', text: 'Подключил стили, всё на месте.' }] };
    },
    { delay: 0, chunk: 40 }
  );
  const qa = stubQA();
  const ws = memoryWorkspace();
  const ev = collect();
  const r = await createAgent({ client, qa }).run({ ws, request: 'Сделай сайт', model: 'test', onEvent: ev.onEvent });

  assert.equal(r.summary, 'Подключил стили, всё на месте.');
  assert.deepEqual([...ws.files.keys()].sort(), ['favicon.svg', 'index.html', 'styles.css']);
  assert.equal(ws.files.get('index.html'), site['index.html']);
  assert.deepEqual(r.changed.sort(), ['favicon.svg', 'index.html', 'styles.css']);
  // Первая автопроверка нашла отсутствующий styles.css и вернула агенту отчёт.
  const report = seen[2].at(-1).content[0].text;
  assert.match(report, /Автопроверка/);
  assert.match(report, /styles\.css/);
  assert.equal(qa.calls.length, 2);
  assert.deepEqual(r.steps.filter((s) => s.kind === 'check').map((s) => s.counts.errors), [1, 0]);
  // Код файла пришёл в интерфейс потоком, кусками, и собирается в исходный текст.
  const id = ev.events.find((e) => e.type === 'tool_path' && e.path === 'index.html').id;
  const streamed = ev.events.filter((e) => e.type === 'file_delta' && e.id === id).map((e) => e.text);
  assert.ok(streamed.length > 3);
  assert.equal(streamed.join(''), site['index.html']);
  // Файл дописан → «готов» → после конца ответа сохранён.
  const at = (type) => ev.events.findIndex((e) => e.type === type && e.id === id);
  assert.ok(at('tool_ready') > at('tool_path') && at('tool_ready') < at('tool_done'));
  assert.ok(ev.types().includes('check_result'));
});

test('ошибка правки возвращается агенту с подсказкой, файлы не трогаются', async () => {
  const seen = [];
  const before = '<h1>Привет</h1>\n<p>Текст</p>\n';
  const client = scriptedClient(
    (messages, call) => {
      seen.push(structuredClone(messages));
      if (call === 0) return { content: [{ type: 'tool_use', name: 'edit_file', input: { path: 'index.html', old_string: '<p>Текст </p>', new_string: '<p>Новый</p>' } }] };
      return { content: [{ type: 'text', text: 'Не нашёл, что менять.' }] };
    },
    { delay: 0 }
  );
  const ws = memoryWorkspace({ 'index.html': before });
  const r = await createAgent({ client, qa: stubQA() }).run({ ws, request: 'Поправь', model: 'test' });
  const result = seen[1].at(-1).content[0];
  assert.equal(result.is_error, true);
  assert.match(result.content, /Фрагмент не найден/);
  assert.match(result.content, /Похожее место/);
  assert.equal(ws.files.get('index.html'), before);
  assert.deepEqual(r.changed, []);
  assert.ok(r.steps.some((s) => s.kind === 'error'));
});

test('replace_all и неоднозначный фрагмент', async () => {
  const seen = [];
  const client = scriptedClient(
    (messages, call) => {
      seen.push(structuredClone(messages));
      if (call === 0) {
        return {
          content: [
            { type: 'tool_use', name: 'edit_file', input: { path: 'index.html', old_string: 'синий', new_string: 'зелёный' } },
            { type: 'tool_use', name: 'edit_file', input: { path: 'index.html', old_string: 'синий', new_string: 'зелёный', replace_all: true } },
          ],
        };
      }
      return { content: [{ type: 'text', text: 'Готово.' }] };
    },
    { delay: 0 }
  );
  const ws = memoryWorkspace(cleanSite({ body: '<h1>синий</h1><p>синий</p>' }));
  await createAgent({ client, qa: stubQA() }).run({ ws, request: 'Перекрась', model: 'test' });
  const [first, second] = seen[1].at(-1).content;
  assert.equal(first.is_error, true);
  assert.match(first.content, /2 раз/);
  assert.match(second.content, /замен 2/);
  assert.match(ws.files.get('index.html'), /<h1>зелёный<\/h1><p>зелёный<\/p>/);
});

// Поток, в котором параметры инструмента оборвались: строгий разбор должен это поймать.
function brokenStream() {
  const id = 'toolu_broken';
  const final = { model: 'test', content: [{ type: 'tool_use', id, name: 'write_file', input: {} }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 1 } };
  async function* events() {
    yield { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id, name: 'write_file', input: {} } };
    yield { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"index.html","content":"<html' } };
    yield { type: 'content_block_stop', index: 0 };
  }
  const it = events();
  return { [Symbol.asyncIterator]: () => it, finalMessage: async () => final };
}

test('оборванные параметры: инструмент не запускается, агент получает INVALID_JSON', async () => {
  const seen = [];
  let call = 0;
  const client = {
    beta: {
      messages: {
        stream(params) {
          seen.push(structuredClone(params.messages));
          return call++ === 0 ? brokenStream() : fakeStream({ content: [{ type: 'text', text: 'Повторю иначе.' }] }, { delay: 0 });
        },
      },
    },
  };
  const ws = memoryWorkspace();
  const r = await createAgent({ client, qa: stubQA() }).run({ ws, request: 'Сделай', model: 'test' });
  assert.equal(ws.files.size, 0);
  const result = seen[1].at(-1).content[0];
  assert.equal(result.is_error, true);
  assert.match(result.content, /INVALID_JSON/);
  assert.equal(r.summary, 'Повторю иначе.');
});

test('обрыв на лимите длины: инструменты не выполняются', async () => {
  const seen = [];
  const client = scriptedClient(
    (messages, call) => {
      seen.push(structuredClone(messages));
      if (call === 0) return { stop_reason: 'max_tokens', content: [{ type: 'tool_use', name: 'write_file', input: { path: 'index.html', content: '<html>' } }] };
      return { content: [{ type: 'text', text: 'Понял, пишу короче.' }] };
    },
    { delay: 0 }
  );
  const ws = memoryWorkspace();
  const ev = collect();
  await createAgent({ client, qa: stubQA() }).run({ ws, request: 'Сделай', model: 'test', onEvent: ev.onEvent });
  assert.equal(ws.files.size, 0);
  assert.match(seen[1].at(-1).content[0].content, /оборвался/);
  assert.ok(ev.events.some((e) => e.type === 'tool_done' && e.ok === false));
});

test('после переключения модели отменённые инструменты не выполняются', async () => {
  const client = scriptedClient(
    (messages, call) => {
      if (call === 0) {
        return {
          content: [
            { type: 'tool_use', name: 'write_file', input: { path: 'old.html', content: 'x' } },
            { type: 'fallback' },
            { type: 'text', text: 'Начинаю заново.' },
          ],
          stop_reason: 'end_turn',
        };
      }
      return { content: [{ type: 'text', text: 'Готово.' }] };
    },
    { delay: 0 }
  );
  const ws = memoryWorkspace();
  const ev = collect();
  const r = await createAgent({ client, qa: stubQA() }).run({ ws, request: 'Сделай', model: 'test', onEvent: ev.onEvent });
  assert.equal(ws.files.size, 0);
  assert.ok(ev.events.some((e) => e.type === 'tool_cancel'));
  assert.equal(r.summary, 'Начинаю заново.');
});

test('остановка посреди работы: ошибка aborted, сделанное сохраняется', async () => {
  const controller = new AbortController();
  const client = scriptedClient(
    (messages, call) => {
      if (call === 0) return { content: [{ type: 'tool_use', name: 'write_file', input: { path: 'index.html', content: '<h1>a</h1>' } }] };
      return { content: [{ type: 'text', text: 'не должно дойти' }] };
    },
    { delay: 0 }
  );
  const ws = memoryWorkspace();
  const onEvent = (e) => {
    if (e.type === 'tool_done') controller.abort();
  };
  await assert.rejects(createAgent({ client, qa: stubQA() }).run({ ws, request: 'Сделай', model: 'test', onEvent, signal: controller.signal }), (err) => {
    assert.equal(err.code, 'aborted');
    assert.deepEqual(err.changed, ['index.html']);
    return true;
  });
  assert.equal(ws.files.get('index.html'), '<h1>a</h1>');
});

test('лимит ходов: агент честно говорит, что не успел', async () => {
  const client = scriptedClient(() => ({ content: [{ type: 'tool_use', name: 'read_file', input: { path: 'index.html' } }] }), { delay: 0 });
  const ws = memoryWorkspace({ 'index.html': '<h1>a</h1>' });
  const r = await createAgent({ client, qa: stubQA() }).run({ ws, request: 'Читай', model: 'test', maxTurns: 3 });
  assert.equal(r.turns, 3);
  assert.match(r.summary, /продолжай/);
});
