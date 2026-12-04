// Сквозная проверка Шарита в настоящем браузере: главная → запуск агента → код пишется в редакторе вживую →
// превью, проблемы, ручная правка, история, публикация, ZIP, телефон.
//
// Нужен Playwright с Chromium. Скрипт сам поднимает сервер в демо-режиме на чистой временной базе:
//   node scripts/e2e.cjs                      скриншоты — в ./e2e-shots
//   BASE=http://localhost:3000 node scripts/e2e.cjs   проверить уже запущенный сервер (тоже в демо-режиме)
//   DSF=2 node scripts/e2e.cjs                скриншоты в двойной плотности
//   SHOTS=jpeg node scripts/e2e.cjs           скриншоты в JPEG (легче, для документации)
const { chromium, devices } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = process.env.OUT || path.join(ROOT, 'e2e-shots');
const DSF = Number(process.env.DSF || 1);
const JPEG = process.env.SHOTS === 'jpeg';

const results = [];
const consoleErrors = [];
const notes = [];
let BASE = process.env.BASE || '';

function report(name, pass, extra = '') {
  results.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? `  — ${extra}` : ''}`);
  if (!pass) process.exitCode = 1;
}

const fail = (why) => {
  throw new Error(why);
};

// Каждая проверка независима: упавшая не останавливает остальные.
async function check(name, fn) {
  try {
    const r = await fn();
    report(name, r !== false, typeof r === 'string' ? r : '');
  } catch (e) {
    report(name, false, String(e.message || e).split('\n')[0]);
  }
}

function watch(page, label) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const where = m.location()?.url || '';
    const fromSite = /\/(p|s)\/[^/]+\//.test(where) || (where && !where.startsWith(BASE));
    (fromSite ? notes : consoleErrors).push(`[${label}] ${m.text()}${where ? ` (${where})` : ''}`);
  });
  page.on('pageerror', (e) => consoleErrors.push(`[${label}] pageerror: ${e.message}`));
}

async function shot(page, name, opts = {}) {
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(OUT, `${name}.${JPEG ? 'jpg' : 'png'}`), ...(JPEG ? { type: 'jpeg', quality: 82 } : {}), ...opts });
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function startServer() {
  if (BASE) return { stop: async () => {} };
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sharit-e2e-'));
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, DEMO: '1', DATA_DIR: dataDir, PORT: String(port), PUBLIC_URL: '', SITES_ORIGIN: '' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`сервер не запустился за 20 секунд:\n${log}`)), 20_000);
    child.stdout.on('data', (d) => {
      log += d;
      if (log.includes('Шарит: http://')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', (d) => (log += d));
    child.on('exit', (code) => reject(new Error(`сервер завершился с кодом ${code}:\n${log}`)));
  });
  BASE = `http://127.0.0.1:${port}`;
  return {
    async stop() {
      child.kill('SIGTERM');
      await new Promise((r) => (child.exitCode != null ? r() : child.once('exit', r)));
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

const idle = (page, timeout = 90_000) => page.waitForSelector('.composer .send:not(.stop)', { timeout });
const editorText = (page) => page.evaluate(() => document.querySelector('.cm-content')?.innerText || '');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = await startServer();
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: DSF, locale: 'ru-RU' });
    const page = await ctx.newPage();
    watch(page, 'компьютер');

    // ---------- главная ----------
    await page.goto(`${BASE}/`);
    await check('главная открывается', async () => {
      await page.waitForSelector('.prompt textarea', { timeout: 10_000 });
      return (await page.title()).includes('Шарит');
    });
    await check('главная говорит, что это демо-режим', async () => (await page.textContent('.prompt-bar')).includes('Демо-режим'));
    await shot(page, '01-home');

    await page.fill('.prompt textarea', 'Сайт для пекарни: хлеб на закваске, завтраки и предзаказ в Telegram');
    await page.click('.prompt button[type=submit]');
    await page.waitForURL(/\/project\/[\w-]+$/, { timeout: 10_000 });
    const id = page.url().split('/').pop();

    // ---------- агент работает: код появляется в редакторе по кусочкам ----------
    await check('агент запускается сам после главной', async () => {
      await page.waitForSelector('.composer .send.stop', { timeout: 10_000 });
      return true;
    });
    await check('пока агент работает, править файлы руками нельзя', async () => {
      const probe = `${BASE}/api/projects/${id}/files/probe.md`;
      const res = await page.request.put(probe, { headers: { 'x-sharit': '1' }, data: { content: 'проверка' } });
      if (res.status() === 200) await page.request.delete(probe, { headers: { 'x-sharit': '1' } });
      return res.status() === 409;
    });
    await check('код пишется в редакторе вживую', async () => {
      await page.waitForSelector('.files .file.writing', { timeout: 15_000 });
      await page.waitForFunction(() => (document.querySelector('.cm-content')?.innerText || '').length > 300, null, { timeout: 15_000 });
      const a = await editorText(page);
      await page.waitForTimeout(150);
      const b = await editorText(page);
      const tab = (await page.textContent('.tabs .tab.active')).trim();
      await shot(page, '02-streaming');
      return b.length !== a.length || (await page.locator('.composer .send.stop').count()) > 0 ? `вкладка ${tab}, ${b.length} символов` : false;
    });

    await check('агент закончил: сайт, проверка и ответ', async () => {
      await idle(page);
      await page.waitForTimeout(600);
      const thread = await page.textContent('.thread');
      if (!/Проверка в браузере/.test(thread)) return false;
      return (await page.locator('.msg-ai').count()) >= 1;
    });
    await shot(page, '03-done');

    await check('название проекта взято из сайта', async () => {
      const title = await page.inputValue('.ws-top input');
      return title === 'Опара' || fail(`«${title}»`);
    });
    await check('в дереве все файлы сайта', async () => {
      const names = await page.$$eval('.files .file', (els) => els.map((e) => e.textContent.trim()));
      const want = ['index.html', 'styles.css', 'script.js', 'favicon.svg', 'DESIGN.md'];
      const missing = want.filter((w) => !names.some((n) => n.includes(w)));
      return !missing.length || fail(`нет: ${missing.join(', ')}`);
    });
    await check('превью показывает сайт во всю высоту', async () => {
      const box = await page.locator('.stage iframe').boundingBox();
      const frame = page.frames().find((f) => f.url().includes('/p/'));
      const title = frame ? await frame.title() : '';
      return box && box.height > 500 && title.includes('Опара') ? `${Math.round(box.width)}×${Math.round(box.height)}, «${title}»` : false;
    });

    // ---------- проблемы ----------
    await check('панель проблем: просит настоящие данные', async () => {
      await page.click('.problems-head');
      await page.waitForTimeout(300);
      const text = await page.textContent('.problems');
      await shot(page, '04-problems');
      await page.click('.problems-head');
      return text.includes('Ждут настоящих данных');
    });

    // ---------- телефон в превью ----------
    await check('превью переключается на телефон', async () => {
      await page.click('.preview-bar .seg button[aria-label="Телефон"]');
      await page.waitForTimeout(500);
      await shot(page, '05-preview-mobile');
      const ok = (await page.locator('.stage.mobile').count()) === 1;
      await page.click('.preview-bar .seg button[aria-label="Компьютер"]');
      return ok;
    });

    // ---------- ручная правка ----------
    await check('ручная правка в редакторе сохраняется по Ctrl+S', async () => {
      await page.click('.files .file:has-text("styles.css")');
      await page.waitForSelector('.tabs .tab.active:has-text("styles.css")');
      await page.click('.cm-content');
      await page.keyboard.press('Control+End');
      await page.keyboard.type('\n/* правка из сквозной проверки */');
      await page.waitForSelector('.tabs .tab.dirty');
      await page.keyboard.press('Control+s');
      await page.waitForSelector('.tabs .tab.dirty', { state: 'detached', timeout: 5000 });
      await shot(page, '06-code');
      const res = await page.request.get(`${BASE}/api/projects/${id}/files/styles.css`);
      return (await res.json()).content.includes('правка из сквозной проверки');
    });

    // ---------- история ----------
    await check('история: версия агента и ручная правка', async () => {
      await page.click('button:has-text("История")');
      await page.waitForSelector('.modal .versions .version');
      const n = await page.locator('.modal .versions .version').count();
      await shot(page, '07-versions');
      await page.keyboard.press('Escape');
      return n >= 2 ? `${n} версии` : false;
    });

    // ---------- публикация ----------
    let siteUrl = '';
    await check('публикация на своём адресе', async () => {
      await page.click('.ws-top .btn.primary');
      await page.fill('.modal input[aria-label="Адрес сайта"]', 'opara-e2e');
      await page.click('.modal button[type=submit]');
      await page.waitForSelector('.modal .live-url a', { timeout: 10_000 });
      siteUrl = await page.getAttribute('.modal .live-url a', 'href');
      await page.keyboard.press('Escape');
      return siteUrl.endsWith('/s/opara-e2e/') ? siteUrl : false;
    });
    await check('опубликованный сайт открывается, на нём плашка Шарита', async () => {
      const live = await ctx.newPage();
      watch(live, 'сайт');
      await live.goto(siteUrl);
      await live.waitForLoadState('networkidle').catch(() => {});
      const title = await live.title();
      const badge = await live.locator('[data-sharit-badge]').count();
      await shot(live, '08-published');
      await live.close();
      return title.includes('Опара') && badge === 1;
    });
    await check('ZIP скачивается', async () => {
      const res = await page.request.get(`${BASE}/api/projects/${id}/export.zip`);
      const buf = await res.body();
      return res.status() === 200 && buf.subarray(0, 2).toString() === 'PK' ? `${Math.round(buf.length / 1024)} КБ` : false;
    });

    // ---------- правка в демо-режиме ----------
    await check('в демо-режиме агент честно объясняет, что правки делает нейросеть', async () => {
      const before = await page.locator('.msg-ai').count();
      await page.fill('.composer textarea', 'Сделай кнопки синими');
      await page.keyboard.press('Enter');
      await page.waitForFunction((n) => document.querySelectorAll('.msg-ai').length > n && /демо-режим/.test(document.querySelectorAll('.msg-ai')[document.querySelectorAll('.msg-ai').length - 1].textContent), before, { timeout: 20_000 });
      await idle(page);
      return true;
    });

    // ---------- главная со списком ----------
    await check('сайт появился в «Моих сайтах» с отметкой «На сайте»', async () => {
      await page.goto(`${BASE}/`);
      await page.waitForSelector('.grid .card');
      const card = await page.textContent('.grid .card');
      await shot(page, '09-home-projects');
      return card.includes('Опара') && card.includes('На сайте');
    });

    // ---------- телефон ----------
    const m = await browser.newContext({ ...devices['iPhone 13'], storageState: await ctx.storageState(), locale: 'ru-RU' });
    const mp = await m.newPage();
    watch(mp, 'телефон');
    await mp.goto(`${BASE}/project/${id}`);
    await check('телефон: вкладки Сайт, Агент, Код', async () => {
      await mp.waitForSelector('.mtabs');
      await mp.waitForTimeout(1200);
      await shot(mp, '10-m-site');
      await mp.click('.mtabs button[data-k="agent"]');
      await mp.waitForTimeout(300);
      const composer = await mp.locator('.composer textarea').isVisible();
      await shot(mp, '11-m-agent');
      await mp.click('.mtabs button[data-k="code"]');
      await mp.waitForSelector('.cm-editor', { state: 'visible' });
      await shot(mp, '12-m-code');
      return composer;
    });
    await check('телефон: страница не шире экрана', async () => {
      const w = await mp.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      return w[0] <= w[1] || fail(`${w[0]} > ${w[1]}`);
    });
    await mp.goto(`${BASE}/`);
    await mp.waitForSelector('.grid .card');
    await shot(mp, '13-m-home', { fullPage: true });
    await m.close();

    await check('в консоли приложения нет ошибок', async () => !consoleErrors.length || fail(consoleErrors.slice(0, 3).join(' | ')));
  } finally {
    await browser.close();
    await server.stop();
  }

  console.log(results.join('\n'));
  if (consoleErrors.length) console.log(`\nОшибки в консоли приложения:\n${consoleErrors.join('\n')}`);
  if (notes.length) console.log(`\nСообщения со страниц сайта (не ошибки приложения):\n${[...new Set(notes)].slice(0, 10).join('\n')}`);
  console.log(`\nСкриншоты: ${OUT}`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
