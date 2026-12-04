import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demoSites, pickDemo, demoClient } from '../server/demo.js';
import { createAgent } from '../server/agent.js';
import { memoryWorkspace, stubQA } from './helpers.js';

test('демо-сайты читаются с диска вместе с порядком файлов', () => {
  const sites = demoSites();
  assert.ok(sites.length >= 1);
  const opara = sites.find((s) => s.id === 'opara');
  assert.ok(opara);
  assert.deepEqual(opara.order, Object.keys(opara.files));
  assert.ok(opara.order.includes('index.html'));
  for (const field of ['intro', 'summary', 'thinking']) assert.ok(opara[field]?.length > 20, field);
});

test('pickDemo выбирает сайт по словам из запроса', () => {
  assert.equal(pickDemo('Сделай сайт для пекарни на Петроградской').id, 'opara');
  assert.equal(pickDemo('').id, demoSites()[0].id);
});

test('демо-запуск: агент пишет все файлы, проверяет сайт и отвечает', async () => {
  const site = pickDemo('пекарня');
  const ws = memoryWorkspace();
  const qa = stubQA();
  const r = await createAgent({ client: demoClient('пекарня', { hasSite: false, delay: 0 }), qa }).run({ ws, request: 'пекарня', model: 'demo' });
  assert.deepEqual([...ws.files.keys()], site.order);
  for (const name of site.order) assert.equal(ws.files.get(name), site.files[name]);
  assert.equal(r.summary, site.summary);
  assert.equal(qa.calls.length, 1, 'одна проверка — та, что вызвал сам агент');
  assert.equal(r.qa.counts.errors, 0);
});

test('демо-режим честно говорит, что правки делает только настоящая нейросеть', async () => {
  const ws = memoryWorkspace({ 'index.html': '<h1>Был сайт</h1>' });
  const r = await createAgent({ client: demoClient('Сделай кнопку синей', { hasSite: true, delay: 0 }), qa: stubQA() }).run({ ws, request: 'Сделай кнопку синей', model: 'demo' });
  assert.match(r.summary, /демо-режим/);
  assert.match(r.summary, /ANTHROPIC_API_KEY/);
  assert.deepEqual(r.changed, []);
});
