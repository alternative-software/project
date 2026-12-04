// Сквозная проверка Шарита в браузере: все экраны, генерация, мост, заявки, публикация, ремикс.
// Нужен Playwright с Chromium (npm i -D playwright && npx playwright install chromium).
// Сервер запускать в демо-режиме на чистой базе:
//   DEMO=1 DATA_DIR=/tmp/sharit-e2e PORT=3111 npm start
//   BASE=http://localhost:3111 node scripts/e2e.cjs      (скриншоты — в ./e2e-shots)
const { chromium, devices } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:3111';
const OUT = process.env.OUT || require('path').join(process.cwd(), 'e2e-shots');
const DSF = Number(process.env.DSF || 1);

const errors = [];
const results = [];
function ok(name, cond, extra = '') {
  results.push(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`);
  if (!cond) process.exitCode = 1;
}

function watch(page, label) {
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[${label}] console: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[${label}] pageerror: ${e.message}`));
}

async function shot(page, name) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
}

async function waitGen(page) {
  await page.waitForFunction(() => !document.querySelector('[id^="live-"]'), null, { timeout: 30000 });
}

(async () => {
  require('fs').mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const phone = { ...devices['iPhone 13'], deviceScaleFactor: DSF };
  const ctx = await browser.newContext({ ...phone, locale: 'ru-RU' });
  const page = await ctx.newPage();
  watch(page, 'app');

  // 1. Главная
  await page.goto(BASE + '/');
  await page.waitForSelector('.hero h1');
  ok('главная: заголовок', (await page.textContent('.hero h1')).includes('Шарит уже шарит'));
  ok('главная: пилюля демо', (await page.textContent('#credits-pill')).includes('демо'));
  await shot(page, '01-home');
  await page.evaluate(() => window.scrollTo(0, 900));
  await shot(page, '02-home-knows');

  // 2. Темки
  await page.click('.tabbar [data-route="temki"]');
  await page.waitForSelector('.cards .card');
  const temkiCount = await page.locator('.cards .card').count();
  ok('темки: 11 карточек', temkiCount === 11, String(temkiCount));
  await page.click('[data-filter="audience"]');
  const aud = await page.locator('.cards .card').count();
  ok('темки: фильтр «для аудитории»', aud > 0 && aud < 11, String(aud));
  await page.click('[data-filter="all"]');
  await shot(page, '03-temki');

  // 3. С главной: чип «Сайт барбершопу» → студия → генерация
  await page.goto(BASE + '/#/');
  await page.waitForSelector('[data-temka="biz-site"]');
  await page.click('[data-temka="biz-site"]');
  await page.waitForSelector('.studio');
  await page.waitForSelector('[id^="live-"]');
  await page.waitForTimeout(1600);
  await shot(page, '04-studio-generating');
  await waitGen(page);
  const projectId = page.url().split('/p/')[1];
  ok('студия: проект создан', !!projectId, projectId);
  ok('студия: на мобиле переключилось на сайт', await page.$eval('#st-body', (b) => b.classList.contains('view-site')));
  const frame = page.frameLocator('#st-frame');
  await frame.locator('h1').waitFor();
  ok('превью: сайт барбершопа', (await frame.locator('h1').textContent()).includes('Стрижка'));
  await shot(page, '05-studio-site');

  // 4. Заявка из превью (тестовый режим) + localStorage через мост
  await frame.locator('#booking').scrollIntoViewIfNeeded();
  await frame.locator('#times .chip:not([disabled])').first().click();
  await frame.locator('input[name="name"]').fill('Тимур');
  await frame.locator('input[name="phone"]').fill('+7 900 123-45-67');
  await frame.locator('#book-btn').click();
  await page.waitForSelector('.toast:has-text("Тестовая заявка")', { timeout: 5000 });
  ok('превью: тестовая заявка → тост', (await page.textContent('#toasts')).includes('Тестовая заявка'));
  await frame.locator('#done').waitFor({ state: 'visible' });
  ok('превью: экран «Ты записан»', await frame.locator('#done').isVisible());
  await page.waitForTimeout(400);
  const stored = await page.evaluate((id) => localStorage.getItem('sharit:preview:' + id), projectId);
  ok('мост: localStorage сайта сохранился у родителя', !!stored && stored.includes('Тимур'), stored);
  await shot(page, '06-preview-lead');

  // 5. Правка (edit-протокол): перекрасить
  await page.click('.studio-switch [data-view="chat"]');
  const accentBefore = await frame.locator('body').evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  await page.fill('#st-input', 'сделай другой цвет');
  await page.click('#st-send');
  await page.waitForSelector('[id^="live-"]');
  await waitGen(page);
  await frame.locator('h1').waitFor();
  const accentAfter = await frame.locator('body').evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  ok('правка: акцент сменился', accentBefore && accentAfter && accentBefore !== accentAfter, `${accentBefore} → ${accentAfter}`);
  ok('правка: localStorage пережил перерисовку', (await frame.locator('input[name="name"]').inputValue()) === 'Тимур');
  await page.click('.studio-switch [data-view="chat"]');
  const chatMsgs = await page.locator('#st-log .msg').count();
  ok('чат: 4 сообщения', chatMsgs === 4, String(chatMsgs));
  ok('чат: подсказки под последним', (await page.locator('#st-log .suggest .chip').count()) === 3);
  await shot(page, '07-studio-chat');

  // 6. Откат
  await page.click('#st-undo');
  await page.waitForSelector('.toast:has-text("Откатил")');
  const accentUndo = await frame.locator('body').evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  ok('откат: вернулся старый цвет', accentUndo === accentBefore, accentUndo);

  // 7. Как заработать
  await page.click('#st-money');
  await page.waitForSelector('.plan h2');
  ok('деньги: план показан', (await page.textContent('.plan')).includes('Сообщение клиенту'));
  await page.locator('[data-check="0"]').check();
  ok('деньги: чек-лист сохраняется', (await page.evaluate((id) => localStorage.getItem('sharit:plan:' + id), projectId)) === '[0]');
  await shot(page, '08-money');
  await page.click('.modal-close');

  // 8. Публикация
  await page.click('#st-publish');
  await page.waitForSelector('#pb-go');
  await page.check('#pb-show');
  await shot(page, '09-publish');
  await page.click('#pb-go');
  await page.waitForSelector('#pb-url');
  const url = await page.inputValue('#pb-url');
  ok('публикация: ссылка', /\/s\/[a-z0-9]{7}$/i.test(url), url);
  await shot(page, '10-published');
  await page.click('.modal-close');

  // 9. Опубликованный сайт: бейдж, заявка уходит владельцу, localStorage
  const visitor = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: DSF, locale: 'ru-RU' });
  const vp = await visitor.newPage();
  watch(vp, 'site');
  await vp.goto(url);
  const sf = vp.frameLocator('#site');
  await sf.locator('h1').waitFor();
  ok('сайт: открылся по ссылке', (await vp.title()).includes('Борода'));
  ok('сайт: бейдж «сделано в шарит»', await vp.locator('.sh-badge').isVisible());
  await shot(vp, '11-public-site');
  await sf.locator('#times .chip:not([disabled])').first().click();
  await sf.locator('input[name="name"]').fill('Клиент из тиктока');
  await sf.locator('input[name="phone"]').fill('89001112233');
  await sf.locator('#book-btn').click();
  await sf.locator('#done').waitFor({ state: 'visible' });
  // якорная ссылка внутри iframe не уводит страницу
  await sf.locator('.sticky a').click().catch(() => {});
  ok('сайт: якорь не ломает страницу', vp.url() === url);
  await shot(vp, '12-public-lead');
  await visitor.close();

  // 10. Заявки у владельца
  await page.waitForTimeout(300);
  await page.reload();
  await page.waitForSelector('.studio');
  ok('шапка: счётчик заявок = 1', (await page.textContent('#st-leads-n')) === '1');
  await page.click('#st-leads');
  await page.waitForSelector('.lead-card');
  const leadText = await page.textContent('.lead-card');
  ok('заявки: пришла с сайта', leadText.includes('Клиент из тиктока') && leadText.includes('89001112233'), leadText.slice(0, 120));
  await shot(page, '13-leads');
  await page.click('.modal-close');

  // 11. Код
  await page.click('#st-publish');
  await page.click('#pb-code');
  await page.waitForSelector('#code-ta');
  ok('код: показан', (await page.inputValue('#code-ta')).startsWith('<!DOCTYPE html>'));
  await page.click('.modal-close');

  // 12. Переименование
  await page.click('#st-title');
  await page.fill('#rn-form input', 'Барбершоп для дяди Рустама');
  await page.click('#rn-form button[type="submit"]');
  await page.waitForFunction(() => document.querySelector('#st-title').textContent.includes('дяди Рустама'));
  ok('переименование', true);

  // 13. Мои проекты + витрина
  await page.click('.studio-top a[href="#/me"]');
  await page.waitForSelector('.project-card');
  ok('мои проекты: карточка в сети', (await page.textContent('.project-card')).includes('в сети'));
  await shot(page, '14-projects');
  await page.goto(BASE + '/#/showcase');
  await page.waitForSelector('.show-card');
  ok('витрина: сайт появился', (await page.textContent('.show-card')).includes('Рустама'));
  await shot(page, '15-showcase');

  // 14. Ремикс по ссылке из бейджа
  const slug = url.split('/s/')[1];
  await page.goto(`${BASE}/?remix=${slug}#/`);
  await page.waitForSelector('#rx-ok');
  await shot(page, '16-remix-offer');
  await page.click('#rx-ok');
  await page.waitForSelector('.studio');
  await page.frameLocator('#st-frame').locator('h1').waitFor({ state: 'attached' });
  await shot(page, '16b-remix-studio');
  ok('ремикс: копия с сайтом', (await page.textContent('#st-log')).includes('твоя копия'));
  ok('ремикс: query убран', !page.url().includes('remix='));

  // 15. Вирусный тест: темка → генерация → прохождение
  await page.goto(BASE + '/#/temki');
  await page.waitForSelector('[data-start="viral"]');
  await page.click('[data-start="viral"]');
  await page.waitForSelector('.studio');
  await waitGen(page);
  const af = page.frameLocator('#st-frame');
  await af.locator('#go').click();
  for (let k = 0; k < 8; k++) {
    await af.locator('#answers .ans').nth(k % 4).click();
    await page.waitForTimeout(720);
  }
  await af.locator('#result.on').waitFor({ timeout: 6000 });
  ok('аура: результат', (await af.locator('#r-score').textContent()).length > 0, await af.locator('#r-title').textContent());
  await shot(page, '17-aura-result');

  // 16. Квиз
  await page.goto(BASE + '/#/');
  await page.waitForSelector('[data-temka="quiz"]');
  await page.click('[data-temka="quiz"]');
  await page.waitForSelector('.studio');
  await waitGen(page);
  const qf = page.frameLocator('#st-frame');
  await qf.locator('[data-next]').click();
  await qf.locator('#next').click();
  for (let k = 0; k < 4; k++) {
    await qf.locator('#answers, #step .opts').locator('.opt').nth(1).click();
    await page.waitForTimeout(420);
  }
  await qf.locator('#s-result.on').waitFor();
  ok('квиз: цена посчитана', /₽/.test(await qf.locator('#sum').textContent()), await qf.locator('#sum').textContent());
  await shot(page, '18-quiz-result');

  // 17. «Не знаю, что делать» → совет без сайта
  await page.goto(BASE + '/#/');
  await page.waitForSelector('[data-advice]');
  await page.click('[data-advice]');
  await page.waitForSelector('.studio');
  await waitGen(page);
  ok('совет: ответ без сайта', (await page.textContent('#st-log')).includes('Что берём?'));
  ok('совет: подсказки-кнопки', (await page.locator('#st-log .suggest .chip').count()) === 3);
  await shot(page, '19-advice');

  // 18. Десктоп
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: DSF, locale: 'ru-RU' });
  const dp = await desk.newPage();
  watch(dp, 'desktop');
  await dp.goto(BASE + '/');
  await dp.waitForSelector('.hero h1');
  await shot(dp, '20-desktop-home');
  await dp.fill('#home-input', 'сайт для барбершопа Борода');
  await dp.click('#home-form button[type="submit"]');
  await dp.waitForSelector('.studio');
  await waitGen(dp);
  await dp.frameLocator('#st-frame').locator('h1').waitFor();
  await shot(dp, '21-desktop-studio');
  await desk.close();

  await browser.close();
  console.log(results.join('\n'));
  console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '\nNo console errors');
})().catch((e) => {
  console.log(results.join('\n'));
  console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '');
  console.error('CRASH', e);
  process.exit(1);
});
