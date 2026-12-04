// Общие помощники тестов: временная папка, сервер на свободном порту, «браузер» с cookie,
// быстрая проверка сайта без Chromium и рабочая папка агента в памяти.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from '../server/index.js';
import { lintProject } from '../server/lint.js';
import { countIssues } from '../server/qa.js';

export function tmpDir(prefix = 'sharit-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// Проверка без браузера: только разбор кода. Для тестов API и агента этого хватает, и это быстро.
export function stubQA() {
  const calls = [];
  return {
    calls,
    async check(site, opts = {}) {
      calls.push(opts);
      const issues = lintProject(site.files, site.assets);
      return { browser: false, issues, counts: countIssues(issues), screenshots: [], thumb: null, ms: 1, pagesChecked: [], page: opts.page || 'index.html' };
    },
    async available() {
      return false;
    },
    lastError: () => 'заглушка',
    async close() {},
  };
}

export async function startServer(overrides = {}) {
  const dataDir = tmpDir();
  const app = createServer({ dataDir, log: () => {}, qa: stubQA(), photos: null, client: null, demoDelay: 0, ...overrides });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    app,
    base,
    store: app.locals.store,
    async close() {
      server.closeAllConnections?.();
      await new Promise((r) => server.close(r));
      app.locals.store.close?.();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

// «Браузер» в миниатюре: хранит cookie сессии и шлёт заголовок x-sharit, как интерфейс.
export function browser(base) {
  let cookie = '';
  async function request(method, url, { body, headers = {}, raw = false, csrf = true } = {}) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (csrf) h['x-sharit'] = '1';
    let payload;
    if (Buffer.isBuffer(body) || body instanceof Uint8Array) payload = body;
    else if (body !== undefined) {
      h['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(base + url, { method, headers: h, body: payload, redirect: 'manual' });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    if (raw) return res;
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : type.startsWith('text/') ? await res.text() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, data, headers: res.headers };
  }
  return {
    request,
    get: (url, opts) => request('GET', url, opts),
    post: (url, body, opts) => request('POST', url, { ...opts, body: body ?? {} }),
    put: (url, body, opts) => request('PUT', url, { ...opts, body }),
    patch: (url, body, opts) => request('PATCH', url, { ...opts, body }),
    del: (url, opts) => request('DELETE', url, opts),
    // Читает поток событий запуска до «done» и возвращает все события.
    async events(projectId) {
      const res = await request('GET', `/api/projects/${projectId}/events`, { raw: true });
      if (!res.ok) throw new Error(`events: ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      const out = [];
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const line = chunk.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          const e = JSON.parse(line.slice(6));
          out.push(e);
          if (e.type === 'done') {
            await reader.cancel();
            return out;
          }
        }
      }
      return out;
    },
  };
}

// Рабочая папка агента в памяти — та же форма, что даёт сервер.
export function memoryWorkspace(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    list: () => [...files.keys()].sort().map((p) => ({ path: p, text: true, size: Buffer.byteLength(files.get(p)), meta: null })),
    read: (p) => (files.has(p) ? files.get(p) : null),
    write: (p, c) => files.set(p, c),
    remove: (p) => files.delete(p),
    site: () => ({ files: Object.fromEntries(files), assets: [], loadAsset: () => null }),
  };
}

// Маленький правильный сайт: проходит проверку кода без ошибок и замечаний.
export function cleanSite({ title = 'Тест', body = '<h1>Привет</h1>' } = {}) {
  return {
    'index.html': `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} — проверка</title><meta name="description" content="Описание сайта для поиска"><meta property="og:title" content="${title}"><link rel="icon" href="favicon.svg"><link rel="stylesheet" href="styles.css"></head><body>${body}</body></html>`,
    'styles.css': 'body{margin:0;font:18px/1.5 system-ui}',
    'favicon.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16"/></svg>',
  };
}

// PNG 3×2 пикселя: настоящий заголовок, чтобы сервер узнал картинку и её размер.
export function tinyPng(width = 3, height = 2) {
  const buf = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8;
  buf[25] = 6;
  return buf;
}
