// Панель агента: история разговора, живой ход работы (мысли, файлы, проверки) и поле ввода.
import { h, icon, clear, toast, autosize, plural } from './ui.js';
import { post, uploadAsset } from './api.js';
import { renderMarkdown } from './md.js';
import { redeemDialog } from './home.js';

const VERB = {
  write_file: 'Пишу',
  edit_file: 'Правлю',
  read_file: 'Читаю',
  delete_file: 'Удаляю',
  check_site: 'Проверяю в браузере',
  find_photos: 'Ищу фото',
};

function countsText(c) {
  if (!c) return '';
  const parts = [];
  if (c.errors) parts.push(`${c.errors} ${plural(c.errors, ['ошибка', 'ошибки', 'ошибок'])}`);
  if (c.warnings) parts.push(`${c.warnings} ${plural(c.warnings, ['замечание', 'замечания', 'замечаний'])}`);
  return parts.length ? parts.join(' · ') : 'всё чисто';
}

function stat(added, removed) {
  if (added == null && removed == null) return null;
  return h('span', { class: 'stat' }, h('span', { class: 'a' }, `+${added || 0}`), removed ? h('span', { class: 'd' }, `−${removed}`) : null);
}

function mdBlock(text) {
  const el = h('div', { class: 'md' });
  el.innerHTML = renderMarkdown(text);
  return el;
}

export function createAgentPanel(ctx) {
  const thread = h('div', { class: 'thread', 'aria-live': 'polite' });
  const textarea = h('textarea', { rows: 1, placeholder: 'Что поменять? Например: сделай шапку компактнее, добавь раздел с ценами', 'aria-label': 'Сообщение агенту' });
  const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif', multiple: true, class: 'sr-only' });
  const chips = h('div', { class: 'chips hidden' });
  const sendBtn = h('button', { class: 'send', 'aria-label': 'Отправить' }, icon('arrow-up'));
  const hint = h('span', { class: 'grow' });
  const attachments = []; // { path, url, uploading }
  let running = false;
  let es = null;
  let live = null;
  let pendingUploads = 0;

  const el = h(
    'aside',
    { class: 'agent' },
    h('div', { class: 'pane-head' }, icon('message-square', { size: 14 }), h('span', { class: 'grow' }, 'Агент'), h('span', { class: 'tag hidden', id: 'agent-state' })),
    thread,
    h(
      'div',
      { class: 'composer' },
      h('div', { class: 'composer-box' }, chips, textarea, h('div', { class: 'composer-bar' }, h('button', { class: 'btn ghost sm icon', title: 'Приложить картинки', 'aria-label': 'Приложить картинки', onclick: () => fileInput.click() }, icon('paperclip')), fileInput, hint, sendBtn))
    )
  );
  const stateTag = el.querySelector('#agent-state');
  autosize(textarea, 220);

  function updateHint() {
    const me = ctx.me();
    const free = me.freePaused ? 'Бесплатные на сегодня разобрали' : `Бесплатных сегодня: ${me.freeLeft} из ${me.freeDaily}`;
    hint.textContent = running ? 'Работаю… можно остановить' : me.demo ? 'Демо-режим' : `${free}${me.credits ? ` · купленных: ${me.credits}` : ''}`;
    sendBtn.classList.toggle('stop', running);
    clear(sendBtn).append(icon(running ? 'square' : 'arrow-up'));
    sendBtn.setAttribute('aria-label', running ? 'Остановить' : 'Отправить');
    sendBtn.disabled = !running && (pendingUploads > 0 || (!textarea.value.trim() && !attachments.length));
    stateTag.classList.toggle('hidden', !running);
    if (running) clear(stateTag).append(icon('loader-circle', { cls: 'spin', size: 12 }), 'работаю');
    stateTag.className = running ? 'tag work' : 'tag hidden';
  }
  textarea.addEventListener('input', updateHint);

  // ---------- вложения ----------
  function renderChips() {
    clear(chips);
    chips.classList.toggle('hidden', !attachments.length);
    for (const a of attachments) {
      chips.append(
        h(
          'div',
          { class: `chip${a.uploading ? ' loading' : ''}` },
          h('img', { src: a.url, alt: a.path || 'загружается' }),
          h('button', { 'aria-label': 'Убрать', onclick: () => {
            attachments.splice(attachments.indexOf(a), 1);
            renderChips();
            updateHint();
          } }, icon('x'))
        )
      );
    }
  }

  async function addFiles(list) {
    for (const f of list) {
      if (!f.type.startsWith('image/')) continue;
      if (attachments.length >= 8) break;
      const a = { url: URL.createObjectURL(f), uploading: true, path: null };
      attachments.push(a);
      pendingUploads++;
      renderChips();
      updateHint();
      try {
        const { file } = await uploadAsset(ctx.id, f);
        a.path = file.path;
        a.uploading = false;
        ctx.filesChanged();
      } catch (err) {
        toast(err.message, 'err');
        attachments.splice(attachments.indexOf(a), 1);
      } finally {
        pendingUploads--;
        renderChips();
        updateHint();
      }
    }
  }
  fileInput.addEventListener('change', () => {
    addFiles([...fileInput.files]);
    fileInput.value = '';
  });
  textarea.addEventListener('paste', (e) => {
    const imgs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (imgs.length) {
      e.preventDefault();
      addFiles(imgs);
    }
  });

  // ---------- отрисовка сохранённых сообщений ----------
  function stepRow(s) {
    if (s.kind === 'write' || s.kind === 'edit') {
      const row = h('div', { class: 'step clickable', title: 'Открыть файл', onclick: () => ctx.openFile(s.path) }, icon(s.kind === 'write' && s.created ? 'file-plus' : 'file-pen'), h('span', { class: 'what' }, s.kind === 'edit' ? 'Правка' : s.created ? 'Создал' : 'Переписал'), h('span', { class: 'path' }, s.path), h('span', { class: 'grow' }), stat(s.added, s.removed));
      return row;
    }
    if (s.kind === 'read') return h('div', { class: 'step' }, icon('eye'), h('span', { class: 'what' }, 'Прочитал'), h('span', { class: 'path' }, s.path));
    if (s.kind === 'delete') return h('div', { class: 'step' }, icon('file-x'), h('span', { class: 'what' }, 'Удалил'), h('span', { class: 'path' }, s.path));
    if (s.kind === 'photos') return h('div', { class: 'step' }, icon('image'), h('span', { class: 'what' }, `Нашёл фото: ${s.count}`), h('span', { class: 'path' }, s.query));
    if (s.kind === 'check') {
      const bad = s.counts && (s.counts.errors || s.counts.warnings);
      return h('div', { class: 'step clickable', onclick: () => ctx.openProblems() }, s.browser === false ? icon('triangle-alert') : icon(bad ? 'scan-eye' : 'circle-check', { cls: bad ? '' : 'ok' }), h('span', { class: 'what' }, s.auto ? 'Автопроверка' : 'Проверка в браузере'), h('span', { class: 'grow' }), h('span', { class: 'stat' }, countsText(s.counts)));
    }
    if (s.kind === 'error') return h('div', { class: 'step fail' }, icon('circle-alert'), h('span', { class: 'what' }, s.path || s.name), h('span', { class: 'err', title: s.message }, s.message));
    return null;
  }

  function renderMessage(m) {
    if (m.role === 'user') {
      return h('div', { class: 'msg-user' }, m.text, m.attachments?.length ? h('div', { class: 'atts' }, m.attachments.map((p) => h('img', { src: `/api/projects/${ctx.id}/files/${p}`, alt: p, loading: 'lazy' }))) : null);
    }
    const box = h('div', { class: 'msg-ai' });
    const steps = m.steps || [];
    let group = null;
    let lastText = null;
    for (const s of steps) {
      if (s.kind === 'text') {
        group = null;
        lastText = s.text;
        box.append(mdBlock(s.text));
        continue;
      }
      const row = stepRow(s);
      if (!row) continue;
      if (!group) {
        group = h('div', { class: 'steps-group' });
        box.append(group);
      }
      group.append(row);
    }
    if (m.text && m.text !== lastText) box.append(mdBlock(m.text));
    return box;
  }

  function renderEmpty() {
    const hasSite = ctx.hasSite();
    const ideas = hasSite
      ? ['Сделай первый экран выразительнее', 'Добавь раздел с ответами на частые вопросы', 'Проверь сайт на телефоне и поправь, что не так']
      : ['Сайт кофейни с меню, ценами и картой', 'Страница мастера маникюра с прайсом и записью в WhatsApp', 'Лендинг сервера Minecraft с IP и донатом'];
    return h(
      'div',
      { class: 'thread-empty' },
      h('b', {}, hasSite ? 'Что поменять?' : 'Опиши сайт'),
      hasSite ? 'Пиши обычными словами: я найду нужные файлы, поправлю и проверю результат в браузере.' : 'Кто вы, что предлагаете, для кого, как с вами связаться. Можно приложить фото и логотип — я поставлю их на сайт.',
      h('div', { class: 'suggest' }, ideas.map((t) => h('button', { onclick: () => {
        textarea.value = t;
        textarea.dispatchEvent(new Event('input'));
        textarea.focus();
      } }, t)))
    );
  }

  function scrollDown(force = false) {
    const near = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 160;
    if (force || near) thread.scrollTop = thread.scrollHeight;
  }

  function renderHistory(messages) {
    clear(thread);
    if (!messages.length) thread.append(renderEmpty());
    for (const m of messages) thread.append(renderMessage(m));
    scrollDown(true);
  }

  // ---------- живой ход работы ----------
  function newLive() {
    const box = h('div', { class: 'msg-ai' });
    const status = h('div', { class: 'status-line' }, icon('loader-circle', { cls: 'spin' }), h('span', {}, 'Думаю…'));
    box.append(status);
    thread.querySelector('.thread-empty')?.remove();
    thread.append(box);
    scrollDown(true);
    return { box, status, group: null, text: null, textBuf: '', thinking: null, thinkingBuf: '', rows: new Map(), raf: 0 };
  }

  function setStatus(text) {
    if (!live) return;
    live.status.querySelector('span').textContent = text;
    live.box.append(live.status);
  }

  function closeThinking() {
    if (live?.thinking) {
      live.thinking.open = false;
      live.thinking.querySelector('summary span').textContent = 'Размышления';
      live.thinking = null;
      live.thinkingBuf = '';
    }
  }

  // Шаги подряд собираются в одну группу; текст или размышления между ними начинают новую.
  function ensureGroup() {
    if (!live.group) {
      live.group = h('div', { class: 'steps-group' });
      live.box.insertBefore(live.group, live.status);
    }
    return live.group;
  }

  // Дорисовать текущий блок текста целиком и закрыть его: следующий текст пойдёт в новый блок.
  function closeText() {
    if (live?.text) live.text.innerHTML = renderMarkdown(live.textBuf);
    if (live) {
      live.text = null;
      live.textBuf = '';
    }
  }

  function handle(e) {
    if (!live) live = newLive();
    switch (e.type) {
      case 'turn':
        closeText();
        setStatus('Думаю…');
        break;
      case 'thinking': {
        if (!live.thinking) {
          const body = h('div', { class: 'body' });
          live.thinking = h('details', { class: 'thinking', open: true }, h('summary', {}, icon('brain'), h('span', {}, 'Размышляю')), body);
          live.box.insertBefore(live.thinking, live.status);
          live.group = null;
        }
        live.thinkingBuf += e.text;
        const body = live.thinking.querySelector('.body');
        body.textContent = live.thinkingBuf;
        body.scrollTop = body.scrollHeight;
        break;
      }
      case 'text': {
        closeThinking();
        if (!live.text) {
          live.text = h('div', { class: 'md' });
          live.textBuf = '';
          live.box.insertBefore(live.text, live.status);
          live.group = null;
        }
        live.textBuf += e.text;
        if (!live.raf) {
          const L = live;
          const el = live.text;
          L.raf = requestAnimationFrame(() => {
            L.raf = 0;
            if (L.text === el) el.innerHTML = renderMarkdown(L.textBuf);
            scrollDown();
          });
        }
        setStatus('Пишу ответ…');
        break;
      }
      case 'tool_start': {
        closeThinking();
        closeText();
        const row = h('div', { class: 'step' }, icon('loader-circle', { cls: 'spin' }), h('span', { class: 'what' }, VERB[e.name] || e.name), h('span', { class: 'path' }, ''), h('span', { class: 'grow' }), h('span', { class: 'stat' }, ''));
        ensureGroup().append(row);
        live.rows.set(e.id, { row, name: e.name, path: null, lines: 0 });
        setStatus(e.name === 'check_site' ? 'Открываю сайт на компьютере и телефоне…' : 'Работаю с файлами…');
        break;
      }
      case 'tool_path': {
        const r = live.rows.get(e.id);
        if (!r) break;
        r.path = e.path;
        r.row.querySelector('.path').textContent = e.path;
        if (r.name === 'write_file') ctx.streamStart(e.id, e.path);
        break;
      }
      case 'file_delta': {
        const r = live.rows.get(e.id);
        if (r) {
          r.lines += (e.text.match(/\n/g) || []).length;
          const n = r.lines + 1; // как в итоговом «+N»: строк на одну больше, чем переносов
          r.row.querySelector('.stat').textContent = `${n} ${plural(n, ['строка', 'строки', 'строк'])}`;
        }
        ctx.streamDelta(e.id, e.text);
        break;
      }
      case 'tool_ready': {
        // Файл дописан, но сохранится, когда закончится ответ: крутилку убираем, чтобы не казалось, что пишется всё сразу.
        const r = live.rows.get(e.id);
        if (!r || !['write_file', 'edit_file'].includes(r.name)) break;
        r.row.firstChild.replaceWith(icon(r.name === 'write_file' ? 'file-code' : 'file-pen'));
        if (r.name === 'write_file') r.row.querySelector('.what').textContent = 'Написал';
        break;
      }
      case 'tool_done': {
        const r = live.rows.get(e.id);
        if (!r) break;
        r.done = true;
        const { row } = r;
        row.firstChild.replaceWith(icon(e.ok ? (r.name === 'write_file' ? (e.created ? 'file-plus' : 'file-pen') : r.name === 'edit_file' ? 'file-pen' : r.name === 'read_file' ? 'eye' : r.name === 'delete_file' ? 'file-x' : 'check') : 'circle-alert'));
        if (e.path) row.querySelector('.path').textContent = e.path;
        const what = row.querySelector('.what');
        if (e.ok) {
          what.textContent = { write_file: e.created ? 'Создал' : 'Переписал', edit_file: 'Правка', read_file: 'Прочитал', delete_file: 'Удалил', find_photos: `Нашёл фото: ${e.count ?? 0}` }[r.name] || what.textContent;
          const st = row.querySelector('.stat');
          st.replaceWith(stat(e.added, e.removed) || h('span', { class: 'stat' }, ''));
          if (e.path && (r.name === 'write_file' || r.name === 'edit_file')) {
            row.classList.add('clickable');
            row.addEventListener('click', () => ctx.openFile(e.path));
          }
          if (['write_file', 'edit_file', 'delete_file'].includes(r.name)) ctx.fileChanged(e.path, r.name);
        } else {
          row.classList.add('fail');
          row.querySelector('.stat').replaceWith(h('span', { class: 'err', title: e.error }, e.error || 'Не получилось'));
          if (r.name === 'write_file') ctx.streamCancel(e.id);
        }
        if (r.name === 'write_file') ctx.streamEnd(e.id);
        setStatus('Думаю…');
        break;
      }
      case 'tool_cancel': {
        const r = live.rows.get(e.id);
        r?.row.remove();
        ctx.streamCancel(e.id);
        break;
      }
      case 'retry':
        for (const [id, r] of live.rows) {
          if (!r.done) {
            r.row.remove();
            ctx.streamCancel(id);
            live.rows.delete(id);
          }
        }
        setStatus('Связь дрогнула — повторяю шаг…');
        break;
      case 'status':
        setStatus(e.text);
        break;
      case 'check_start': {
        if (!live.rows.has(e.id)) {
          const row = h('div', { class: 'step' }, icon('loader-circle', { cls: 'spin' }), h('span', { class: 'what' }, e.auto ? 'Автопроверка' : 'Проверяю в браузере'), h('span', { class: 'grow' }), h('span', { class: 'stat' }, ''));
          ensureGroup().append(row);
          live.rows.set(e.id, { row, name: 'check_site', path: null, lines: 0 });
        }
        setStatus('Открываю сайт на компьютере и телефоне…');
        break;
      }
      case 'check_result': {
        const r = live.rows.get(e.id);
        if (r) {
          r.done = true;
          const bad = e.counts && (e.counts.errors || e.counts.warnings);
          r.row.firstChild.replaceWith(e.browser === false ? icon('triangle-alert') : icon(bad ? 'scan-eye' : 'circle-check', { cls: bad ? '' : 'ok' }));
          r.row.querySelector('.what').textContent = e.auto ? 'Автопроверка' : 'Проверка в браузере';
          r.row.querySelector('.stat').textContent = countsText(e.counts);
          r.row.classList.add('clickable');
          r.row.addEventListener('click', () => ctx.openProblems());
        }
        ctx.setQa({ at: Date.now(), counts: e.counts, issues: e.issues, browser: e.browser });
        setStatus('Думаю…');
        break;
      }
      case 'error':
        live.box.insertBefore(h('div', { class: 'msg-error' }, e.message || 'Ошибка'), live.status);
        live.group = null;
        break;
      case 'done':
        finish(e);
        break;
      default:
    }
    scrollDown();
  }

  function finish(e) {
    es?.close();
    es = null;
    running = false;
    closeText();
    const box = live?.box;
    if (box) {
      if (e.message) box.replaceWith(renderMessage(e.message));
      else live.status.remove();
    }
    live = null;
    updateHint();
    ctx.runFinished(e);
    scrollDown(true);
  }

  function connect() {
    es?.close();
    running = true;
    updateHint();
    es = new EventSource(`/api/projects/${ctx.id}/events`);
    es.onmessage = (m) => {
      try {
        handle(JSON.parse(m.data));
      } catch (err) {
        console.error(err);
      }
    };
    es.onerror = () => {
      // Сервер закрыл поток после «done» или перезапустился. Если запуска больше нет — обновим проект целиком.
      if (!running) {
        es?.close();
        return;
      }
      if (es && es.readyState === EventSource.CLOSED) {
        es = null;
        running = false;
        live?.status.remove();
        live = null;
        updateHint();
        ctx.reloadProject();
      }
    };
  }

  async function send(text, atts) {
    if (running) return;
    const message = (text ?? textarea.value).trim();
    const paths = atts ?? attachments.filter((a) => a.path).map((a) => a.path);
    if (!message) {
      textarea.focus();
      return;
    }
    sendBtn.disabled = true;
    try {
      await ctx.beforeRun?.();
      const r = await post(`/api/projects/${ctx.id}/run`, { text: message, attachments: paths });
      if (r.me) ctx.setMe(r.me);
      thread.querySelector('.thread-empty')?.remove();
      thread.append(renderMessage({ role: 'user', text: message, attachments: paths }));
      textarea.value = '';
      attachments.length = 0;
      renderChips();
      textarea.dispatchEvent(new Event('input'));
      live = newLive();
      connect();
      ctx.runStarted();
    } catch (err) {
      // Текст не теряем: вернём его в поле, чтобы можно было отправить ещё раз.
      if (text != null && !textarea.value.trim()) {
        textarea.value = message;
        textarea.dispatchEvent(new Event('input'));
      }
      if (err.code === 'no_credits') redeemDialog(() => ctx.reloadMe(), { buyUrl: ctx.me().buyUrl, reason: err.message });
      else toast(err.message, 'err');
      updateHint();
    }
  }

  async function stop() {
    try {
      await post(`/api/projects/${ctx.id}/stop`);
      setStatus('Останавливаю…');
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  sendBtn.addEventListener('click', () => (running ? stop() : send()));
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (!running) send();
    }
  });

  updateHint();

  return {
    el,
    renderHistory,
    send,
    resume() {
      if (!live) live = newLive();
      connect();
    },
    isRunning: () => running,
    addFiles,
    prefill(text) {
      textarea.value = text;
      textarea.dispatchEvent(new Event('input'));
      textarea.focus();
    },
    focus: () => textarea.focus(),
    updateHint,
    destroy() {
      es?.close();
    },
  };
}
