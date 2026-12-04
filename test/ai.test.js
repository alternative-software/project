import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAI, buildHistory, summarizeUsage } from '../server/ai.js';

const F = '```';
const SITE = '<!DOCTYPE html>\n<html lang="ru">\n<head>\n<title>Квиз</title>\n<style>:root { --accent: #2f80ff; }</style>\n</head>\n<body><main><h1>Квиз</h1></main></body>\n</html>';

// Поддельный клиент Anthropic: отдаёт заготовленные ответы и запоминает запросы.
function fakeClient(responses) {
  const calls = [];
  const reply = (params) => {
    const r = responses.shift();
    if (!r) throw new Error('нет заготовленного ответа');
    return {
      model: params.model,
      stop_reason: r.stop || 'end_turn',
      content: [{ type: 'thinking', thinking: 'хм' }, { type: 'text', text: r.text }],
      usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 4000, ...(r.usage || {}) },
    };
  };
  return {
    calls,
    beta: {
      messages: {
        stream(params) {
          calls.push(params);
          const final = reply(params);
          const text = final.content[1].text;
          const events = [{ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Думаю над структурой' } }];
          for (let i = 0; i < text.length; i += 40) {
            events.push({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: text.slice(i, i + 40) } });
          }
          return {
            async *[Symbol.asyncIterator]() {
              for (const e of events) yield e;
            },
            finalMessage: async () => final,
          };
        },
        async create(params) {
          calls.push(params);
          return reply(params);
        },
      },
    },
  };
}

const cfg = (client, extra = {}) => ({ client, model: 'claude-opus-5-5', modelMoney: 'claude-opus-5-5', effortBuild: 'medium', effortMoney: 'low', ...extra });

test('студия: стрим, сайт, подсказки и параметры запроса', async () => {
  const client = fakeClient([{ text: `Собрал квиз!\n\n${F}html\n${SITE}\n${F}\n\nПОДСКАЗКИ: Добавь шаг | Поменяй цвет` }]);
  const ai = createAI(cfg(client));
  assert.equal(ai.demo, false);
  const events = [];
  const r = await ai.studio({ project: { html: null, temka: 'quiz' }, history: [], userText: 'квиз для потолков', onEvent: (e) => events.push(e) });
  assert.equal(r.reply, 'Собрал квиз!');
  assert.equal(r.html, SITE);
  assert.equal(r.changed, true);
  assert.deepEqual(r.suggestions, ['Добавь шаг', 'Поменяй цвет']);
  assert.ok(events.some((e) => e.type === 'thinking'));
  assert.equal(events.filter((e) => e.type === 'text').map((e) => e.text).join('').includes('<!DOCTYPE html>'), true);

  const p = client.calls[0];
  assert.equal(p.model, 'claude-opus-5-5');
  assert.deepEqual(p.thinking, { type: 'adaptive', display: 'summarized' });
  assert.equal(p.output_config.effort, 'medium');
  assert.deepEqual(p.system[0].cache_control, { type: 'ephemeral' });
  assert.ok(p.system[0].text.includes('Шарит'));
  assert.deepEqual(p.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(p.fallbacks, 'default');
  const last = p.messages.at(-1);
  assert.equal(last.role, 'user');
  assert.match(last.content.at(-1).text, /Сайта пока нет[\s\S]*Квиз-воронка[\s\S]*квиз для потолков/);

  assert.equal(r.usage.input, 1000);
  assert.equal(r.usage.cacheRead, 4000);
  assert.ok(r.usage.cost > 0);
});

test('студия: правка применяется к текущему сайту', async () => {
  const edit = `Перекрасил.\n${F}edit\n<<<<<<< SEARCH\n:root { --accent: #2f80ff; }\n=======\n:root { --accent: #ff4d8d; }\n>>>>>>> REPLACE\n${F}`;
  const ai = createAI(cfg(fakeClient([{ text: edit }])));
  const r = await ai.studio({ project: { html: SITE }, history: [], userText: 'сделай розовым', onEvent: () => {} });
  assert.equal(r.changed, true);
  assert.match(r.html, /--accent: #ff4d8d/);
  assert.equal(r.reply, 'Перекрасил.');
});

test('студия: правки не совпали — второй запрос за полным сайтом', async () => {
  const bad = `Готово.\n${F}edit\n<<<<<<< SEARCH\n<h2>чего нет</h2>\n=======\n<h2>x</h2>\n>>>>>>> REPLACE\n${F}`;
  const full = SITE.replace('#2f80ff', '#00c2a8');
  const client = fakeClient([{ text: bad }, { text: `Переписал целиком.\n${F}html\n${full}\n${F}` }]);
  const events = [];
  const r = await createAI(cfg(client)).studio({ project: { html: SITE }, history: [], userText: 'другой цвет', onEvent: (e) => events.push(e) });
  assert.equal(client.calls.length, 2);
  assert.ok(events.some((e) => e.type === 'reset'));
  assert.match(client.calls[1].messages.at(-1).content.at(-1).text, /ПОЛНЫЙ обновлённый документ/);
  assert.equal(r.html, full);
  assert.equal(r.reply, 'Переписал целиком.');
  assert.equal(r.usage.input, 2000);
});

test('студия: отказ модели превращается в понятную ошибку', async () => {
  const ai = createAI(cfg(fakeClient([{ text: '', stop: 'refusal' }])));
  await assert.rejects(ai.studio({ project: {}, history: [], userText: 'x', onEvent: () => {} }), (e) => e.code === 'refusal' && !!e.usage);
});

test('студия: обрезанный ответ — too_big', async () => {
  const ai = createAI(cfg(fakeClient([{ text: `${F}html\n<!DOCTYPE html><html><body><div>`, stop: 'max_tokens' }])));
  await assert.rejects(ai.studio({ project: {}, history: [], userText: 'x', onEvent: () => {} }), (e) => e.code === 'too_big');
});

test('без фолбэк-беты для моделей, которые её не поддерживают', async () => {
  const client = fakeClient([{ text: 'Окей' }]);
  await createAI(cfg(client, { model: 'claude-haiku-5-5' })).studio({ project: {}, history: [], userText: 'привет', onEvent: () => {} });
  assert.equal(client.calls[0].betas, undefined);
  assert.equal(client.calls[0].fallbacks, undefined);
});

test('план заработка: структурированный JSON', async () => {
  const plan = {
    headline: 'План',
    who_pays: 'Барбершопы',
    price: { range: '5–15 тыс ₽', comment: 'ок' },
    first_week: ['День 1'],
    where_to_find: ['Карты'],
    dm_script: 'Здравствуйте! [ссылка на сайт]',
    tiktok: { hook: 'Хук', scenes: ['1'], caption: 'c', hashtags: ['#a'] },
    upsells: [],
    honest_note: 'Честно',
  };
  const client = fakeClient([{ text: JSON.stringify(plan) }]);
  const r = await createAI(cfg(client)).money({ project: { title: 'Борода', temka: 'biz-site', html: SITE }, firstPrompt: 'сайт барберу' });
  assert.deepEqual(r.plan, plan);
  const p = client.calls[0];
  assert.equal(p.output_config.format.type, 'json_schema');
  assert.equal(p.output_config.effort, 'low');
  assert.match(p.messages[0].content, /Сайт для бизнеса без сайта/);
});

test('демо-режим без ключа', async () => {
  const ai = createAI({ forceDemo: true, model: 'claude-opus-5-5' });
  assert.equal(ai.demo, true);
  const r = await ai.money({ project: { title: 'x', temka: 'viral' } });
  assert.ok(r.plan.tiktok.hook);
});

test('история: только текст, начинается с пользователя', () => {
  const h = buildHistory([
    { role: 'assistant', text: 'Привет, это копия сайта' },
    { role: 'user', text: 'сделай синим', images: ['/u/a.jpg'] },
    { role: 'assistant', text: '', changed: true },
  ]);
  assert.equal(h[0].role, 'user');
  assert.match(h[0].content, /\/u\/a\.jpg/);
  assert.equal(h[1].content, '[сайт обновлён]');
});

test('расходы считаются по всем попыткам фолбэка', () => {
  const u = summarizeUsage(
    {
      model: 'claude-opus-5-5',
      usage: {
        iterations: [
          { model: 'claude-fable-5-2', input_tokens: 100, output_tokens: 10 },
          { model: 'claude-opus-5-5', input_tokens: 100, output_tokens: 1000 },
        ],
      },
    },
    'claude-fable-5-2'
  );
  assert.equal(u.input, 200);
  assert.equal(u.output, 1010);
  assert.ok(Math.abs(u.cost - (100 * 8 + 10 * 40 + 100 * 4 + 1000 * 20) / 1e6) < 1e-9);
});
