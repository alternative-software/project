// Демо-режим: сайт работает без ключа Claude — готовые примеры и имитация стрима.
// Как только в .env появится ANTHROPIC_API_KEY, всё это перестаёт использоваться.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml } from './protocol.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const sitesDir = path.join(here, '..', 'demo-sites');

function loadSite(name) {
  try {
    return fs.readFileSync(path.join(sitesDir, name), 'utf8').trim();
  } catch {
    return null;
  }
}

const SITES = {
  barber: () => loadSite('barber.html'),
  quiz: () => loadSite('quiz.html'),
  aura: () => loadSite('aura.html'),
};

const ACCENTS = ['#ff4d8d', '#7c5cff', '#00c2a8', '#ff8a00', '#2f80ff', '#c6ff3d', '#e0b354'];

const FENCE = '```';

function pickKind(text, temka) {
  const t = String(text || '').toLowerCase();
  if (temka === 'biz-site' || /барбер|стрижк|салон|ногт|маникюр|автомойк|шиномонтаж|бизнес|парикмах/.test(t)) return 'barber';
  if (temka === 'quiz' || temka === 'calc' || /квиз|потол|окн|ремонт|кухн|калькул|рассчит/.test(t)) return 'quiz';
  if (temka === 'viral' || /тест|аур|вирус|тикток|прикол|персонаж|какой ты/.test(t)) return 'aura';
  return 'generic';
}

function wantsAdvice(text) {
  const t = String(text || '').toLowerCase();
  const advice = /не знаю|не шарю|заработ|бабк|деньг|темк|что делать|с чего начать|помоги|посоветуй/.test(t);
  const concrete = /сайт|лендинг|квиз|тест|меню|магазин|приглаш|трекер|калькул|барбер|сделай/.test(t);
  return advice && !concrete;
}

function genericSite(userText) {
  const headline = escapeHtml(String(userText || 'Мой проект').replace(/^(сделай|создай|хочу|нужен|нужна|нужно)\s+/i, '').slice(0, 90));
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Мой проект</title>
<meta name="description" content="Сайт, собранный в Шарите за минуту">
<style>
  :root { --accent: #7c5cff; --bg: #0d0d14; --card: #161622; --text: #f4f4f8; --muted: #a3a3b8; }
  * { box-sizing: border-box; margin: 0; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
  .wrap { max-width: 960px; margin: 0 auto; padding: 0 20px; }
  header { padding: 20px 0; display: flex; justify-content: space-between; align-items: center; }
  .logo { font-weight: 900; letter-spacing: -0.02em; font-size: 20px; }
  .logo span { color: var(--accent); }
  .hero { padding: 56px 0 48px; }
  .tag { display: inline-block; padding: 6px 12px; border-radius: 999px; background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--accent); font-weight: 700; font-size: 13px; }
  h1 { font-size: clamp(34px, 8vw, 64px); line-height: 1.02; letter-spacing: -0.03em; margin: 16px 0; font-weight: 900; }
  .lead { color: var(--muted); font-size: 18px; max-width: 560px; }
  .btn { display: inline-flex; align-items: center; justify-content: center; min-height: 52px; padding: 0 24px; border-radius: 16px; border: 0; background: var(--accent); color: #fff; font-weight: 800; font-size: 16px; cursor: pointer; text-decoration: none; margin-top: 28px; transition: transform .15s; }
  .btn:active { transform: scale(.97); }
  .grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); padding: 24px 0 56px; }
  .card { background: var(--card); border-radius: 20px; padding: 24px; border: 1px solid #ffffff10; }
  .card b { display: block; font-size: 28px; margin-bottom: 8px; }
  .card p { color: var(--muted); }
  form { background: var(--card); border-radius: 24px; padding: 24px; display: grid; gap: 12px; margin-bottom: 64px; border: 1px solid #ffffff10; }
  input { min-height: 52px; border-radius: 14px; border: 1px solid #ffffff1f; background: #0d0d14; color: var(--text); padding: 0 16px; font-size: 16px; }
  .small { font-size: 12px; color: var(--muted); }
  .ok { display: none; text-align: center; padding: 24px; font-weight: 800; font-size: 20px; }
</style>
</head>
<body>
  <div class="wrap">
    <header><div class="logo">мой<span>.</span>проект</div></header>
    <section class="hero">
      <span class="tag">демо-режим</span>
      <h1>${headline}</h1>
      <p class="lead">Это черновик из демо-режима Шарита. С подключённым Claude здесь будет полноценный сайт ровно под твой запрос.</p>
      <a class="btn" href="#form">Оставить заявку</a>
    </section>
    <section class="grid">
      <div class="card"><b>⚡</b><h3>Быстро</h3><p>Собрано за минуту из одной фразы.</p></div>
      <div class="card"><b>📱</b><h3>С телефона</h3><p>Идеально выглядит на любом экране.</p></div>
      <div class="card"><b>📩</b><h3>Заявки</h3><p>Форма ниже реально отправляет заявки в кабинет.</p></div>
    </section>
    <form id="form">
      <h2>Оставь контакт</h2>
      <input name="name" placeholder="Имя" required>
      <input name="contact" placeholder="Телефон или Telegram" required>
      <button class="btn" type="submit" style="margin-top:0">Отправить</button>
      <p class="small">Нажимая кнопку, вы соглашаетесь на обработку персональных данных</p>
    </form>
    <div class="ok" id="ok">Заявка отправлена 🙌</div>
  </div>
  <script>
    document.getElementById('form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var f = e.target;
      if (window.sharit) await window.sharit.lead({ 'Имя': f.name.value, 'Контакт': f.contact.value });
      f.style.display = 'none';
      document.getElementById('ok').style.display = 'block';
    });
  </script>
</body>
</html>`;
}

const REPLIES = {
  barber:
    'Готово! Сделал тёмный дорогой сайт для барбершопа: услуги с ценами, онлайн-запись (заявки прилетят тебе в кабинет), адрес и кнопки мессенджеров. Название, цены и адрес — заглушки, поменяю одной фразой.',
  quiz:
    'Сделал квиз «узнай цену за минуту»: 5 вопросов карточками, прогресс-бар и примерный расчёт в конце. Все ответы уходят в заявку — бизнесу такое заходит.',
  aura:
    'Лови вирусный тест «Какой у тебя уровень ауры» 🔮 8 угарных вопросов, результат-карточка для сторис и кнопка «поделиться». Такое кидают друзьям пачками.',
  generic:
    'Собрал черновик. Это демо-режим, поэтому сайт простой — с подключённым Claude я сделаю ровно то, что ты описал, и в нормальном дизайне.',
};

const SUGGESTIONS = {
  barber: 'Поменяй название и город | Сделай светлую версию | Как на этом заработать?',
  quiz: 'Добавь шаг про бюджет | Поменяй цвета | Как на этом заработать?',
  aura: 'Добавь ещё 2 вопроса | Сделай ярче | Как это раскрутить?',
  generic: 'Поменяй цвет | Добавь отзывы | Как на этом заработать?',
};

// Сырой ответ «как от нейросети» — идёт через тот же парсер, что и настоящий.
export function demoStudioRaw(project, userText) {
  if (!project.html && wantsAdvice(userText)) {
    return [
      'Смотри, без опыта проще всего зайти так:',
      '1) 💈 Сайт для бизнеса без сайта — находишь барбершоп без сайта на Яндекс Картах, делаешь демо за вечер и предлагаешь за 5–15к.',
      '2) 💌 Сайт-приглашение на свадьбу — продаётся через Авито, 3–10к за штуку.',
      '3) 🔮 Вирусный тест для тиктока — денег сразу нет, но может залететь и собрать тебе аудиторию.',
      'Что берём?',
      '',
      'ПОДСКАЗКИ: Сделай сайт для барбершопа | Сделай квиз для ремонта | Сделай вирусный тест',
    ].join('\n');
  }

  if (project.html) {
    const m = /--accent:\s*(#[0-9a-fA-F]{3,8})\s*;/.exec(project.html);
    if (!m) {
      return 'В демо-режиме я умею только перекрашивать сайт, а тут нет цветовой переменной. С подключённым Claude пойму любую правку.\n\nПОДСКАЗКИ: Как на этом заработать? | Опубликуй сайт';
    }
    const current = m[1].toLowerCase();
    const next = ACCENTS.find((c) => c !== current) || '#7c5cff';
    return [
      'Перекрасил акцентный цвет 🎨 В демо-режиме я умею только это — с подключённым Claude понимаю любые правки: «сделай дороже», «добавь отзывы», «переведи на английский».',
      '',
      FENCE + 'edit',
      '<<<<<<< SEARCH',
      m[0],
      '=======',
      `--accent: ${next};`,
      '>>>>>>> REPLACE',
      FENCE,
      '',
      'ПОДСКАЗКИ: Перекрась ещё раз | Как на этом заработать? | Опубликуй сайт',
    ].join('\n');
  }

  const kind = pickKind(userText, project.temka);
  const html = (SITES[kind] && SITES[kind]()) || genericSite(userText);
  return `${REPLIES[kind]}\n\n${FENCE}html\n${html}\n${FENCE}\n\nПОДСКАЗКИ: ${SUGGESTIONS[kind]}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Имитация стрима: «мысли», потом текст и код кусочками.
export async function streamText(raw, onEvent, { fast = false } = {}) {
  const thoughts = ['Понял задачу, прикидываю структуру… ', 'Подбираю стиль под нишу… ', 'Пишу тексты, которые продают… '];
  for (const t of thoughts) {
    onEvent({ type: 'thinking', text: t });
    if (!fast) await sleep(350);
  }
  const fenceAt = raw.indexOf(FENCE);
  let i = 0;
  while (i < raw.length) {
    const inCode = fenceAt >= 0 && i >= fenceAt;
    const step = inCode ? 160 : 6;
    onEvent({ type: 'text', text: raw.slice(i, i + step) });
    i += step;
    if (!fast) await sleep(inCode ? 12 : 18);
  }
}

const PLANS = {
  clients: (title) => ({
    headline: 'Как поднять 15–40к на таких сайтах за месяц',
    who_pays: 'Владельцы малого бизнеса без сайта: барбершопы, салоны, автомойки, студии маникюра в твоём городе.',
    price: { range: '5 000–15 000 ₽ за сайт + 1 000–2 000 ₽/мес за поддержку', comment: 'Первому клиенту можно отдать дешевле ради отзыва и кейса.' },
    first_week: [
      'День 1: найди на Яндекс Картах или 2ГИС 30 мест в своём городе без сайта (в карточке нет ссылки на сайт).',
      'День 2: сделай в Шарите 3 демо-сайта с их названиями и опубликуй.',
      'День 3: напиши владельцам в WhatsApp или Telegram — сообщение ниже. Цель: 30 сообщений.',
      'День 4: ответь всем, кто ответил; покажи сайт с телефона, предложи поправить под них бесплатно.',
      'День 5: сними тикток «сделал сайт барбершопу за вечер» — это и реклама тебя, и портфолио.',
      'День 6–7: ещё 30 сообщений и созвоны с теплыми. Первая сделка — обычно после 40–60 сообщений.',
    ],
    where_to_find: [
      'Яндекс Карты и 2ГИС: карточки без сайта, но с хорошим рейтингом',
      'Авито Услуги: мастера, у которых только объявление',
      'Telegram-чаты твоего города и районов',
      'Вывески в твоём районе — зайти лично тоже работает',
    ],
    dm_script:
      'Здравствуйте! Увидел ваш барбершоп на Яндекс Картах — классные отзывы. Заметил, что у вас нет своего сайта, и сделал демо-версию: [ссылка на сайт]. Там онлайн-запись, услуги с ценами и кнопки мессенджеров. Если нравится — доработаю под вас и подключу заявки, стоимость 7 000 ₽. Если нет — просто удалю, без обид 🙂',
    tiktok: {
      hook: 'Сделал барбершопу сайт за вечер и продал за 7 000 ₽',
      scenes: [
        'Карточка барбершопа на картах без сайта — «вот такие места ищу»',
        'Пишешь в Шарите одну фразу — сайт собирается на глазах',
        'Листаешь готовый сайт с телефона, показываешь запись',
        'Скрин переписки с владельцем (замазать имена)',
        'Финал: «за вечер — 7к, а таких мест в городе сотни»',
      ],
      caption: `Вайбкод, который реально приносит деньги. Проект: ${title}`,
      hashtags: ['#вайбкодинг', '#заработокшкольнику', '#темка', '#нейросети', '#фриланс'],
    },
    upsells: ['Поддержка и правки — 1–2 тыс ₽/мес', 'Квиз для рекламы — +5–10 тыс ₽', 'Оформление карточки на Яндекс Картах — +2–3 тыс ₽'],
    honest_note:
      'Это не кнопка «бабло»: будут игноры и отказы, это норма. Если тебе нет 18 — оплату и договоры веди через родителей.',
  }),
  audience: (title) => ({
    headline: 'Как раскрутить тест и превратить охваты в деньги',
    who_pays: 'Сразу — никто. Деньги приходят потом: реклама в твоём канале, донаты, продажа своих штук аудитории.',
    price: { range: '0 ₽ сразу; от 500–3000 ₽ за рекламный пост, когда в канале 1–5 тыс. человек', comment: 'Главная цель первой недели — охваты и подписчики, а не деньги.' },
    first_week: [
      'День 1: опубликуй тест, пройди его сам, заскринь самый смешной результат.',
      'День 2: сними 3 ролика: реакция друзей, «проверяю ауру у бати», «выбил максимум».',
      'День 3: кинь тест в 5 чатов и попроси скинуть результат в ответ.',
      'День 4: в конце теста добавь ссылку на свой Telegram-канал (попроси Шарита).',
      'День 5–7: по ролику в день, повторяй то, что залетело.',
    ],
    where_to_find: ['Тикток и Reels: реакции и челленджи', 'Сторис друзей: результат-карточка', 'Чаты класса, потока, игровых серверов'],
    dm_script: 'Йоу, проверил свой уровень ауры — вышло +9000 😭 Пройди и скинь свой: [ссылка на сайт]',
    tiktok: {
      hook: 'Проверил ауру у всего класса — у одного вышло минус 1000',
      scenes: ['Даёшь телефон другу: «пройди тест»', 'Его лицо на смешном вопросе', 'Результат-карточка крупно', 'Следующий друг', 'Финал: «ссылка в профиле, кидайте свой результат»'],
      caption: `Проверь свою ауру 🔮 ${title}`,
      hashtags: ['#аура', '#тест', '#рекомендации', '#школа', '#вайбкодинг'],
    },
    upsells: ['Сделать серию тестов под тренды', 'Платный «разбор ауры» — только если готов делать честно и весело', 'Реклама других каналов в конце теста'],
    honest_note: 'Залетает не каждый ролик — пробуй 5–10 вариантов хука. Никаких накруток и спама, иначе бан.',
  }),
};

export function demoMoneyPlan(project) {
  const text = `${project.temka || ''} ${project.title || ''} ${project.html || ''}`.toLowerCase();
  const audience = ['viral', 'tracker', 'shop'].includes(project.temka) || /аур|тест на|вирусн/.test(text);
  return (audience ? PLANS.audience : PLANS.clients)(project.title || 'мой проект');
}
