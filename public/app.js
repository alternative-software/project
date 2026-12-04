// Шарит — фронтенд (без сборки и фреймворков).
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
const isTouch = matchMedia('(pointer: coarse)').matches;

const state = {
  me: null,
  demo: false,
  buyUrl: '',
  temki: [],
  studio: null, // открытая студия
  gens: new Map(), // projectId -> идущая генерация
  autosend: null, // { id, text, images } — отправить сразу после открытия студии
};

// ---------------------------------------------------------------- утилиты
async function api(path, { method = 'GET', body } = {}) {
  const res = await fetch('/api' + path, {
    method,
    credentials: 'same-origin',
    headers: body !== undefined ? { 'content-type': 'application/json', 'x-sharit': '1' } : { 'x-sharit': '1' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) {
    const e = new Error(data.error || `Ошибка ${res.status}`);
    e.status = res.status;
    e.code = data.code;
    throw e;
  }
  return data;
}

async function streamChat(projectId, payload, onEvent) {
  const res = await fetch(`/api/projects/${projectId}/chat`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-sharit': '1' },
    body: JSON.stringify(payload),
  });
  if (!res.ok || !res.body) {
    let data = {};
    try {
      data = await res.json();
    } catch {}
    const e = new Error(data.error || `Ошибка ${res.status}`);
    e.code = data.code;
    throw e;
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let finished = false;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      for (const line of chunk.split('\n')) {
        if (!line.startsWith('data: ')) continue;
        let ev;
        try {
          ev = JSON.parse(line.slice(6));
        } catch {
          continue;
        }
        if (ev.type === 'done' || ev.type === 'error') finished = true;
        onEvent(ev);
      }
    }
  }
  if (!finished) throw new Error('Связь оборвалась. Обнови страницу — если сайт успел собраться, он сохранится.');
}

function toast(text, kind = '') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.innerHTML = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 6000 : 3800);
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast('Скопировано ✌️', 'good');
}

function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'только что';
  if (s < 3600) return `${Math.floor(s / 60)} мин назад`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч назад`;
  return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

const kb = (n) => (n < 1024 ? `${n} Б` : `${(n / 1024).toFixed(1)} КБ`);

function hueOf(str) {
  let h = 0;
  for (const c of String(str)) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 160) + 'px';
}

// Сжимаем картинку перед отправкой (телефонные фото весят много).
async function prepareImage(file) {
  const toB64 = (blob) =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  if (file.type === 'image/gif' && file.size < 3_000_000) {
    const url = await toB64(file);
    return { mediaType: 'image/gif', data: url.split(',')[1], preview: url };
  }
  const url = await toB64(file);
  const img = await new Promise((resolve, reject) => {
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error('Не получилось открыть картинку'));
    i.src = url;
  });
  const max = 1600;
  const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * k));
  const h = Math.max(1, Math.round(img.naturalHeight * k));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(img, 0, 0, w, h);
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  const out = canvas.toDataURL(type, 0.86);
  return { mediaType: type, data: out.split(',')[1], preview: out };
}

function bindAttach(input, list, redraw) {
  input.addEventListener('change', async () => {
    for (const f of [...input.files].slice(0, 3 - list.length)) {
      if (!f.type.startsWith('image/')) continue;
      try {
        list.push(await prepareImage(f));
      } catch (e) {
        toast(esc(e.message), 'error');
      }
    }
    input.value = '';
    redraw();
  });
}

function thumbsHtml(list) {
  return list
    .map((img, i) => `<div class="thumb"><img src="${img.preview}" alt=""><button type="button" data-rm="${i}" aria-label="Убрать">✕</button></div>`)
    .join('');
}

function renderPill() {
  const pill = $('#credits-pill');
  if (!state.me) return;
  if (state.demo) {
    pill.className = 'pill demo';
    pill.textContent = '🧪 демо';
    pill.title = 'Демо-режим: нейросеть имитируется';
    return;
  }
  pill.className = 'pill' + (state.me.plan === 'pro' ? ' pro' : '');
  pill.textContent = `⚡ ${state.me.freeLeft + state.me.credits}`;
  pill.title = `Бесплатно сегодня: ${state.me.freeLeft} · Купленные: ${state.me.credits}`;
}

function setMe(me) {
  if (!me) return;
  state.me = me;
  renderPill();
}

// ---------------------------------------------------------------- модалки
function escClose(e) {
  if (e.key === 'Escape') closeModal();
}

function openModal(html, onMount) {
  closeModal();
  $('#modal-root').innerHTML = `<div class="modal-backdrop" id="modal-bd"><div class="modal" role="dialog" aria-modal="true">${html}</div></div>`;
  const bd = $('#modal-bd');
  bd.addEventListener('click', (e) => {
    if (e.target === bd || e.target.closest('[data-close]')) closeModal();
  });
  document.addEventListener('keydown', escClose);
  if (onMount) onMount(bd.querySelector('.modal'));
}

function closeModal() {
  $('#modal-root').innerHTML = '';
  document.removeEventListener('keydown', escClose);
}

const modalHead = (title) =>
  `<div class="modal-head"><h2>${title}</h2><button class="modal-close" data-close aria-label="Закрыть">✕</button></div>`;

function confirmModal(title, text, okLabel, onOk) {
  openModal(
    `${modalHead(title)}<p class="muted">${text}</p><div class="actions"><button class="btn btn-danger" id="cf-ok">${okLabel}</button><button class="btn btn-ghost" data-close>Отмена</button></div>`,
    (m) => {
      $('#cf-ok', m).addEventListener('click', async () => {
        closeModal();
        await onOk();
      });
    }
  );
}

function openPro() {
  const me = state.me || { freeLeft: 0, freeDaily: 0, credits: 0 };
  const top = state.demo
    ? `<p>Сейчас <b>демо-режим</b>: нейросеть имитируется, лимитов нет. Как только владелец сайта добавит ключ Claude, Шарит начнёт делать что угодно по твоему описанию.</p>`
    : `<div class="plan-block"><h3>Осталось генераций</h3><div class="big">${me.freeLeft + me.credits}</div>
       <p class="muted">Бесплатно: ${me.freeLeft} из ${me.freeDaily} в день · Купленные: ${me.credits}</p></div>`;
  openModal(
    `${modalHead('⚡ Генерации и Pro')}
    ${top}
    <div class="plan-block"><h3>Что даёт Pro</h3><ul>
      <li>Пачка генераций сверх бесплатных — не сгорают</li>
      <li>Можно убрать бейдж «сделано в шарит» — чтобы отдавать сайты клиентам под их брендом</li>
    </ul></div>
    ${state.buyUrl ? `<a class="btn btn-primary btn-lg btn-block" style="margin-top:16px" href="${esc(state.buyUrl)}" target="_blank" rel="noopener">Купить генерации</a>` : ''}
    <div class="plan-block"><h3>Есть промокод?</h3>
      <form id="redeem-form" class="copy-row" style="margin-top:0">
        <input class="field" name="code" placeholder="SHARIT-XXXX-XXXX" autocomplete="off" autocapitalize="characters">
        <button class="btn btn-primary" type="submit">Активировать</button>
      </form>
    </div>`,
    (m) => {
      $('#redeem-form', m).addEventListener('submit', async (e) => {
        e.preventDefault();
        const code = e.target.code.value.trim();
        if (!code) return;
        try {
          const r = await api('/redeem', { method: 'POST', body: { code } });
          setMe(r.me);
          closeModal();
          toast(`+${r.added} генераций, теперь ты Pro 💜`, 'good');
        } catch (err) {
          toast(esc(err.message), 'error');
        }
      });
    }
  );
}

// ---------------------------------------------------------------- роутер
function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  if (parts[0] === 'temki') return { name: 'temki' };
  if (parts[0] === 'me') return { name: 'projects' };
  if (parts[0] === 'showcase') return { name: 'showcase' };
  if (parts[0] === 'p' && parts[1]) return { name: 'studio', id: parts[1] };
  return { name: 'home' };
}

async function render() {
  const r = route();
  document.body.classList.toggle('in-studio', r.name === 'studio');
  $$('[data-route]').forEach((a) => a.classList.toggle('active', a.dataset.route === r.name));
  if (state.studio && (r.name !== 'studio' || state.studio.id !== r.id)) leaveStudio();
  closeModal();
  window.scrollTo(0, 0);
  const app = $('#app');
  try {
    if (r.name === 'home') await viewHome(app);
    else if (r.name === 'temki') await viewTemki(app);
    else if (r.name === 'projects') await viewProjects(app);
    else if (r.name === 'showcase') await viewShowcase(app);
    else if (r.name === 'studio') await viewStudio(app, r.id);
  } catch (e) {
    app.innerHTML = `<div class="wrap"><div class="empty" style="margin-top:40px"><div class="big">😵</div><h3>${esc(e.message)}</h3>
      <p>Попробуй обновить страницу.</p><a class="btn btn-primary" href="#/">На главную</a></div></div>`;
  }
}

async function startProject({ text = '', images = [], temka = null }) {
  try {
    const { id } = await api('/projects', { method: 'POST', body: { temka } });
    if (text || images.length) state.autosend = { id, text, images };
    location.hash = `#/p/${id}`;
  } catch (e) {
    toast(esc(e.message), 'error');
  }
}

// ---------------------------------------------------------------- главная
const EXAMPLES = [
  'сделай сайт барберу из моего района, чтоб выглядел дорого',
  'хочу заработать, но ничего не умею — с чего начать?',
  'тест «какой ты персонаж из мема» для тиктока',
  'меню для шаурмичной с предзаказом',
  'приглашение на днюху с анкетой гостей',
];

const QUICK = [
  ['💈 Сайт барбершопу', 'biz-site'],
  ['🧩 Квиз для ремонта', 'quiz'],
  ['🔮 Вирусный тест', 'viral'],
  ['💌 Приглашение', 'invite'],
  ['🍔 Меню для кафе', 'menu'],
];

const KNOWS = [
  ['🧠', 'Понимает с полуслова', 'Пиши как в переписке — со сленгом, ошибками и голосовым вводом. Никаких технических вопросов.'],
  ['💸', 'Знает темки', '11 рабочих способов заработать на сайтах: кому продавать, сколько просить, где искать клиентов.'],
  ['🎨', 'Дизайн как у студии', 'Не шаблон из 2010-го: стиль под нишу, тексты, которые продают, идеально с телефона.'],
  ['📩', 'Заявки работают сразу', 'Формы на сайте присылают клиентов прямо тебе в кабинет — без настроек и бэкенда.'],
  ['🚀', 'Ссылка в один клик', 'Никаких хостингов и доменов: нажал «Опубликовать» — сайт в сети.'],
  ['🎬', 'План продаж и тикток', 'Готовое сообщение клиенту, план на неделю и сценарий ролика под твой проект.'],
];

let placeholderTimer = null;

async function viewHome(app) {
  const pending = [];
  app.innerHTML = `
  <div class="wrap">
    <section class="hero">
      <div class="hero-badge">🧠 вайбкод без скиллов и без ТЗ</div>
      <h1>Тебе не надо шарить.<br><span class="hl">Шарит уже шарит.</span></h1>
      <p class="hero-sub">Пиши как другу — нейросеть сама придумает, сделает и выложит сайт, который можно продать бизнесу или раскрутить в тиктоке.</p>
      <form class="prompt" id="home-form">
        <label class="sr-only" for="home-input">Что сделать?</label>
        <textarea id="home-input" rows="3" maxlength="4000" placeholder="${esc(EXAMPLES[0])}"></textarea>
        <div class="thumbs" id="home-thumbs"></div>
        <div class="prompt-bar">
          <label class="attach" title="Прикрепить картинку: логотип, фото работ">📎<input type="file" accept="image/*" multiple hidden id="home-file"></label>
          <span class="prompt-hint">Можно со сленгом и ошибками — поймёт</span>
          <button class="btn btn-primary btn-lg" type="submit">Погнали →</button>
        </div>
      </form>
      <div class="chips">
        ${QUICK.map(([label, id]) => `<button class="chip" data-temka="${id}">${esc(label)}</button>`).join('')}
        <button class="chip accent" data-advice="1">🤷 Не знаю, что делать</button>
      </div>
    </section>

    <section class="section">
      <h2>Шарит уже знает</h2>
      <p class="lead">Обычной нейросети надо всё объяснять. Шарит заранее прокачан всем, что нужно, чтобы сайт приносил деньги.</p>
      <div class="knows-grid" style="margin-top:20px">
        ${KNOWS.map(([ico, t, d]) => `<div class="know"><div class="ico">${ico}</div><h3>${t}</h3><p>${d}</p></div>`).join('')}
      </div>
    </section>

    <section class="section">
      <h2>Как это работает</h2>
      <div class="steps" style="margin-top:20px">
        <div class="step"><h3>Пишешь, что хочешь</h3><p>Или выбираешь темку. Можно даже «хочу бабки, но не знаю как».</p></div>
        <div class="step"><h3>Шарит делает сайт</h3><p>За минуту: дизайн, тексты, формы заявок. Правишь обычными словами.</p></div>
        <div class="step"><h3>Публикуешь и зарабатываешь</h3><p>Ссылку — клиенту или в тикток. Шарит подскажет, кому и за сколько продать.</p></div>
      </div>
    </section>

    <section class="section hidden" id="home-showcase"></section>

    <footer class="footer">
      <p>Шарит работает на Claude. Доход не гарантирован: Шарит даёт инструмент и план, а результат зависит от тебя.</p>
      <p>Проекты привязаны к этому браузеру.</p>
    </footer>
  </div>`;

  const input = $('#home-input');
  const redraw = () => {
    $('#home-thumbs').innerHTML = thumbsHtml(pending);
  };
  bindAttach($('#home-file'), pending, redraw);
  $('#home-thumbs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (b) {
      pending.splice(Number(b.dataset.rm), 1);
      redraw();
    }
  });
  input.addEventListener('input', () => autoGrow(input));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !isTouch) {
      e.preventDefault();
      $('#home-form').requestSubmit();
    }
  });
  $('#home-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text && !pending.length) {
      input.focus();
      toast('Напиши хоть пару слов — например, «сайт для барбершопа»');
      return;
    }
    startProject({ text, images: pending.splice(0) });
  });
  $$('[data-temka]', app).forEach((b) =>
    b.addEventListener('click', () => {
      const t = state.temki.find((x) => x.id === b.dataset.temka);
      startProject({ text: t ? t.prompt : b.textContent, temka: b.dataset.temka });
    })
  );
  $('[data-advice]', app).addEventListener('click', () =>
    startProject({ text: 'Хочу заработать, но вообще не знаю, что делать. С чего начать?' })
  );

  let n = 0;
  clearInterval(placeholderTimer);
  placeholderTimer = setInterval(() => {
    if (!document.body.contains(input)) return clearInterval(placeholderTimer);
    if (document.activeElement !== input && !input.value) input.placeholder = EXAMPLES[++n % EXAMPLES.length];
  }, 3500);

  api('/showcase')
    .then(({ items }) => {
      if (!items.length) return;
      const box = $('#home-showcase');
      if (!box) return;
      box.classList.remove('hidden');
      box.innerHTML = `<div class="section-head"><div><h2>Витрина</h2><p class="lead">Что уже собрали в Шарите. Понравилось — сделай свою версию.</p></div>
        <a class="btn btn-ghost" href="#/showcase">Вся витрина →</a></div>
        <div class="cards">${items.slice(0, 6).map(showCard).join('')}</div>`;
      bindShowCards(box);
    })
    .catch(() => {});
}

// ---------------------------------------------------------------- темки
async function viewTemki(app) {
  if (!state.temki.length) state.temki = (await api('/temki')).temki;
  let filter = 'all';
  const FILTERS = [
    ['all', 'Все'],
    ['clients', '💼 С клиентами'],
    ['audience', '📣 Для аудитории'],
    ['fast', '⚡ Быстрый старт'],
  ];
  const draw = () => {
    const list = state.temki.filter((t) => filter === 'all' || t.tags.includes(filter));
    app.innerHTML = `<div class="wrap">
      <section class="page-head">
        <h1>Темки, за которые Шарит шарит</h1>
        <p>Выбирай — Шарит уже знает, что должно быть на сайте, кому его продать и сколько просить. Цифры — ориентиры по рынку, а не обещание дохода.</p>
      </section>
      <div class="filters">${FILTERS.map(([id, l]) => `<button class="chip ${filter === id ? 'active' : ''}" data-filter="${id}">${l}</button>`).join('')}</div>
      <div class="cards">${list
        .map(
          (t) => `<article class="card">
            <div class="emoji">${t.emoji}</div>
            <h3>${esc(t.title)}</h3>
            <p class="short">${esc(t.short)}</p>
            <div class="meta">
              <div><span>💰</span><span>${esc(t.price)}</span></div>
              <div><span>👤</span><span>${esc(t.who)}</span></div>
              <div><span>⏱</span><span>${esc(t.speed)}</span></div>
            </div>
            <div class="row"><span class="tag ${t.level === 'изи' ? 'lime' : 'violet'}">${esc(t.level)}</span>
              <button class="btn btn-primary" data-start="${t.id}">Сделать →</button></div>
          </article>`
        )
        .join('')}</div>
    </div>`;
    $$('[data-filter]', app).forEach((b) =>
      b.addEventListener('click', () => {
        filter = b.dataset.filter;
        draw();
      })
    );
    $$('[data-start]', app).forEach((b) =>
      b.addEventListener('click', () => {
        const t = state.temki.find((x) => x.id === b.dataset.start);
        startProject({ text: t.prompt, temka: t.id });
      })
    );
  };
  draw();
}

// ---------------------------------------------------------------- мои проекты
async function viewProjects(app) {
  const { projects } = await api('/projects');
  const emojiOf = (id) => state.temki.find((t) => t.id === id)?.emoji || '✨';
  app.innerHTML = `<div class="wrap">
    <section class="page-head" style="display:flex;align-items:end;justify-content:space-between;gap:16px;flex-wrap:wrap">
      <div><h1>Мои проекты</h1><p>Всё, что ты собрал. Проекты привязаны к этому браузеру.</p></div>
      <a class="btn btn-primary" href="#/">+ Новый</a>
    </section>
    ${
      projects.length
        ? `<div class="cards">${projects
            .map(
              (p) => `<article class="card project-card" data-open="${p.id}">
                <div class="row" style="margin:0;padding:0"><span class="emoji">${emojiOf(p.temka)}</span>
                  <span class="tag ${p.published ? 'lime' : ''}">${p.published ? '● в сети' : p.has_html ? 'черновик' : 'пустой'}</span></div>
                <h3>${esc(p.title)}</h3>
                <div class="stats"><span>👁 ${p.views}</span><span>📩 ${p.leads}</span><span>${timeAgo(p.updated_at)}</span></div>
                <div class="row"><a class="btn btn-ghost" href="#/p/${p.id}">Открыть</a>
                  <button class="icon-btn" data-del="${p.id}" title="Удалить" aria-label="Удалить">🗑</button></div>
              </article>`
            )
            .join('')}</div>`
        : `<div class="empty"><div class="big">📭</div><h3>Пока пусто</h3><p>Опиши идею в одну фразу — Шарит соберёт сайт за минуту.</p>
           <a class="btn btn-primary" href="#/">Сделать первый сайт</a></div>`
    }
  </div>`;
  $$('[data-open]', app).forEach((c) =>
    c.addEventListener('click', (e) => {
      if (e.target.closest('button, a')) return;
      location.hash = `#/p/${c.dataset.open}`;
    })
  );
  $$('[data-del]', app).forEach((b) =>
    b.addEventListener('click', () =>
      confirmModal('Удалить проект?', 'Сайт пропадёт по ссылке, заявки тоже удалятся. Вернуть не получится.', 'Удалить', async () => {
        try {
          await api(`/projects/${b.dataset.del}`, { method: 'DELETE' });
          toast('Удалено');
          viewProjects(app);
        } catch (e) {
          toast(esc(e.message), 'error');
        }
      })
    )
  );
}

// ---------------------------------------------------------------- витрина
function showCard(it) {
  const h = hueOf(it.slug);
  return `<article class="card show-card">
    <div class="cover" style="background:linear-gradient(135deg,hsl(${h} 80% 60%),hsl(${(h + 60) % 360} 80% 45%))">${it.emoji}</div>
    <h3>${esc(it.title)}</h3>
    <div class="row"><span class="muted">👁 ${it.views}</span>
      <span style="display:flex;gap:8px"><a class="btn btn-ghost" href="${esc(it.url)}" target="_blank" rel="noopener">Открыть</a>
      <button class="btn btn-primary" data-remix="${esc(it.slug)}">Ремикс</button></span></div>
  </article>`;
}

function bindShowCards(root) {
  $$('[data-remix]', root).forEach((b) => b.addEventListener('click', () => doRemix(b.dataset.remix)));
}

async function viewShowcase(app) {
  const { items } = await api('/showcase');
  app.innerHTML = `<div class="wrap">
    <section class="page-head"><h1>Витрина</h1><p>Сайты, которые собрали в Шарите. Жми «Ремикс» — получишь копию и переделаешь под себя одной фразой.</p></section>
    ${
      items.length
        ? `<div class="cards">${items.map(showCard).join('')}</div>`
        : `<div class="empty"><div class="big">🏆</div><h3>Витрина пока пустая</h3><p>Собери сайт и опубликуй — он появится здесь первым.</p><a class="btn btn-primary" href="#/">Сделать сайт</a></div>`
    }
  </div>`;
  bindShowCards(app);
}

async function doRemix(slug) {
  try {
    const { id } = await api('/projects', { method: 'POST', body: { remix: slug } });
    location.hash = `#/p/${id}`;
  } catch (e) {
    toast(esc(e.message), 'error');
  }
}

function offerRemix(slug) {
  history.replaceState(null, '', location.pathname + location.hash);
  openModal(
    `${modalHead('Сделать свою версию?')}<p class="muted">Получишь копию этого сайта и переделаешь под себя одной фразой: название, цвета, тексты.</p>
     <div class="actions"><button class="btn btn-primary btn-lg" id="rx-ok">Погнали →</button><button class="btn btn-ghost btn-lg" data-close>Не сейчас</button></div>`,
    (m) => $('#rx-ok', m).addEventListener('click', () => {
      closeModal();
      doRemix(slug);
    })
  );
}

// ---------------------------------------------------------------- студия
function leaveStudio() {
  const S = state.studio;
  if (!S) return;
  S.ro?.disconnect();
  clearInterval(S.tick);
  state.studio = null;
}

async function viewStudio(app, id) {
  const data = await api(`/projects/${id}`);
  setMe(data.me);
  const S = {
    id,
    project: data.project,
    messages: data.messages,
    images: [],
    device: localStorage.getItem('sharit:device') || 'phone',
    partialAt: 0,
  };
  state.studio = S;
  app.innerHTML = `
  <div class="studio">
    <div class="studio-top">
      <a class="icon-btn" href="#/me" title="Мои проекты" aria-label="Назад">←</a>
      <button class="studio-title" id="st-title" title="Переименовать"></button>
      <div class="studio-actions">
        <button class="icon-btn" id="st-undo" title="Откатить последнее изменение" aria-label="Откатить">↶</button>
        <button class="icon-btn" id="st-code" title="Код сайта" aria-label="Код">&lt;/&gt;</button>
        <button class="btn btn-ghost" id="st-leads" title="Заявки">📩<span class="lbl">Заявки</span><span class="badge-count hidden" id="st-leads-n"></span></button>
        <button class="btn btn-ghost" id="st-money" title="Как заработать">💸<span class="lbl">Заработать</span></button>
        <button class="btn btn-primary" id="st-publish">🚀<span class="lbl" id="st-publish-l">Опубликовать</span></button>
      </div>
    </div>
    <div class="studio-switch">
      <button data-view="chat" class="active">💬 Чат</button>
      <button data-view="site">👀 Сайт<span class="dot hidden" id="st-dot"></span></button>
    </div>
    <div class="studio-body view-chat" id="st-body">
      <section class="chat">
        <div class="chat-log" id="st-log"></div>
        <form class="chat-input" id="st-form">
          <div class="thumbs" id="st-thumbs"></div>
          <div class="box">
            <label class="attach" title="Прикрепить картинку">📎<input type="file" accept="image/*" multiple hidden id="st-file"></label>
            <textarea id="st-input" rows="1" maxlength="4000" placeholder="Что сделать или поменять?"></textarea>
            <button class="send" id="st-send" type="submit" aria-label="Отправить">↑</button>
          </div>
        </form>
      </section>
      <section class="preview">
        <div class="preview-bar">
          <div class="seg" id="st-device">
            <button data-device="phone" title="Телефон">📱</button><button data-device="desktop" title="Компьютер">🖥</button>
          </div>
          <div class="status" id="st-status"></div>
        </div>
        <div class="preview-stage" id="st-stage">
          <div class="device" id="st-frame-wrap"><iframe id="st-frame" title="Превью сайта"></iframe></div>
          <div class="preview-empty" id="st-empty"><div><div class="big">✨</div><h3>Тут появится твой сайт</h3><p>Напиши в чат, что сделать</p></div></div>
        </div>
      </section>
    </div>
  </div>`;

  bindStudio(S);
  updateHeader(S);
  renderMessages(S);
  renderPreview(S);
  setDevice(S, S.device);

  const gen = state.gens.get(id);
  if (gen) {
    showLive(S, gen);
  } else if (state.autosend && state.autosend.id === id) {
    const a = state.autosend;
    state.autosend = null;
    sendMessage(S, a.text, a.images);
  }
}

function bindStudio(S) {
  const input = $('#st-input');
  const redraw = () => {
    $('#st-thumbs').innerHTML = thumbsHtml(S.images);
  };
  bindAttach($('#st-file'), S.images, redraw);
  $('#st-thumbs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (b) {
      S.images.splice(Number(b.dataset.rm), 1);
      redraw();
    }
  });
  input.addEventListener('input', () => autoGrow(input));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !isTouch) {
      e.preventDefault();
      $('#st-form').requestSubmit();
    }
  });
  $('#st-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text && !S.images.length) return input.focus();
    input.value = '';
    autoGrow(input);
    const imgs = S.images.splice(0);
    redraw();
    sendMessage(S, text, imgs);
  });
  $('#st-log').addEventListener('click', (e) => {
    const b = e.target.closest('[data-suggest]');
    if (b) return onSuggestion(S, b.dataset.suggest);
    const s = e.target.closest('[data-send]');
    if (s) sendMessage(S, s.dataset.send, []);
  });
  $$('.studio-switch [data-view]').forEach((b) => b.addEventListener('click', () => setView(S, b.dataset.view)));
  $$('#st-device [data-device]').forEach((b) => b.addEventListener('click', () => setDevice(S, b.dataset.device)));
  $('#st-title').addEventListener('click', () => openRename(S));
  $('#st-undo').addEventListener('click', () => doUndo(S));
  $('#st-code').addEventListener('click', () => openCode(S));
  $('#st-leads').addEventListener('click', () => openLeads(S));
  $('#st-money').addEventListener('click', () => openMoney(S));
  $('#st-publish').addEventListener('click', () => openPublish(S));

  const stage = $('#st-stage');
  S.ro = new ResizeObserver(() => fitDevice(S));
  S.ro.observe(stage);
}

function setView(S, view) {
  const body = $('#st-body');
  if (!body) return;
  body.classList.toggle('view-chat', view === 'chat');
  body.classList.toggle('view-site', view === 'site');
  $$('.studio-switch [data-view]').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'site') $('#st-dot')?.classList.add('hidden');
  fitDevice(S);
}

function setDevice(S, device) {
  S.device = device;
  localStorage.setItem('sharit:device', device);
  $$('#st-device [data-device]').forEach((b) => b.classList.toggle('active', b.dataset.device === device));
  $('#st-stage')?.classList.toggle('desktop', device === 'desktop');
  fitDevice(S);
}

function fitDevice(S) {
  const stage = $('#st-stage');
  const frame = $('#st-frame-wrap');
  if (!stage || !frame) return;
  if (S.device === 'desktop' || innerWidth <= 960) {
    frame.style.transform = '';
    return;
  }
  const k = Math.min(1, (stage.clientWidth - 32) / 390, (stage.clientHeight - 32) / 800);
  frame.style.transform = `translate(-50%, -50%) scale(${Math.max(0.3, k)})`;
}

function updateHeader(S) {
  const p = S.project;
  const t = $('#st-title');
  if (!t) return;
  t.innerHTML = `${esc(p.title)}<small>${p.published ? `● в сети · 👁 ${p.views}` : p.html ? 'черновик' : 'новый проект'}</small>`;
  $('#st-undo').disabled = !p.canUndo || state.gens.has(S.id);
  const n = $('#st-leads-n');
  n.textContent = p.leads;
  n.classList.toggle('hidden', !p.leads);
  $('#st-publish-l').textContent = p.published ? 'Ссылка' : 'Опубликовать';
  $('#st-status').innerHTML = p.published
    ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${esc(p.url.replace(/^https?:\/\//, ''))} ↗</a>`
    : p.html
      ? 'черновик · формы работают в тестовом режиме'
      : '';
}

function renderPreview(S) {
  const frame = $('#st-frame');
  if (!frame) return;
  if (!S.project.html) {
    $('#st-empty').classList.remove('hidden');
    return;
  }
  $('#st-empty').classList.add('hidden');
  SharitBridge.mount(frame, S.project.html, {
    storeKey: `sharit:preview:${S.id}`,
    mode: 'preview',
    url: S.project.published ? S.project.url : '',
    onLead: (data) => {
      const brief = Object.entries(data)
        .slice(0, 3)
        .map(([k, v]) => `${esc(k)}: ${esc(v)}`)
        .join(', ');
      toast(`📩 Тестовая заявка: ${brief}<br><small>Настоящие придут, когда сайт опубликован</small>`, 'good');
      return true;
    },
  });
}

function emptyChat(S) {
  const t = state.temki.find((x) => x.id === S.project.temka);
  if (t) {
    return `<div class="chat-empty"><div class="big">${t.emoji}</div><h3>${esc(t.title)}</h3>
      <p>Шарит уже знает, что нужно для этой темки. Жми — или напиши своё: название, город, цены.</p>
      <div class="chips"><button class="chip accent" data-send="${esc(t.prompt)}">⚡ ${esc(t.prompt)}</button></div></div>`;
  }
  const ideas = ['Сайт для барбершопа с онлайн-записью', 'Вирусный тест «какой у тебя уровень ауры»', 'Хочу заработать, но не знаю как'];
  return `<div class="chat-empty"><div class="big">💬</div><h3>Что делаем?</h3><p>Пиши как другу — Шарит поймёт.</p>
    <div class="chips">${ideas.map((i) => `<button class="chip" data-send="${esc(i)}">${esc(i)}</button>`).join('')}</div></div>`;
}

function msgHtml(m, isLast) {
  if (m.role === 'user') {
    const imgs = m.images?.length ? `<div class="imgs">${m.images.map((u) => `<img src="${esc(u)}" alt="">`).join('')}</div>` : '';
    return `<div class="msg user"><div class="bubble">${imgs}${fmt(m.text)}</div></div>`;
  }
  const sug =
    isLast && m.suggestions?.length
      ? `<div class="suggest">${m.suggestions.map((s) => `<button class="chip" data-suggest="${esc(s)}">${esc(s)}</button>`).join('')}</div>`
      : '';
  return `<div class="msg assistant"><div class="avatar">ш</div><div class="bubble">${fmt(m.text)}${
    m.changed ? '<div class="changed">✅ сайт обновлён</div>' : ''
  }</div></div>${sug}`;
}

function renderMessages(S) {
  const log = $('#st-log');
  if (!log) return;
  if (!S.messages.length && !state.gens.has(S.id)) {
    log.innerHTML = emptyChat(S);
    return;
  }
  log.innerHTML = S.messages.map((m, i) => msgHtml(m, i === S.messages.length - 1 && !state.gens.has(S.id))).join('');
  log.scrollTop = log.scrollHeight;
}

function onSuggestion(S, text) {
  if (/заработ|раскрут|продать|продаж/i.test(text)) return openMoney(S);
  if (/опублик/i.test(text)) return openPublish(S);
  sendMessage(S, text, []);
}

function setBusy(S, busy) {
  const send = $('#st-send');
  if (send) send.disabled = busy;
  const undo = $('#st-undo');
  if (undo) undo.disabled = busy || !S.project.canUndo;
}

// ---- генерация
function liveSplit(raw) {
  const m = /```(html|edit)[^\n]*\n?/i.exec(raw);
  const pre = (m ? raw.slice(0, m.index) : raw)
    .replace(/^[ \t*]*ПОДСКАЗКИ[\s\S]*$/m, '')
    .replace(/`{1,3}[a-z]*\s*$/i, '')
    .trim();
  return { reply: pre, kind: m ? m[1].toLowerCase() : null, code: m ? raw.slice(m.index + m[0].length) : '' };
}

function showLive(S, gen) {
  const log = $('#st-log');
  if (!log) return;
  if (!S.messages.length) log.innerHTML = '';
  if (!$(`#live-${S.id}`)) {
    log.insertAdjacentHTML(
      'beforeend',
      `<div class="msg assistant" id="live-${S.id}"><div class="avatar">ш</div><div class="bubble" style="flex:1">
        <div class="live-text"></div>
        <div class="work">
          <div class="work-row"><div class="spinner"></div><b class="work-status">Думаю…</b><span class="work-time">0 с</span></div>
          <div class="work-thought"></div>
          <div class="work-progress"><div></div></div>
          <pre class="work-code"></pre>
        </div>
      </div></div>`
    );
  }
  setBusy(S, true);
  clearInterval(S.tick);
  S.tick = setInterval(() => updateLive(S.id, gen), 1000);
  updateLive(S.id, gen);
  log.scrollTop = log.scrollHeight;
}

function updateLive(projectId, gen) {
  const el = document.getElementById(`live-${projectId}`);
  if (!el) return;
  const { reply, kind, code } = liveSplit(gen.raw);
  const textEl = el.querySelector('.live-text');
  textEl.innerHTML = reply ? fmt(reply) : '';
  textEl.style.marginBottom = reply ? '4px' : '0';
  let status = 'Думаю…';
  let progress = 6;
  if (gen.resetText) {
    status = gen.resetText;
    progress = 30;
  }
  if (kind === 'html') {
    status = `Собираю сайт · ${kb(code.length)}`;
    progress = Math.min(95, 8 + (code.length / 26000) * 87);
  } else if (kind === 'edit') {
    status = 'Вношу правки…';
    progress = 70;
  } else if (gen.raw && !gen.resetText) {
    status = 'Пишу ответ…';
    progress = 10;
  }
  el.querySelector('.work-status').textContent = status;
  el.querySelector('.work-time').textContent = `${Math.round((Date.now() - gen.startedAt) / 1000)} с`;
  el.querySelector('.work-progress div').style.width = `${progress}%`;
  const thought = gen.thinking.replace(/\s+/g, ' ').trim();
  el.querySelector('.work-thought').textContent = thought ? `💭 ${thought.slice(-160)}` : '';
  el.querySelector('.work-code').textContent = code ? code.split('\n').slice(-4).join('\n') : '';

  // Сайт «собирается на глазах»: черновое превью без скриптов.
  const S = state.studio;
  if (S && S.id === projectId && kind === 'html' && Date.now() - S.partialAt > 1300 && /<\/style>/i.test(code)) {
    S.partialAt = Date.now();
    const frame = $('#st-frame');
    if (frame) {
      $('#st-empty').classList.add('hidden');
      SharitBridge.partial(frame, code);
    }
  }
  const log = $('#st-log');
  if (log && log.scrollHeight - log.scrollTop - log.clientHeight < 160) log.scrollTop = log.scrollHeight;
}

async function sendMessage(S, text, images) {
  text = String(text || '').trim();
  if ((!text && !images.length) || state.gens.has(S.id)) return;
  const gen = { raw: '', thinking: '', startedAt: Date.now(), text, images, resetText: '' };
  state.gens.set(S.id, gen);
  S.messages.push({ role: 'user', text: text || '📎 картинки', images: images.map((i) => i.preview), pending: true });
  renderMessages(S);
  showLive(S, gen);
  let raf = 0;
  const schedule = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      updateLive(S.id, gen);
    });
  };
  try {
    await streamChat(S.id, { text, images: images.map(({ mediaType, data }) => ({ mediaType, data })) }, (ev) => {
      if (ev.type === 'thinking') {
        gen.thinking = (gen.thinking + ev.text).slice(-600);
        schedule();
      } else if (ev.type === 'text') {
        gen.raw += ev.text;
        schedule();
      } else if (ev.type === 'reset') {
        gen.raw = '';
        gen.resetText = ev.text;
        schedule();
      } else if (ev.type === 'done') {
        finishGen(S.id, gen, ev);
      } else if (ev.type === 'error') {
        failGen(S.id, gen, ev);
      }
    });
  } catch (e) {
    if (state.gens.get(S.id) === gen) failGen(S.id, gen, { message: e.message, code: e.code });
  }
}

function finishGen(projectId, gen, ev) {
  state.gens.delete(projectId);
  setMe(ev.me);
  const S = state.studio;
  if (!S || S.id !== projectId) {
    toast(`✅ Шарит закончил: <a href="#/p/${projectId}">открыть проект</a>`, 'good');
    return;
  }
  clearInterval(S.tick);
  S.project = ev.project;
  const last = S.messages[S.messages.length - 1];
  if (last && last.pending) last.pending = false;
  S.messages.push(ev.message);
  renderMessages(S);
  updateHeader(S);
  setBusy(S, false);
  if (ev.message.changed) {
    renderPreview(S);
    if (innerWidth <= 960) {
      setView(S, 'site');
      toast(`Готово за ${ev.seconds} с 🔥 Поменять что-то — во вкладке «Чат»`, 'good');
    }
  } else if (S.project.html) {
    renderPreview(S);
  }
}

function failGen(projectId, gen, ev) {
  state.gens.delete(projectId);
  if (ev.me) setMe(ev.me);
  const S = state.studio;
  if (S && S.id === projectId) {
    clearInterval(S.tick);
    const last = S.messages[S.messages.length - 1];
    if (last && last.pending) S.messages.pop();
    renderMessages(S);
    renderPreview(S);
    setBusy(S, false);
    const input = $('#st-input');
    if (input && !input.value) {
      input.value = gen.text;
      autoGrow(input);
    }
    if (!S.images.length && gen.images.length) {
      S.images.push(...gen.images);
      $('#st-thumbs').innerHTML = thumbsHtml(S.images);
    }
  }
  toast(esc(ev.message || 'Ошибка'), 'error');
  if (ev.code === 'no_credits') openPro();
}

// ---- действия студии
async function doUndo(S) {
  try {
    const r = await api(`/projects/${S.id}/undo`, { method: 'POST' });
    S.project = r.project;
    updateHeader(S);
    renderPreview(S);
    toast('Откатил ↶');
  } catch (e) {
    toast(esc(e.message), 'error');
  }
}

function openRename(S) {
  openModal(
    `${modalHead('Название проекта')}<form id="rn-form"><input class="field" name="title" maxlength="80" value="${esc(S.project.title)}">
     <div class="actions"><button class="btn btn-primary" type="submit">Сохранить</button></div></form>`,
    (m) => {
      const f = $('#rn-form', m);
      f.title.focus();
      f.title.select();
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const r = await api(`/projects/${S.id}`, { method: 'PATCH', body: { title: f.title.value } });
          S.project = r.project;
          updateHeader(S);
          closeModal();
        } catch (err) {
          toast(esc(err.message), 'error');
        }
      });
    }
  );
}

function openCode(S) {
  if (!S.project.html) return toast('Сайта пока нет — сначала собери его в чате');
  openModal(
    `${modalHead('&lt;/&gt; Код сайта')}
     <p class="muted">Это готовый HTML-файл: его можно отдать клиенту или залить на любой хостинг.</p>
     <textarea class="field" readonly id="code-ta" style="margin-top:12px">${esc(S.project.html)}</textarea>
     <div class="actions"><a class="btn btn-primary" href="/api/projects/${S.id}/export" download>⬇️ Скачать .html</a>
       <button class="btn btn-ghost" id="code-copy">Скопировать</button></div>`,
    (m) => $('#code-copy', m).addEventListener('click', () => copyText(S.project.html))
  );
}

async function openLeads(S) {
  openModal(`${modalHead('📩 Заявки')}<div id="leads-body"><div class="loading"><div class="spinner"></div>Загружаю…</div></div>`);
  try {
    const { leads } = await api(`/projects/${S.id}/leads`);
    const body = $('#leads-body');
    if (!body) return;
    body.innerHTML = leads.length
      ? leads
          .map(
            (l) => `<div class="lead-card"><div class="when">${new Date(l.created_at).toLocaleString('ru-RU')}</div>
              <dl>${Object.entries(l.data).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>`
          )
          .join('')
      : `<div class="empty"><div class="big">📭</div><h3>Заявок пока нет</h3><p>${
          S.project.published
            ? 'Кинь ссылку клиентам, в сторис или тикток — заявки с форм сайта появятся здесь.'
            : 'Опубликуй сайт — и заявки с его форм будут падать сюда. В превью формы работают в тестовом режиме.'
        }</p></div>`;
  } catch (e) {
    toast(esc(e.message), 'error');
  }
}

function openPublish(S) {
  const p = S.project;
  if (!p.html) return toast('Сначала собери сайт — опиши его в чате');
  const pro = state.me?.plan === 'pro';
  if (!p.published) {
    openModal(
      `${modalHead('🚀 Опубликовать сайт')}
       <p class="muted">Сайт получит ссылку — кидай её клиенту, в сторис, в шапку профиля или в тикток. Формы начнут присылать настоящие заявки.</p>
       <label class="toggle" style="margin-top:12px"><input type="checkbox" id="pb-show" ${p.showcase ? 'checked' : ''}>
         <div>Показывать в витрине<small>Другие увидят твой сайт и смогут сделать ремикс</small></div></label>
       <button class="btn btn-primary btn-lg btn-block" id="pb-go" style="margin-top:8px">🚀 Опубликовать</button>
       <button class="btn btn-ghost btn-block" id="pb-code" style="margin-top:10px">&lt;/&gt; Или забрать код файлом</button>`,
      (m) => {
        $('#pb-code', m).addEventListener('click', () => openCode(S));
        $('#pb-go', m).addEventListener('click', async () => {
          try {
            const r = await api(`/projects/${S.id}/publish`, { method: 'POST', body: { showcase: $('#pb-show', m).checked } });
            S.project = r.project;
            updateHeader(S);
            toast('Сайт в сети 🎉', 'good');
            openPublish(S);
          } catch (e) {
            toast(esc(e.message), 'error');
          }
        });
      }
    );
    return;
  }
  openModal(
    `${modalHead('🎉 Сайт в сети')}
     <p class="muted">Вот ссылка. Её можно кидать куда угодно — сайт открывается с любого телефона.</p>
     <div class="copy-row"><input class="field" readonly value="${esc(p.url)}" id="pb-url"><button class="btn btn-primary" id="pb-copy">Копировать</button></div>
     <div class="actions">
       <a class="btn btn-ghost" href="${esc(p.url)}" target="_blank" rel="noopener">Открыть ↗</a>
       ${navigator.share ? '<button class="btn btn-ghost" id="pb-share">Поделиться</button>' : ''}
       <button class="btn btn-ghost" id="pb-money">💸 Как продать</button>
       <button class="btn btn-ghost" id="pb-code">&lt;/&gt; Код</button>
     </div>
     <p class="muted" style="margin-top:14px">👁 Просмотров: ${p.views} · 📩 Заявок: ${p.leads}</p>
     <label class="toggle" style="margin-top:10px"><input type="checkbox" id="pb-badge" ${p.hideBadge ? 'checked' : ''} ${pro ? '' : 'disabled'}>
       <div>Убрать бейдж «сделано в шарит»<small>Чтобы отдать сайт клиенту под его брендом</small></div>${pro ? '' : '<span class="lock">Pro</span>'}</label>
     <label class="toggle"><input type="checkbox" id="pb-show" ${p.showcase ? 'checked' : ''}><div>Показывать в витрине<small>Можно выключить в любой момент</small></div></label>
     <div class="actions"><button class="btn btn-danger" id="pb-off">Снять с публикации</button></div>`,
    (m) => {
      $('#pb-copy', m).addEventListener('click', () => copyText(p.url));
      $('#pb-share', m)?.addEventListener('click', () => navigator.share({ title: p.title, url: p.url }).catch(() => {}));
      $('#pb-money', m).addEventListener('click', () => openMoney(S));
      $('#pb-code', m).addEventListener('click', () => openCode(S));
      const badge = $('#pb-badge', m);
      badge.closest('label').addEventListener('click', (e) => {
        if (!pro) {
          e.preventDefault();
          openPro();
        }
      });
      badge.addEventListener('change', async () => {
        try {
          const r = await api(`/projects/${S.id}`, { method: 'PATCH', body: { hideBadge: badge.checked } });
          S.project = r.project;
        } catch (e) {
          badge.checked = !badge.checked;
          toast(esc(e.message), 'error');
        }
      });
      const show = $('#pb-show', m);
      show.addEventListener('change', async () => {
        try {
          const r = await api(`/projects/${S.id}`, { method: 'PATCH', body: { showcase: show.checked } });
          S.project = r.project;
        } catch (e) {
          toast(esc(e.message), 'error');
        }
      });
      $('#pb-off', m).addEventListener('click', async () => {
        try {
          const r = await api(`/projects/${S.id}/unpublish`, { method: 'POST' });
          S.project = r.project;
          updateHeader(S);
          closeModal();
          toast('Сайт снят с публикации');
        } catch (e) {
          toast(esc(e.message), 'error');
        }
      });
    }
  );
}

// Цены вида «1 000 ₽» не должны разваливаться по строкам.
const keepNum = (t) => esc(t).replace(/(\d) (?=\d{3}(?!\d))/g, '$1&nbsp;').replace(/(\d) (?=₽|руб|тыс|млн|%)/g, '$1&nbsp;');

function planHtml(p, S) {
  const url = S.project.published ? S.project.url : null;
  const dm = url ? p.dm_script.split('[ссылка на сайт]').join(url) : p.dm_script;
  let done = [];
  try {
    done = JSON.parse(localStorage.getItem(`sharit:plan:${S.id}`) || '[]');
  } catch {}
  const list = (arr) => `<ul>${(arr || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ul>`;
  return `<div class="plan">
    <h2>${keepNum(p.headline)}</h2>
    <div class="plan-block"><h3>👤 Кто платит</h3><p>${esc(p.who_pays)}</p></div>
    <div class="plan-block"><h3>💰 Сколько просить</h3><div class="big">${keepNum(p.price?.range)}</div><p class="muted">${keepNum(p.price?.comment)}</p></div>
    <div class="plan-block"><h3>📅 План на первую неделю</h3>${(p.first_week || [])
      .map(
        (s, i) =>
          `<label class="check ${done.includes(i) ? 'done' : ''}"><input type="checkbox" data-check="${i}" ${done.includes(i) ? 'checked' : ''}><span>${esc(s)}</span></label>`
      )
      .join('')}</div>
    <div class="plan-block"><h3>🔎 Где искать</h3>${list(p.where_to_find)}</div>
    <div class="plan-block"><h3>✉️ Сообщение клиенту</h3><div class="quote">${esc(dm)}</div>
      <div class="actions"><button class="btn btn-ghost" data-copy="dm">Скопировать</button></div></div>
    <div class="plan-block"><h3>🎬 Сценарий для тиктока</h3><p><b>Хук:</b> ${esc(p.tiktok?.hook)}</p>
      <ol style="margin:8px 0;padding-left:20px">${(p.tiktok?.scenes || []).map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
      <p class="muted">${esc(p.tiktok?.caption)}</p><p class="hashtags">${esc((p.tiktok?.hashtags || []).join(' '))}</p>
      <div class="actions"><button class="btn btn-ghost" data-copy="tt">Скопировать сценарий</button></div></div>
    ${p.upsells?.length ? `<div class="plan-block"><h3>➕ Что ещё продать</h3>${list(p.upsells)}</div>` : ''}
    <div class="plan-block honest"><h3>⚠️ Честно</h3><p>${esc(p.honest_note)}</p></div>
    <div class="actions"><button class="btn btn-ghost" id="money-refresh">🔄 Пересобрать план</button>
      ${S.project.published ? '' : '<button class="btn btn-primary" id="money-publish">🚀 Опубликовать сайт</button>'}</div>
  </div>`;
}

async function openMoney(S, refresh = false) {
  if (!S.project.html) return toast('Сначала собери сайт — потом Шарит расскажет, как на нём заработать');
  openModal(
    `${modalHead('💸 Как заработать')}<div id="money-body"><div class="loading"><div class="spinner"></div>Шарит прикидывает, кому и за сколько это продать…</div></div>`
  );
  let plan = S.project.moneyPlan;
  if (!plan || refresh) {
    try {
      const r = await api(`/projects/${S.id}/money`, { method: 'POST', body: { refresh } });
      setMe(r.me);
      plan = r.plan;
      S.project.moneyPlan = plan;
    } catch (e) {
      const body = $('#money-body');
      if (body) body.innerHTML = `<div class="empty"><div class="big">😵</div><h3>${esc(e.message)}</h3><button class="btn btn-primary" id="money-retry">Ещё раз</button></div>`;
      $('#money-retry')?.addEventListener('click', () => openMoney(S, refresh));
      if (e.code === 'no_credits') openPro();
      return;
    }
  }
  const body = $('#money-body');
  if (!body) return;
  body.innerHTML = planHtml(plan, S);
  body.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-check]');
    if (!cb) return;
    const key = `sharit:plan:${S.id}`;
    let done = [];
    try {
      done = JSON.parse(localStorage.getItem(key) || '[]');
    } catch {}
    const i = Number(cb.dataset.check);
    done = cb.checked ? [...new Set([...done, i])] : done.filter((x) => x !== i);
    localStorage.setItem(key, JSON.stringify(done));
    cb.closest('.check').classList.toggle('done', cb.checked);
  });
  body.addEventListener('click', (e) => {
    const c = e.target.closest('[data-copy]');
    if (!c) return;
    if (c.dataset.copy === 'dm') {
      const url = S.project.published ? S.project.url : null;
      copyText(url ? plan.dm_script.split('[ссылка на сайт]').join(url) : plan.dm_script);
    } else {
      const t = plan.tiktok || {};
      copyText(
        `Хук: ${t.hook}\n\n${(t.scenes || []).map((s, i) => `${i + 1}. ${s}`).join('\n')}\n\nПодпись: ${t.caption}\n${(t.hashtags || []).join(' ')}`
      );
    }
  });
  $('#money-refresh')?.addEventListener('click', () => openMoney(S, true));
  $('#money-publish')?.addEventListener('click', () => openPublish(S));
}

// ---------------------------------------------------------------- старт
async function boot() {
  $('#credits-pill').addEventListener('click', openPro);
  window.addEventListener('hashchange', render);
  window.addEventListener('resize', () => state.studio && fitDevice(state.studio));
  await Promise.all([
    api('/me')
      .then((d) => {
        state.demo = d.demo;
        state.buyUrl = d.buyUrl;
        setMe(d.me);
      })
      .catch(() => {}),
    api('/temki')
      .then((d) => {
        state.temki = d.temki;
      })
      .catch(() => {}),
  ]);
  await render();
  const remix = new URLSearchParams(location.search).get('remix');
  if (remix) offerRemix(remix);
}

boot();
