import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Store, newCode, newSlug } from '../server/db.js';
import { tmpDir, tinyPng } from './helpers.js';

function withStore(fn) {
  return async () => {
    const dir = tmpDir();
    const store = new Store(dir);
    try {
      await fn(store);
    } finally {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  'генерации: сначала бесплатные, потом купленные, потом отказ',
  withStore((store) => {
    const u = store.createUser();
    assert.deepEqual([u.credits, u.plan], [0, 'free']);
    const a = store.charge(u.id, 'run', 2);
    const b = store.charge(u.id, 'run', 2);
    assert.equal(a.paidWith, 'free');
    assert.equal(b.paidWith, 'free');
    assert.equal(store.charge(u.id, 'run', 2), null);
    assert.equal(store.freeUsedToday(u.id), 2);

    const [code] = store.createCodes({ credits: 3 });
    assert.match(code, /^SHARIT-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.deepEqual(store.redeem(u.id, ` ${code.toLowerCase()} `), { ok: true, credits: 3 });
    assert.equal(store.getUser(u.id).plan, 'pro');
    const c = store.charge(u.id, 'run', 2);
    assert.equal(c.paidWith, 'credit');
    assert.equal(store.getUser(u.id).credits, 2);

    // Неудачный запуск возвращает генерацию туда, откуда она взята.
    store.refund(c, u.id);
    assert.equal(store.getUser(u.id).credits, 3);
    store.refund(a, u.id);
    assert.equal(store.freeUsedToday(u.id), 1);
    assert.equal(store.charge('нет-такого', 'run', 5), null);

    // Расходы на бесплатные считаются отдельно от купленных.
    const free = store.charge(u.id, 'run', 2);
    store.recordUsage(free.usageId, { model: 'claude-opus-5-5', input: 1000, output: 2000, cost: 0.25 });
    const bought = store.charge(u.id, 'run', 0);
    store.recordUsage(bought.usageId, { model: 'claude-opus-5-5', cost: 1 });
    assert.equal(store.freeSpendToday(), 0.25);
    assert.deepEqual([store.stats().spend_free_today_usd, store.stats().spend_today_usd], [0.25, 1.25]);
  })
);

test(
  'промокод: один раз на человека, общий лимит активаций',
  withStore((store) => {
    const [one, two] = [store.createUser(), store.createUser()];
    const [code] = store.createCodes({ credits: 10, uses: 1 });
    assert.equal(store.redeem(one.id, code).ok, true);
    assert.match(store.redeem(two.id, code).error, /уже использован/);
    const [shared] = store.createCodes({ credits: 5, uses: 5 });
    assert.equal(store.redeem(one.id, shared).ok, true);
    assert.match(store.redeem(one.id, shared).error, /уже активирован/);
    assert.equal(store.redeem(two.id, shared).ok, true);
    assert.equal(store.getUser(one.id).credits, 15);
    assert.match(store.redeem(one.id, 'SHARIT-NOPE-NOPE').error, /нет/);
    assert.equal(store.stats().pro_users, 2);
    assert.equal(store.stats().purchases, 3);
    assert.equal(store.stats().authors, 0, 'авторы — только те, кто запускал агента');
  })
);

test('коды и адреса не похожи друг на друга', () => {
  const codes = new Set(Array.from({ length: 200 }, newCode));
  assert.equal(codes.size, 200);
  assert.match(newSlug(), /^[a-z2-9]{8}$/);
  assert.doesNotMatch(newSlug(), /[lo01]/);
});

test(
  'файлы: текст и картинки, порядок, лимиты',
  withStore((store) => {
    const u = store.createUser();
    const p = store.createProject(u.id, { title: 'Опара' });
    store.writeText(p.id, 'styles.css', 'body{}');
    store.writeText(p.id, 'index.html', '<h1>Привет</h1>');
    store.writeAsset(p.id, 'assets/hleb.png', tinyPng(640, 480), 'image/png', { width: 640, height: 480, alt: 'Хлеб' });
    assert.deepEqual(
      store.listFiles(p.id).map((f) => [f.path, f.text]),
      [
        ['index.html', true],
        ['styles.css', true],
        ['assets/hleb.png', false],
      ]
    );
    assert.equal(store.listFiles(p.id)[0].size, Buffer.byteLength('<h1>Привет</h1>'));
    assert.deepEqual(store.listFiles(p.id)[2].meta, { width: 640, height: 480, alt: 'Хлеб' });
    assert.deepEqual(store.textFiles(p.id), { 'index.html': '<h1>Привет</h1>', 'styles.css': 'body{}' });
    assert.equal(store.listProjects(u.id)[0].pages, 1);
    assert.equal(store.deleteFile(p.id, 'styles.css'), true);
    assert.equal(store.deleteFile(p.id, 'styles.css'), false);
    store.deleteProject(p.id);
    assert.equal(store.getProject(p.id), null);
    assert.equal(store.countFiles(p.id), 0);
  })
);

test(
  'версии: одинаковые снимки не плодятся, ручные правки склеиваются, возврат работает',
  withStore((store) => {
    const u = store.createUser();
    const p = store.createProject(u.id);
    store.writeText(p.id, 'index.html', 'v1');
    const v1 = store.addVersion(p.id, 'Первая версия');
    assert.equal(store.addVersion(p.id, 'Ничего не поменялось'), v1);

    store.writeText(p.id, 'index.html', 'v2');
    const m1 = store.addVersion(p.id, 'Правка index.html', 'manual');
    store.writeText(p.id, 'index.html', 'v3');
    const m2 = store.addVersion(p.id, 'Правка index.html', 'manual');
    assert.equal(m2, m1, 'правки подряд — одна версия');
    assert.deepEqual(store.versionFiles(p.id, m1), { 'index.html': 'v3' });

    // Опубликованную версию правки не задевают, даже если идут сразу за ней.
    store.updateProject(p.id, { published_version: m1, published_at: Date.now() });
    store.writeText(p.id, 'index.html', 'v3.1');
    const afterPublish = store.addVersion(p.id, 'Правка index.html', 'manual');
    assert.notEqual(afterPublish, m1);
    assert.deepEqual(store.versionFiles(p.id, m1), { 'index.html': 'v3' });

    // Через 3 минуты — уже новая версия.
    const realNow = Date.now;
    try {
      const later = realNow() + 181_000;
      Date.now = () => later;
      store.writeText(p.id, 'index.html', 'v4');
      assert.notEqual(store.addVersion(p.id, 'Правка', 'manual'), afterPublish);
    } finally {
      Date.now = realNow;
    }

    // Возврат: текст как в снимке, картинки не трогаем.
    store.writeText(p.id, 'about.html', 'новая страница');
    store.writeAsset(p.id, 'assets/a.png', tinyPng(), 'image/png');
    const r = store.restoreVersion(p.id, v1);
    assert.ok(r > v1);
    assert.deepEqual(store.textFiles(p.id), { 'index.html': 'v1' });
    assert.ok(store.getFile(p.id, 'assets/a.png'));
    assert.equal(store.listVersions(p.id)[0].kind, 'restore');
    assert.equal(store.restoreVersion(p.id, 999_999), null);
  })
);

test(
  'старые версии удаляются, опубликованная остаётся',
  withStore((store) => {
    const u = store.createUser();
    const p = store.createProject(u.id);
    store.writeText(p.id, 'index.html', 'опубликовано');
    const published = store.addVersion(p.id, 'Публикация');
    store.updateProject(p.id, { published_version: published, slug: 'opara', published_at: Date.now() });
    for (let i = 0; i < 70; i++) {
      store.writeText(p.id, 'index.html', `правка ${i}`);
      store.addVersion(p.id, `Правка ${i}`);
    }
    assert.equal(store.listVersions(p.id).length, 60);
    assert.deepEqual(store.versionFiles(p.id, published), { 'index.html': 'опубликовано' });
    assert.equal(store.getProjectBySlug('opara').id, p.id);
  })
);

test(
  'сообщения хранят шаги и вложения',
  withStore((store) => {
    const u = store.createUser();
    const p = store.createProject(u.id);
    store.addMessage(p.id, { role: 'user', text: 'Сделай сайт', attachments: [{ path: 'assets/a.png' }] });
    store.addMessage(p.id, { role: 'assistant', text: 'Готово', steps: [{ kind: 'write', path: 'index.html' }], versionId: 7 });
    const [q, a] = store.listMessages(p.id);
    assert.deepEqual(q.attachments, [{ path: 'assets/a.png' }]);
    assert.deepEqual(q.steps, []);
    assert.deepEqual(a.steps, [{ kind: 'write', path: 'index.html' }]);
    assert.equal(a.version_id, 7);
  })
);
