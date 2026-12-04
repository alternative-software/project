import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync, strFromU8 } from 'fflate';
import { scriptedClient } from '../server/demo.js';
import { startServer, browser, cleanSite, tinyPng } from './helpers.js';

// Один сервер в демо-режиме на весь файл; отдельные серверы — там, где нужны свои настройки.
let srv;
before(async () => {
  srv = await startServer({ adminToken: 'admin-secret-token' });
});
after(() => srv.close());

async function projectWithSite(b, site = cleanSite()) {
  const { data } = await b.post('/api/projects', { title: 'Тест' });
  for (const [p, content] of Object.entries(site)) {
    const r = await b.put(`/api/projects/${data.project.id}/files/${p}`, { content });
    assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.data)}`);
  }
  return data.project;
}

test('изменяющие запросы без заголовка x-sharit отклоняются', async () => {
  const b = browser(srv.base);
  const r = await b.post('/api/projects', {}, { csrf: false });
  assert.equal(r.status, 403);
  assert.equal((await b.get('/api/projects')).status, 200);
});

test('анонимная сессия по cookie и сведения о тарифе', async () => {
  const b = browser(srv.base);
  const me = await b.get('/api/me');
  assert.equal(me.status, 200);
  assert.match(me.headers.get('set-cookie'), /sid=.+HttpOnly/i);
  assert.equal(me.data.demo, true);
  assert.equal(me.data.photos, false);
  const again = await b.get('/api/me');
  assert.equal(again.headers.get('set-cookie'), null, 'тот же человек — новой cookie нет');
});

test('проект: создание, файлы, проверки ввода, чужим не виден', async () => {
  const b = browser(srv.base);
  const created = await b.post('/api/projects', {});
  assert.equal(created.status, 201);
  const p = created.data.project;
  assert.equal(p.title, 'Новый сайт');
  assert.match(p.previewUrl, /^\/p\/[\w-]+\/$/);
  assert.equal((await b.post(`/api/projects/${p.id}/publish`)).status, 400, 'публиковать пустой проект нельзя');

  const site = cleanSite();
  const put = await b.put(`/api/projects/${p.id}/files/index.html`, { content: site['index.html'] });
  assert.equal(put.status, 200);
  assert.equal(put.data.file.path, 'index.html');
  await b.put(`/api/projects/${p.id}/files/styles.css`, { content: site['styles.css'] });
  const full = await b.get(`/api/projects/${p.id}`);
  assert.deepEqual(full.data.files.map((f) => f.path), ['index.html', 'styles.css']);
  assert.equal(full.data.versions.length, 1, 'ручные правки подряд — одна версия');
  assert.equal((await b.get(`/api/projects/${p.id}/files/index.html`)).data.content, site['index.html']);

  const bad = [
    ['photo.png', 'x', /картинка/],
    ['a%2F..%2F..%2Fsecret.html', 'x', /./],
    ['index.html', 42, /строкой/],
  ];
  for (const [fp, content, re] of bad) {
    const r = await b.put(`/api/projects/${p.id}/files/${fp}`, { content });
    assert.equal(r.status, 400, fp);
    assert.match(r.data.error, re);
  }
  assert.equal((await b.get(`/api/projects/${p.id}/files/nope.html`)).status, 404);
  assert.equal((await b.del(`/api/projects/${p.id}/files/index.html`)).status, 400, 'главную удалить нельзя');

  const stranger = browser(srv.base);
  assert.equal((await stranger.get(`/api/projects/${p.id}`)).status, 404);
  assert.equal((await stranger.put(`/api/projects/${p.id}/files/index.html`, { content: 'взлом' })).status, 404);
  assert.equal((await stranger.get('/api/projects')).data.projects.length, 0);
  assert.equal((await b.get('/api/projects')).data.projects[0].id, p.id);
});

test('превью: песочница, мост для редактора, иконки и адреса страниц', async () => {
  const b = browser(srv.base);
  const site = cleanSite({ body: '<h1>Привет</h1><i data-lucide="phone"></i><a href="about">О нас</a>' });
  site['about.html'] = site['index.html'].replace('<h1>Привет</h1>', '<h1>О нас</h1>');
  const p = await projectWithSite(b, site);
  const token = p.previewUrl.split('/')[2];

  const noSlash = await b.get(`/p/${token}`);
  assert.equal(noSlash.status, 301);
  assert.equal(noSlash.headers.get('location'), `/p/${token}/`);

  const page = await b.get(p.previewUrl);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'self'/);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(page.data, /x\.sharit=1/);
  assert.match(page.data, /<svg [^>]*lucide-phone/);
  assert.doesNotMatch(page.data, /data-lucide/);

  assert.match((await b.get(`${p.previewUrl}about`)).data, /<h1>О нас<\/h1>/);
  const css = await b.get(`${p.previewUrl}styles.css`);
  assert.match(css.headers.get('content-type'), /text\/css/);
  assert.equal(css.data, site['styles.css']);
  assert.equal((await b.get(`${p.previewUrl}nope.html`)).status, 404);
  assert.equal((await b.get('/p/no-such-token/')).status, 404);
});

test('публикация: свой адрес, снимок версии, плашка, проверка адреса', async () => {
  const b = browser(srv.base);
  const p = await projectWithSite(b, cleanSite({ body: '<h1>Версия один</h1>' }));
  const bad = await b.post(`/api/projects/${p.id}/publish`, { slug: 'Не латиница' });
  assert.equal(bad.status, 400);
  assert.equal((await b.post(`/api/projects/${p.id}/publish`, { slug: 'admin' })).status, 400);

  const pub = await b.post(`/api/projects/${p.id}/publish`, { slug: 'opara-test' });
  assert.equal(pub.status, 200);
  assert.equal(pub.data.project.siteUrl, `${srv.base}/s/opara-test/`);
  assert.equal(pub.data.project.publishedVersion, pub.data.versions[0].id, 'опубликован последний снимок');

  const live = await b.get('/s/opara-test/');
  assert.equal(live.status, 200);
  assert.match(live.data, /Версия один/);
  assert.match(live.data, /data-sharit-badge/);
  assert.doesNotMatch(live.data, /x\.sharit=1/, 'на опубликованном сайте нет моста редактора');
  assert.doesNotMatch(live.headers.get('content-security-policy'), /frame-ancestors/);
  assert.equal((await b.get('/s/opara-test')).status, 301);

  // Правка в редакторе не видна на опубликованном сайте, пока не опубликуешь снова.
  await b.put(`/api/projects/${p.id}/files/index.html`, { content: cleanSite({ body: '<h1>Версия два</h1>' })['index.html'] });
  assert.match((await b.get('/s/opara-test/')).data, /Версия один/);
  await b.post(`/api/projects/${p.id}/publish`);
  assert.match((await b.get('/s/opara-test/')).data, /Версия два/);

  // Адрес занят другим человеком.
  const other = browser(srv.base);
  const q = await projectWithSite(other);
  assert.equal((await other.post(`/api/projects/${q.id}/publish`, { slug: 'opara-test' })).status, 409);
  const auto = await other.post(`/api/projects/${q.id}/publish`);
  assert.match(auto.data.project.slug, /^[a-z2-9]{8}$/);

  // Плашку убирает только Про.
  assert.equal((await b.patch(`/api/projects/${p.id}`, { hideBadge: true })).status, 402);

  await b.post(`/api/projects/${p.id}/unpublish`);
  assert.equal((await b.get('/s/opara-test/')).status, 404);
});

test('выгрузка ZIP: готовые файлы без служебных заметок', async () => {
  const b = browser(srv.base);
  const site = cleanSite({ body: '<h1>Архив</h1><i data-lucide="check"></i>' });
  site['DESIGN.md'] = '# Заметки арт-директора';
  const p = await projectWithSite(b, site);
  const r = await b.get(`/api/projects/${p.id}/export.zip`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /zip/);
  assert.match(r.headers.get('content-disposition'), /filename="test\.zip"/);
  const entries = unzipSync(new Uint8Array(r.data));
  assert.deepEqual(Object.keys(entries).sort(), ['README.txt', 'favicon.svg', 'index.html', 'styles.css']);
  assert.match(strFromU8(entries['index.html']), /<svg /);
});

test('версии: список, просмотр и возврат', async () => {
  const b = browser(srv.base);
  const p = await projectWithSite(b, cleanSite({ body: '<h1>Было</h1>' }));
  const [first] = (await b.get(`/api/projects/${p.id}/versions`)).data.versions;
  // Опубликуем, чтобы следующая ручная правка стала отдельной версией.
  await b.post(`/api/projects/${p.id}/publish`);
  await b.put(`/api/projects/${p.id}/files/index.html`, { content: cleanSite({ body: '<h1>Стало</h1>' })['index.html'] });
  const files = (await b.get(`/api/projects/${p.id}/versions/${first.id}`)).data.files;
  assert.match(files['index.html'], /Было/);
  const restored = await b.post(`/api/projects/${p.id}/versions/${first.id}/restore`);
  assert.equal(restored.status, 200);
  assert.equal(restored.data.versions[0].kind, 'restore');
  assert.match((await b.get(`/api/projects/${p.id}/files/index.html`)).data.content, /Было/);
  assert.equal((await b.post(`/api/projects/${p.id}/versions/999999/restore`)).status, 404);
});

test('картинки: безопасное имя, размеры, проверка содержимого, переименование', async () => {
  const b = browser(srv.base);
  const p = await projectWithSite(b);
  const upload = (body, type, name) => b.request('POST', `/api/projects/${p.id}/assets`, { body, headers: { 'content-type': type, 'x-filename': encodeURIComponent(name) } });

  const ok = await upload(tinyPng(640, 480), 'image/png', 'Фото хлеба.png');
  assert.equal(ok.status, 201);
  assert.equal(ok.data.file.path, 'assets/foto-hleba.png');
  assert.equal(ok.data.file.meta.width, 640);
  assert.equal(ok.data.file.meta.original, 'Фото хлеба.png');
  assert.equal((await upload(tinyPng(), 'image/png', 'Фото хлеба.png')).data.file.path, 'assets/foto-hleba-2.png');

  const fake = await upload(Buffer.from('<?php echo "не картинка"; ?>'), 'image/png', 'x.png');
  assert.equal(fake.status, 400);
  assert.equal((await upload(Buffer.from('%PDF-1.7 и ещё немного байт'), 'application/pdf', 'x.pdf')).status, 400);

  const img = await b.get(`/api/projects/${p.id}/files/assets/foto-hleba.png`);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.deepEqual(img.data, tinyPng(640, 480));
  assert.equal((await b.get(`${p.previewUrl}assets/foto-hleba.png`)).status, 200);

  const moved = await b.post(`/api/projects/${p.id}/rename`, { from: 'assets/foto-hleba-2.png', to: 'assets/hleb.png' });
  assert.equal(moved.status, 200);
  assert.ok(moved.data.files.some((f) => f.path === 'assets/hleb.png'));
  assert.equal((await b.post(`/api/projects/${p.id}/rename`, { from: 'assets/hleb.png', to: 'assets/foto-hleba.png' })).status, 409);
  assert.equal((await b.post(`/api/projects/${p.id}/rename`, { from: 'styles.css', to: 'styles.png' })).status, 400);
  assert.equal((await b.del(`/api/projects/${p.id}/files/assets/hleb.png`)).status, 200);
});

test('проверка по кнопке сохраняет отчёт в проекте', async () => {
  const b = browser(srv.base);
  const site = cleanSite({ body: '<h1>Привет</h1><a href="about.html">О нас</a>' });
  const p = await projectWithSite(b, site);
  const r = await b.post(`/api/projects/${p.id}/check`);
  assert.equal(r.status, 200);
  assert.equal(r.data.qa.counts.errors, 1);
  assert.equal(r.data.qa.issues[0].code, 'missing-file');
  assert.equal((await b.get(`/api/projects/${p.id}`)).data.qa.counts.errors, 1);
});

test('демо-запуск через поток событий: сайт «Опара» появляется в проекте', async () => {
  const b = browser(srv.base);
  const { data } = await b.post('/api/projects', {});
  const id = data.project.id;
  assert.equal((await b.post(`/api/projects/${id}/run`, { text: '   ' })).status, 400);

  const start = await b.post(`/api/projects/${id}/run`, { text: 'Сайт для пекарни с хлебом на закваске' });
  assert.equal(start.status, 202);
  assert.ok(start.data.run);
  const events = await b.events(id);
  const types = new Set(events.map((e) => e.type));
  for (const t of ['thinking', 'text', 'tool_start', 'tool_path', 'file_delta', 'tool_done', 'check_start', 'check_result', 'done']) assert.ok(types.has(t), t);
  assert.deepEqual(
    events.map((e) => e.seq),
    events.map((_, i) => i + 1),
    'события идут по порядку и без пропусков'
  );
  const done = events.at(-1);
  assert.equal(done.ok, true);
  assert.equal(done.project.title, 'Опара');
  assert.ok(done.files.some((f) => f.path === 'index.html'));
  assert.equal(done.versions[0].kind, 'agent');
  assert.equal(done.qa.counts.errors, 0);
  assert.equal(done.message.role, 'assistant');

  // Переподключение с середины получает только недостающее.
  const tail = await b.request('GET', `/api/projects/${id}/events?from=${events.length - 2}`, { raw: true });
  const text = await tail.text();
  assert.equal((text.match(/^data: /gm) || []).length, 2);

  // Сайт уже есть — в демо-режиме агент честно объясняет, что правки делает настоящая нейросеть.
  await b.post(`/api/projects/${id}/run`, { text: 'Сделай кнопки синими' });
  const edit = (await b.events(id)).at(-1);
  assert.match(edit.message.text, /демо-режим/);
  assert.equal(edit.versions.length, done.versions.length, 'новая версия не появилась');
  const msgs = (await b.get(`/api/projects/${id}`)).data.messages;
  assert.deepEqual(msgs.map((m) => m.role), ['user', 'assistant', 'user', 'assistant']);
});

test('остановка запуска: событие aborted и честный ответ', async () => {
  const slow = await startServer({ demoDelay: 30 });
  try {
    const b = browser(slow.base);
    const { data } = await b.post('/api/projects', {});
    await b.post(`/api/projects/${data.project.id}/run`, { text: 'пекарня' });
    assert.equal((await b.post(`/api/projects/${data.project.id}/run`, { text: 'ещё' })).status, 409);
    assert.equal((await b.put(`/api/projects/${data.project.id}/files/index.html`, { content: 'x' })).status, 409, 'пока агент пишет, руками править нельзя');
    await b.post(`/api/projects/${data.project.id}/stop`);
    const events = await b.events(data.project.id);
    assert.equal(events.find((e) => e.type === 'error').code, 'aborted');
    assert.equal(events.at(-1).ok, false);
    assert.equal(events.at(-1).message.text, 'Остановлено.');
  } finally {
    await slow.close();
  }
});

test('бесплатные запуски, отказ 402, промокод и списание купленных', async () => {
  const site = cleanSite();
  const client = scriptedClient(
    (messages) => {
      const last = messages.at(-1);
      const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
      if (blocks.some((x) => x.type === 'tool_result')) return { content: [{ type: 'text', text: 'Готово.' }] };
      return { content: Object.entries(site).map(([path, content]) => ({ type: 'tool_use', name: 'write_file', input: { path, content } })) };
    },
    { delay: 0 }
  );
  const paid = await startServer({ client, freeDaily: 1 });
  try {
    const b = browser(paid.base);
    const me = (await b.get('/api/me')).data;
    assert.deepEqual([me.demo, me.freeLeft, me.credits], [false, 1, 0]);
    const { data } = await b.post('/api/projects', {});
    const id = data.project.id;

    const first = await b.post(`/api/projects/${id}/run`, { text: 'Сделай сайт' });
    assert.equal(first.status, 202);
    assert.equal(first.data.me.freeLeft, 0);
    const done = (await b.events(id)).at(-1);
    assert.equal(done.ok, true);
    assert.equal(done.project.title, 'Тест');

    const refused = await b.post(`/api/projects/${id}/run`, { text: 'Ещё раз' });
    assert.equal(refused.status, 402);
    assert.equal(refused.data.code, 'no_credits');

    const [code] = paid.store.createCodes({ credits: 2 });
    const redeemed = await b.post('/api/redeem', { code });
    assert.equal(redeemed.status, 200);
    assert.equal(redeemed.data.me.plan, 'pro');
    assert.equal((await b.post('/api/redeem', { code })).status, 400);

    const second = await b.post(`/api/projects/${id}/run`, { text: 'Ещё раз' });
    assert.equal(second.status, 202);
    assert.equal(second.data.me.credits, 1);
    await b.events(id);
    assert.equal((await b.patch(`/api/projects/${id}`, { hideBadge: true })).status, 200, 'Про может убрать плашку');
  } finally {
    await paid.close();
  }
});

test('дневной бюджет на бесплатные: кончился — бесплатные встают, купленные работают', async () => {
  const client = scriptedClient(() => ({ content: [{ type: 'text', text: 'Готово.' }] }), { delay: 0 });
  const paid = await startServer({ client, freeDaily: 3, freeBudgetUsd: 0.5 });
  try {
    // Кто-то другой уже потратил на бесплатные запуски больше бюджета.
    const other = paid.store.createUser();
    const spent = paid.store.charge(other.id, 'run', 3);
    paid.store.recordUsage(spent.usageId, { model: 'test', cost: 0.6 });

    const b = browser(paid.base);
    const me = (await b.get('/api/me')).data;
    assert.deepEqual([me.freePaused, me.freeLeft], [true, 0]);
    const { data } = await b.post('/api/projects', {});
    const refused = await b.post(`/api/projects/${data.project.id}/run`, { text: 'Сделай сайт' });
    assert.equal(refused.status, 402);
    assert.match(refused.data.error, /разобрали/);

    const [code] = paid.store.createCodes({ credits: 1 });
    await b.post('/api/redeem', { code });
    const ok = await b.post(`/api/projects/${data.project.id}/run`, { text: 'Сделай сайт' });
    assert.equal(ok.status, 202);
    assert.equal(ok.data.me.credits, 0);
    await b.events(data.project.id);
  } finally {
    await paid.close();
  }
});

test('админка спрятана без токена и не заводит сессий', async () => {
  const b = browser(srv.base);
  const token = { 'x-admin-token': 'admin-secret-token' };
  assert.equal((await b.get('/api/admin/stats')).status, 404);
  assert.equal((await b.get('/api/admin/stats', { headers: { 'x-admin-token': 'wrong-token' } })).status, 404);
  const admin = browser(srv.base); // как curl: без cookie и без x-sharit
  const stats = await admin.get('/api/admin/stats', { headers: token, csrf: false });
  assert.equal(stats.status, 200);
  assert.equal(stats.headers.get('set-cookie'), null);
  const codes = await admin.post('/api/admin/codes', { credits: 5, count: 3 }, { headers: token, csrf: false });
  assert.equal(codes.data.codes.length, 3);
  const again = await admin.get('/api/admin/stats', { headers: token, csrf: false });
  assert.equal(again.data.users, stats.data.users, 'запросы админа не считаются людьми');
  assert.equal((await admin.get('/api/admin/nope', { headers: token, csrf: false })).status, 404);

  // Модерация: скрытый сайт не открывается и не публикуется заново, пока его не вернут.
  const p = await projectWithSite(b);
  await b.post(`/api/projects/${p.id}/publish`, { slug: 'spam-site' });
  assert.equal((await b.get('/s/spam-site/')).status, 200);
  const hide = await admin.post('/api/admin/hide', { slug: 'spam-site' }, { headers: token, csrf: false });
  assert.deepEqual(hide.data, { ok: true, slug: 'spam-site', hidden: true });
  assert.equal((await b.get('/s/spam-site/')).status, 404);
  assert.equal((await b.post(`/api/projects/${p.id}/publish`)).status, 403);
  await admin.post('/api/admin/hide', { slug: 'spam-site', hidden: false }, { headers: token, csrf: false });
  assert.equal((await b.get('/s/spam-site/')).status, 200);
  assert.equal((await admin.post('/api/admin/hide', { slug: 'no-such-site' }, { headers: token, csrf: false })).status, 404);
});

test('приложение, переименование и удаление проекта', async () => {
  const b = browser(srv.base);
  const home = await b.get('/');
  assert.equal(home.status, 200);
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(home.data, /<div id="app"/);
  assert.equal((await b.get('/project/abcdef123')).status, 200);
  assert.equal((await b.get('/nope')).status, 404);
  assert.equal((await b.get('/api/nope')).data.error, 'Не найдено');

  const p = await projectWithSite(b);
  const renamed = await b.patch(`/api/projects/${p.id}`, { title: '  Пекарня «Опара»  ' });
  assert.equal(renamed.data.project.title, 'Пекарня «Опара»');
  assert.equal(renamed.data.project.titleCustom, true);
  assert.equal((await b.patch(`/api/projects/${p.id}`, { title: '   ' })).status, 400);
  assert.equal((await b.del(`/api/projects/${p.id}`)).status, 200);
  assert.equal((await b.get(`/api/projects/${p.id}`)).status, 404);
  assert.equal((await b.get(p.previewUrl)).status, 404);
});
