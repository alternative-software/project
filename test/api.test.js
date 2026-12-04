import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/index.js';
import { createAI } from '../server/ai.js';

const dirs = [];
const servers = [];

async function start(overrides = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sharit-test-'));
  dirs.push(dataDir);
  const ctx = createServer({ dataDir, forceDemo: true, demoFast: true, adminToken: 'secret-admin', freeDaily: 3, ...overrides });
  const server = await new Promise((resolve) => {
    const s = ctx.app.listen(0, () => resolve(s));
  });
  servers.push(server);
  return { ...ctx, base: `http://127.0.0.1:${server.address().port}` };
}

// Мини-клиент с cookie, как у браузера.
function client(base) {
  let cookie = '';
  async function req(method, url, body, headers = {}) {
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        'x-sharit': '1',
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    return res;
  }
  return {
    req,
    async json(method, url, body, headers) {
      const res = await req(method, url, body, headers);
      return { status: res.status, data: await res.json().catch(() => ({})) };
    },
    async chat(id, text) {
      const res = await req('POST', `/api/projects/${id}/chat`, { text });
      if (res.headers.get('content-type')?.includes('application/json')) return { status: res.status, ...(await res.json()) };
      const raw = await res.text();
      const events = raw
        .split('\n\n')
        .filter((c) => c.startsWith('data: '))
        .map((c) => JSON.parse(c.slice(6)));
      return { status: res.status, events, last: events.at(-1) };
    },
  };
}

after(() => {
  for (const s of servers) s.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

let A;
before(async () => {
  A = await start();
});

test('сессия по cookie и демо-режим', async () => {
  const c = client(A.base);
  const r = await c.json('GET', '/api/me');
  assert.equal(r.status, 200);
  assert.equal(r.data.demo, true);
  assert.equal(r.data.me.freeLeft, 3);
});

test('без заголовка x-sharit изменяющие запросы запрещены (CSRF)', async () => {
  const res = await fetch(A.base + '/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 403);
});

test('полный цикл: сайт → правка → откат → публикация → заявка → снятие', async () => {
  const c = client(A.base);
  const { data } = await c.json('POST', '/api/projects', { temka: 'biz-site' });
  const id = data.id;

  const gen = await c.chat(id, 'сайт для барбершопа');
  assert.equal(gen.status, 200);
  assert.equal(gen.events[0].type, 'start');
  assert.ok(gen.events.some((e) => e.type === 'text'));
  assert.equal(gen.last.type, 'done', JSON.stringify(gen.last));
  assert.equal(gen.last.message.changed, true);
  assert.match(gen.last.project.html, /Борода/);
  assert.equal(gen.last.project.title, 'Борода — барбершоп в Казани');

  const edit = await c.chat(id, 'перекрась');
  assert.equal(edit.last.type, 'done');
  assert.doesNotMatch(edit.last.project.html, /--accent: #e0b354;/);
  assert.equal(edit.last.project.canUndo, true);

  const undo = await c.json('POST', `/api/projects/${id}/undo`);
  assert.match(undo.data.project.html, /--accent: #e0b354;/);

  const pub = await c.json('POST', `/api/projects/${id}/publish`, { showcase: true });
  const slug = pub.data.project.slug;
  assert.equal(pub.data.project.published, true);
  assert.ok(pub.data.project.url.endsWith(`/s/${slug}`));

  const page = await fetch(`${A.base}/s/${slug}`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<iframe id="site"/);
  assert.match(html, /сделано в <b>шарит<\/b>/);
  assert.equal(page.headers.get('x-frame-options'), null);

  // посетитель без cookie оставляет заявку
  const lead = await fetch(`${A.base}/api/sites/${slug}/leads`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sharit': '1' },
    body: JSON.stringify({ data: { Имя: 'Тимур', Телефон: '+79001234567', лишнее: { a: 1 } } }),
  });
  assert.equal(lead.status, 200);
  const leads = await c.json('GET', `/api/projects/${id}/leads`);
  assert.equal(leads.data.leads.length, 1);
  assert.equal(leads.data.leads[0].data['Имя'], 'Тимур');
  assert.equal(leads.data.leads[0].data['лишнее'], '[object Object]');

  const one = await c.json('GET', `/api/projects/${id}`);
  assert.equal(one.data.project.views, 1);
  assert.equal(one.data.project.leads, 1);

  const show = await c.json('GET', '/api/showcase');
  assert.ok(show.data.items.some((i) => i.slug === slug));

  const exp = await c.req('GET', `/api/projects/${id}/export`);
  assert.match(exp.headers.get('content-disposition'), /attachment/);

  await c.json('POST', `/api/projects/${id}/unpublish`);
  assert.equal((await fetch(`${A.base}/s/${slug}`)).status, 404);
  const late = await fetch(`${A.base}/api/sites/${slug}/leads`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sharit': '1' },
    body: JSON.stringify({ data: { Имя: 'x' } }),
  });
  assert.equal(late.status, 404);
});

test('чужой проект не виден', async () => {
  const owner = client(A.base);
  const { data } = await owner.json('POST', '/api/projects', {});
  const stranger = client(A.base);
  assert.equal((await stranger.json('GET', `/api/projects/${data.id}`)).status, 404);
  assert.equal((await stranger.json('DELETE', `/api/projects/${data.id}`)).status, 404);
});

test('промокод даёт Pro, а Pro разрешает убрать бейдж', async () => {
  const c = client(A.base);
  const { data } = await c.json('POST', '/api/projects', { temka: 'viral' });
  await c.chat(data.id, 'тест на ауру');
  await c.json('POST', `/api/projects/${data.id}/publish`);

  const denied = await c.json('PATCH', `/api/projects/${data.id}`, { hideBadge: true });
  assert.equal(denied.status, 402);
  assert.equal(denied.data.code, 'pro_only');

  assert.equal((await c.json('POST', '/api/admin/codes', { credits: 50 })).status, 404, 'без токена админка не отвечает');
  const codes = await c.json('POST', '/api/admin/codes', { credits: 50, count: 1 }, { authorization: 'Bearer secret-admin' });
  assert.equal(codes.status, 200);
  const code = codes.data.codes[0];
  assert.match(code, /^SHARIT-[A-Z0-9]{4}-[A-Z0-9]{4}$/);

  const red = await c.json('POST', '/api/redeem', { code: code.toLowerCase() });
  assert.equal(red.status, 200);
  assert.equal(red.data.me.plan, 'pro');
  assert.equal(red.data.me.credits, 50);
  assert.equal((await c.json('POST', '/api/redeem', { code })).status, 400, 'второй раз нельзя');

  const ok = await c.json('PATCH', `/api/projects/${data.id}`, { hideBadge: true });
  assert.equal(ok.data.project.hideBadge, true);
  const page = await (await fetch(`${A.base}/s/${ok.data.project.slug}`)).text();
  assert.doesNotMatch(page, /class="sh-badge"/);
});

test('код сайта не может вырваться из страницы-обёртки', async () => {
  const c = client(A.base);
  const { data } = await c.json('POST', '/api/projects', {});
  const evil = '<!DOCTYPE html><html><head><title>x</title></head><body><div></script><script>window.pwned=1</script></div></body></html>';
  A.store.updateProject(data.id, { html: evil });
  const pub = await c.json('POST', `/api/projects/${data.id}/publish`);
  const page = await (await fetch(`${A.base}/s/${pub.data.project.slug}`)).text();
  assert.equal(page.includes('<script>window.pwned=1</script>'), false);
  assert.ok(page.includes('\\u003c/script\\u003e'));
});

test('лимит бесплатных генераций и возврат при ошибке', async () => {
  const F = '```';
  const SITE = '<!DOCTYPE html><html><head><title>Тест</title></head><body><main>Сайт</main></body></html>';
  const answers = [];
  const models = [];
  const fake = {
    beta: {
      messages: {
        stream(params) {
          models.push(params.model);
          const r = answers.shift();
          const final = { model: params.model, stop_reason: r.stop || 'end_turn', content: [{ type: 'text', text: r.text }], usage: { input_tokens: 10, output_tokens: 10 } };
          return {
            async *[Symbol.asyncIterator]() {
              yield { type: 'content_block_delta', delta: { type: 'text_delta', text: r.text } };
            },
            finalMessage: async () => final,
          };
        },
      },
    },
  };
  const B = await start({
    freeDaily: 1,
    model: 'claude-opus-5-5',
    modelFree: 'claude-sonnet-5-5',
    ai: createAI({ client: fake, model: 'claude-opus-5-5', effortBuild: 'medium' }),
  });
  const c = client(B.base);
  assert.equal((await c.json('GET', '/api/me')).data.demo, false);
  const { data } = await c.json('POST', '/api/projects', {});

  answers.push({ text: '', stop: 'refusal' });
  const refused = await c.chat(data.id, 'что-то плохое');
  assert.equal(refused.last.type, 'error');
  assert.equal(refused.last.code, 'refusal');
  assert.equal(refused.last.me.freeLeft, 1, 'генерация вернулась');
  assert.equal((await c.json('GET', `/api/projects/${data.id}`)).data.messages.length, 0, 'сообщение не сохранилось');

  answers.push({ text: `Готово\n${F}html\n${SITE}\n${F}` });
  const ok = await c.chat(data.id, 'сайт');
  assert.equal(ok.last.type, 'done');
  assert.equal(ok.last.me.freeLeft, 0);

  const limited = await c.chat(data.id, 'ещё');
  assert.equal(limited.status, 402);
  assert.equal(limited.code, 'no_credits');

  // купленные генерации идут на основной модели, бесплатные — на модели для бесплатных
  const codes = await c.json('POST', '/api/admin/codes', { credits: 2 }, { authorization: 'Bearer secret-admin' });
  await c.json('POST', '/api/redeem', { code: codes.data.codes[0] });
  answers.push({ text: `Готово\n${F}html\n${SITE.replace('Сайт', 'Сайт 2')}\n${F}` });
  const paid = await c.chat(data.id, 'ещё');
  assert.equal(paid.last.type, 'done');
  assert.equal(paid.last.me.credits, 1);
  assert.deepEqual(models, ['claude-sonnet-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']);

  const stats = await c.json('GET', '/api/admin/stats', undefined, { authorization: 'Bearer secret-admin' });
  assert.equal(stats.data.generations_today >= 1, true);
  assert.ok(stats.data.spend_today_usd > 0);
});
