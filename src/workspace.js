// Рабочее пространство проекта: файлы, превью, код, проблемы и агент — как в редакторе кода, только для сайтов.
import { h, icon, brandMark, clear, toast, modal, confirmDialog, timeAgo, fmtSize, fileIcon, copyText, MOD_KEY } from './ui.js';
import { get, post, put, patch, del, uploadAsset } from './api.js';
import { createEditor } from './editor.js';
import { createAgentPanel } from './agent-panel.js';
import { sortPaths } from '../server/files.js';

const isText = (f) => f.text;
const SEV_ICON = { error: 'circle-alert', warning: 'triangle-alert', info: 'info' };
const VP_LABEL = { desktop: 'компьютер', mobile: 'телефон' };

function slugify(text) {
  const map = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  return String(text || '')
    .toLowerCase()
    .split('')
    .map((c) => map[c] ?? c)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
}

export async function renderWorkspace(root, { id, navigate, me: initialMe }) {
  clear(root);
  let data;
  try {
    data = await get(`/api/projects/${id}`);
  } catch (err) {
    root.append(h('div', { class: 'home' }, h('main', { class: 'home-main' }, h('div', { class: 'empty-note' }, err.status === 404 ? 'Такого проекта нет — возможно, он создан в другом браузере.' : err.message, h('div', { style: { marginTop: '14px' } }, h('button', { class: 'btn', onclick: () => navigate('/') }, icon('arrow-left'), 'К проектам'))))));
    return () => {};
  }

  const S = {
    project: data.project,
    files: data.files,
    versions: data.versions,
    qa: data.qa,
    me: initialMe,
    tabs: ['site'],
    active: 'site',
    saved: new Map(), // путь → сохранённый текст
    dirty: new Set(),
    device: 'desktop',
    page: 'index.html',
    scrollY: 0,
    consoleIssues: [],
    streams: new Map(), // id инструмента → путь
    streamBuf: new Map(), // путь → то, что агент уже написал
    writing: new Set(),
    follow: true,
    problemsOpen: false,
    mtab: 'agent',
    pendingHighlight: null,
  };
  const timers = {};
  const debounce = (key, ms, fn) => {
    clearTimeout(timers[key]);
    timers[key] = setTimeout(fn, ms);
  };
  const hasSite = () => S.files.some((f) => f.path === 'index.html');

  // ---------- каркас ----------
  const titleInput = h('input', { class: 'title-input', value: S.project.title, 'aria-label': 'Название проекта', spellcheck: false });
  const runTag = h('span', { class: 'tag work hidden' }, icon('loader-circle', { cls: 'spin', size: 12 }), 'Шарит работает');
  const liveTag = h('span', { class: 'tag live hidden' }, h('span', { class: 'dot' }), 'Опубликован');
  const publishBtn = h('button', { class: 'btn primary', onclick: () => publishDialog() }, icon('globe'), h('span', { class: 'hide-m' }, 'Опубликовать'));
  const top = h(
    'header',
    { class: 'ws-top' },
    h('a', { class: 'brand', href: '/', title: 'Все проекты', onclick: (e) => (e.preventDefault(), navigate('/')) }, brandMark()),
    h('div', { class: 'title' }, h('span', { class: 'sep' }, '/'), titleInput, runTag, liveTag),
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'btn ghost icon only-narrow', title: 'Файлы', 'aria-label': 'Файлы', onclick: () => wsEl.classList.toggle('show-explorer') }, icon('folder-open')),
      h('button', { class: 'btn ghost hide-m', title: 'История версий', onclick: () => versionsDialog() }, icon('history'), 'История'),
      h('a', { class: 'btn ghost icon hide-m', title: 'Скачать ZIP', 'aria-label': 'Скачать ZIP', href: `/api/projects/${id}/export.zip` }, icon('download')),
      h('button', { class: 'btn ghost icon only-m', title: 'Ещё', 'aria-label': 'Ещё', onclick: () => moreDialog() }, icon('ellipsis-vertical')),
      publishBtn
    )
  );

  // дерево файлов
  const fileList = h('div', { class: 'files', role: 'tree' });
  const uploadInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif', multiple: true, class: 'sr-only' });
  const explorer = h('nav', { class: 'explorer', 'aria-label': 'Файлы проекта' }, h('div', { class: 'pane-head' }, h('span', { class: 'grow' }, 'Файлы'), h('button', { class: 'btn ghost sm icon', title: 'Загрузить картинки', 'aria-label': 'Загрузить картинки', onclick: () => uploadInput.click() }, icon('image-plus')), uploadInput), fileList);

  // центр: вкладки, превью, код, проблемы
  const tabsEl = h('div', { class: 'tabs', role: 'tablist' });
  const pageSelect = h('select', { 'aria-label': 'Страница' });
  const deviceSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Экран' });
  const frame = h('iframe', { title: 'Превью сайта', sandbox: 'allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals', referrerpolicy: 'no-referrer' });
  const stage = h('div', { class: 'stage desktop' }, frame);
  const stageEmpty = h('div', { class: 'stage-empty hidden' });
  const veil = h('div', { class: 'stage-veil hidden' }, icon('loader-circle', { cls: 'spin' }), h('span', {}, ''));
  const preview = h(
    'div',
    { class: 'preview' },
    h('div', { class: 'preview-bar' }, h('button', { class: 'btn ghost sm icon', title: 'Обновить', 'aria-label': 'Обновить превью', onclick: () => reloadPreview(true) }, icon('refresh-cw')), h('div', { class: 'address' }, icon('globe'), pageSelect), deviceSeg, h('button', { class: 'btn ghost sm icon', title: 'Открыть в новой вкладке', 'aria-label': 'Открыть в новой вкладке', onclick: () => window.open(`${S.project.previewUrl}${S.page === 'index.html' ? '' : S.page}`, '_blank', 'noopener') }, icon('external-link'))),
    h('div', { class: 'stage-wrap' }, stage, stageEmpty, veil)
  );
  const cmHolder = h('div', { class: 'cm-holder' });
  const codeStatus = h('div', { class: 'code-status' });
  const code = h('div', { class: 'code hidden' }, cmHolder, codeStatus);
  const assetView = h('div', { class: 'asset-view hidden' });
  const view = h('div', { class: 'view' }, preview, code, assetView);
  const problemsHead = h('div', { class: 'problems-head', role: 'button', tabindex: 0, 'aria-expanded': 'false' });
  const problemsList = h('div', { class: 'problems-list hidden' });
  const problems = h('section', { class: 'problems', 'aria-label': 'Проблемы' }, problemsHead, problemsList);
  const center = h('main', { class: 'center' }, tabsEl, view, problems);

  const mtabs = h('nav', { class: 'mtabs', 'aria-label': 'Разделы' });

  const ctx = {
    id,
    me: () => S.me,
    setMe: (me) => {
      S.me = me;
      agent.updateHint();
    },
    reloadMe: async () => {
      S.me = await get('/api/me');
      agent.updateHint();
    },
    hasSite,
    openFile: (p) => openTab(p),
    openProblems: () => {
      setProblemsOpen(true);
      if (matchMedia('(max-width: 900px)').matches) setMtab('site');
    },
    filesChanged: () => refreshFiles(),
    fileChanged: (p, kind) => onAgentFileChanged(p, kind),
    setQa: (qa) => {
      S.qa = qa;
      renderProblems();
    },
    streamStart,
    streamDelta,
    streamEnd,
    streamCancel,
    runStarted,
    runFinished,
    reloadProject,
    // Перед запуском агента сохраняем ручные правки, иначе сервер их не примет, пока агент работает.
    beforeRun: async () => {
      for (const p of [...S.dirty]) await save(p);
    },
  };
  const agent = createAgentPanel(ctx);

  const wsEl = h('div', { class: 'ws', 'data-mtab': 'agent' }, top, h('div', { class: 'ws-main' }, explorer, center, agent.el), mtabs);
  root.append(wsEl);

  const editor = createEditor(cmHolder, {
    onChange: (p, text) => {
      if (S.writing.has(p)) return;
      if (text !== S.saved.get(p)) S.dirty.add(p);
      else S.dirty.delete(p);
      renderTabs();
      renderFiles();
      renderCodeStatus();
      debounce(`save:${p}`, 1200, () => save(p));
    },
    onSave: (p) => save(p),
  });

  // ---------- название ----------
  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') titleInput.blur();
    if (e.key === 'Escape') {
      titleInput.value = S.project.title;
      titleInput.blur();
    }
  });
  titleInput.addEventListener('change', async () => {
    const t = titleInput.value.trim();
    if (!t || t === S.project.title) {
      titleInput.value = S.project.title;
      return;
    }
    try {
      const r = await patch(`/api/projects/${id}`, { title: t });
      S.project = r.project;
      document.title = `${S.project.title} — Шарит`;
    } catch (err) {
      toast(err.message, 'err');
      titleInput.value = S.project.title;
    }
  });

  function renderTop() {
    if (document.activeElement !== titleInput) titleInput.value = S.project.title;
    document.title = `${S.project.title} — Шарит`;
    runTag.classList.toggle('hidden', !agent.isRunning());
    liveTag.classList.toggle('hidden', !S.project.published);
  }

  // ---------- файлы ----------
  // Файлы проекта и те, что агент пишет прямо сейчас: новый файл виден в дереве с первой строки.
  function treeFiles() {
    const byPath = new Map(S.files.map((f) => [f.path, f]));
    let pending = false;
    for (const p of S.writing) {
      if (byPath.has(p)) continue;
      byPath.set(p, { path: p, size: 0, text: true, pending: true });
      pending = true;
    }
    return pending ? sortPaths([...byPath.keys()]).map((p) => byPath.get(p)) : S.files;
  }

  function renderFiles() {
    clear(fileList);
    const files = treeFiles();
    if (!files.length) {
      fileList.append(h('div', { class: 'explorer-empty' }, 'Файлов пока нет. Агент создаст их, когда ты опишешь сайт.'));
      return;
    }
    let assetsShown = false;
    for (const f of files) {
      if (f.path.startsWith('assets/') && !assetsShown) {
        fileList.append(h('div', { class: 'folder-label' }, 'assets'));
        assetsShown = true;
      }
      const name = f.path.startsWith('assets/') ? f.path.slice(7) : f.path;
      const row = h(
        'div',
        {
          class: `file${S.active === f.path ? ' active' : ''}${S.writing.has(f.path) ? ' writing' : ''}${S.dirty.has(f.path) ? ' dirty' : ''}`,
          role: 'treeitem',
          tabindex: 0,
          title: f.pending ? `${f.path} · агент пишет` : `${f.path} · ${fmtSize(f.size)}${f.meta?.width ? ` · ${f.meta.width}×${f.meta.height}` : ''}`,
          onclick: () => {
            openTab(f.path);
            wsEl.classList.remove('show-explorer');
          },
          onkeydown: (e) => {
            if (e.key === 'Enter') openTab(f.path);
          },
        },
        icon(fileIcon(f.path)),
        h('span', { class: 'name' }, name),
        f.pending
          ? null
          : h(
              'span',
              { class: 'tools' },
              h('button', { title: 'Переименовать', 'aria-label': `Переименовать ${f.path}`, onclick: (e) => (e.stopPropagation(), renameDialog(f.path)) }, icon('pencil')),
              f.path !== 'index.html' ? h('button', { title: 'Удалить', 'aria-label': `Удалить ${f.path}`, onclick: (e) => (e.stopPropagation(), removeFile(f.path)) }, icon('trash-2')) : null
            )
      );
      fileList.append(row);
    }
    // страницы в адресной строке превью
    const pages = S.files.filter((f) => f.path.endsWith('.html')).map((f) => f.path);
    clear(pageSelect);
    for (const p of pages.length ? pages : ['index.html']) pageSelect.append(h('option', { value: p, selected: p === S.page }, `/${p === 'index.html' ? '' : p}`));
  }

  async function refreshFiles() {
    try {
      const r = await get(`/api/projects/${id}`);
      S.files = r.files;
      S.versions = r.versions;
      S.project = r.project;
      renderFiles();
      renderTabs();
      renderStageState();
      renderTop();
    } catch {
      // попробуем в следующий раз
    }
  }

  async function reloadProject() {
    const r = await get(`/api/projects/${id}`);
    S.files = r.files;
    S.versions = r.versions;
    S.project = r.project;
    S.qa = r.qa;
    agent.renderHistory(r.messages);
    for (const p of [...S.tabs]) if (p !== 'site') await loadIntoEditor(p, true);
    renderAll();
    reloadPreview(true);
    if (r.run) agent.resume();
  }

  uploadInput.addEventListener('change', async () => {
    const list = [...uploadInput.files];
    uploadInput.value = '';
    for (const f of list) {
      try {
        const { file } = await uploadAsset(id, f);
        toast(`Загружено: ${file.path}`, 'ok');
      } catch (err) {
        toast(err.message, 'err');
      }
    }
    refreshFiles();
  });

  async function removeFile(p) {
    if (!(await confirmDialog({ title: 'Удалить файл?', text: `${p} пропадёт из проекта. Вернуть текстовый файл можно через историю версий.`, ok: 'Удалить', danger: true }))) return;
    try {
      const r = await del(`/api/projects/${id}/files/${p}`);
      S.files = r.files;
      if (r.versions) S.versions = r.versions;
      closeTab(p, true);
      editor.forget(p);
      S.saved.delete(p);
      renderAll();
      reloadPreview();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  function renameDialog(p) {
    const m = modal({ title: 'Переименовать файл' });
    const input = h('input', { class: 'input mono', value: p, spellcheck: false });
    const ok = h('button', { class: 'btn primary', type: 'submit' }, 'Сохранить');
    m.body.append(
      h(
        'form',
        { onsubmit: async (e) => {
          e.preventDefault();
          const to = input.value.trim();
          if (!to || to === p) return m.close();
          ok.disabled = true;
          try {
            const r = await post(`/api/projects/${id}/rename`, { from: p, to });
            S.files = r.files;
            const wasOpen = S.tabs.includes(p);
            closeTab(p, true);
            editor.forget(p);
            S.saved.delete(p);
            if (wasOpen) await openTab(to);
            renderAll();
            reloadPreview();
            m.close();
            toast('Не забудь поправить ссылки на файл в коде — или попроси агента', 'info', 4500);
          } catch (err) {
            toast(err.message, 'err');
            ok.disabled = false;
          }
        } },
        h('label', { class: 'field' }, h('span', {}, 'Новый путь'), input),
        h('div', { class: 'modal-actions' }, ok)
      )
    );
    setTimeout(() => input.setSelectionRange(p.lastIndexOf('/') + 1, p.lastIndexOf('.') > 0 ? p.lastIndexOf('.') : p.length), 0);
  }

  // ---------- вкладки ----------
  function renderTabs() {
    clear(tabsEl);
    for (const key of S.tabs) {
      const isSite = key === 'site';
      const tab = h(
        'div',
        {
          class: `tab${S.active === key ? ' active' : ''}${S.dirty.has(key) ? ' dirty' : ''}`,
          role: 'tab',
          tabindex: 0,
          'aria-selected': String(S.active === key),
          onclick: () => activate(key, { user: true }),
          onkeydown: (e) => {
            if (e.key === 'Enter') activate(key, { user: true });
          },
        },
        icon(isSite ? 'monitor' : fileIcon(key)),
        isSite ? 'Сайт' : key.split('/').pop(),
        isSite ? null : h('span', { class: 'close', role: 'button', 'aria-label': `Закрыть ${key}`, onclick: (e) => (e.stopPropagation(), closeTab(key)) }, icon('x'))
      );
      tabsEl.append(tab);
    }
    tabsEl.append(h('div', { class: 'tab spacer', role: 'presentation' }));
  }

  async function openTab(p, { follow = false } = {}) {
    if (!S.tabs.includes(p)) S.tabs.push(p);
    await activate(p, { follow });
    if (matchMedia('(max-width: 900px)').matches && !follow) setMtab('code');
  }

  function closeTab(key, silent = false) {
    if (key === 'site') return;
    if (!silent && S.dirty.has(key)) save(key);
    S.tabs = S.tabs.filter((k) => k !== key);
    if (S.active === key) activate(S.tabs[S.tabs.length - 1] || 'site');
    else renderTabs();
  }

  async function activate(key, { user = false } = {}) {
    // Пока агент пишет, редактор «следует» за ним. Стоит открыть что-то другое — перестаём.
    if (user && agent.isRunning()) S.follow = S.writing.has(key);
    S.active = key;
    renderTabs();
    renderFiles();
    const file = S.files.find((f) => f.path === key);
    preview.classList.toggle('hidden', key !== 'site');
    code.classList.toggle('hidden', key === 'site' || (file && !isText(file)) || (!file && !S.writing.has(key)));
    assetView.classList.toggle('hidden', !(file && !isText(file)));
    if (key === 'site') return;
    if (file && !isText(file)) {
      clear(assetView).append(h('figure', {}, h('img', { src: `/api/projects/${id}/files/${key}?v=${file.updated_at}`, alt: key }), h('figcaption', {}, `${key} · ${file.meta?.width ? `${file.meta.width}×${file.meta.height} · ` : ''}${fmtSize(file.size)}`)));
      return;
    }
    if (S.writing.has(key)) {
      editor.open(key, S.streamBuf.get(key) ?? '', { ro: true });
    } else {
      await loadIntoEditor(key);
    }
    renderCodeStatus();
  }

  async function loadIntoEditor(p, force = false) {
    const known = S.files.find((f) => f.path === p);
    if (known && !known.text) return;
    if (force || !S.saved.has(p)) {
      let r;
      try {
        r = await get(`/api/projects/${id}/files/${p}`);
      } catch (err) {
        if (err.status !== 404) toast(err.message, 'err');
        return;
      }
      if (S.writing.has(p)) return; // агент уже переписывает файл заново
      S.saved.set(p, r.content);
      S.dirty.delete(p);
      editor.replace(p, r.content);
    }
    if (S.active === p && !S.writing.has(p)) editor.open(p, S.dirty.has(p) ? null : S.saved.get(p), { ro: agent.isRunning() });
  }

  async function save(p) {
    clearTimeout(timers[`save:${p}`]);
    if (!S.dirty.has(p)) return;
    const text = editor.text(p);
    if (text == null) return;
    try {
      const r = await put(`/api/projects/${id}/files/${p}`, { content: text });
      S.saved.set(p, text);
      if (editor.text(p) === text) S.dirty.delete(p);
      S.versions = r.versions || S.versions;
      const i = S.files.findIndex((f) => f.path === p);
      if (i >= 0 && r.file) S.files[i] = r.file;
      renderTabs();
      renderFiles();
      renderCodeStatus('Сохранено');
      reloadPreview();
    } catch (err) {
      toast(err.message, 'err');
      renderCodeStatus('Не сохранено');
    }
  }

  function renderCodeStatus(note) {
    clear(codeStatus);
    const p = S.active;
    if (p === 'site') return;
    const f = S.files.find((x) => x.path === p);
    const state = S.writing.has(p) ? 'Агент пишет…' : note || (S.dirty.has(p) ? 'Изменено' : 'Сохранено');
    const parts = [h('span', { class: 'mono' }, p), h('span', { class: 'grow' }), f ? h('span', {}, fmtSize(f.size)) : null, h('span', {}, state), agent.isRunning() ? h('span', {}, 'Только чтение, пока работает агент') : h('span', { class: 'keys' }, h('span', { class: 'kbd' }, `${MOD_KEY}S`), ' сохранить')];
    codeStatus.append(...parts.filter(Boolean));
  }

  // ---------- превью ----------
  function renderDevice() {
    clear(deviceSeg);
    for (const [key, ic, label] of [
      ['desktop', 'monitor', 'Компьютер'],
      ['mobile', 'smartphone', 'Телефон'],
    ]) {
      deviceSeg.append(h('button', { class: S.device === key ? 'on' : '', title: label, 'aria-label': label, 'aria-pressed': String(S.device === key), onclick: () => setDevice(key) }, icon(ic)));
    }
    stage.className = `stage ${S.device}`;
  }

  function setDevice(d) {
    if (S.device === d) return;
    S.device = d;
    renderDevice();
  }

  function frameUrl() {
    return `${S.project.previewUrl}${S.page === 'index.html' ? '' : S.page}?_r=${Date.now().toString(36)}`;
  }

  function reloadPreview(now = false) {
    const go = () => {
      renderStageState();
      if (!hasSite()) return;
      // Ошибки из консоли собираем заново при каждой перезагрузке: если они ещё есть, превью пришлёт их снова.
      if (S.consoleIssues.length) {
        S.consoleIssues = [];
        renderProblems();
      }
      frame.src = frameUrl();
    };
    if (now) go();
    else debounce('preview', 450, go);
  }

  pageSelect.addEventListener('change', () => {
    S.page = pageSelect.value;
    S.scrollY = 0;
    reloadPreview(true);
  });

  function renderStageState() {
    const empty = !hasSite();
    stageEmpty.classList.toggle('hidden', !empty);
    if (empty) {
      clear(stageEmpty).append(
        h(
          'div',
          { class: 'box' },
          icon(agent.isRunning() ? 'loader-circle' : 'monitor', { cls: agent.isRunning() ? 'spin' : '' }),
          h('b', {}, agent.isRunning() ? 'Сайт в работе' : 'Здесь появится сайт'),
          agent.isRunning() ? 'Шарит продумывает дизайн и пишет файлы. Можно смотреть, как появляется код, — открой файл слева.' : 'Опиши его в панели агента: кто вы, что предлагаете и как с вами связаться.'
        )
      );
    }
  }

  window.addEventListener('message', onFrameMessage);
  function onFrameMessage(e) {
    if (e.source !== frame.contentWindow || !e.data || e.data.sharit !== 1) return;
    const d = e.data;
    if (d.type === 'page') {
      const path = d.path || 'index.html';
      if (path !== S.page) {
        S.page = path;
        S.scrollY = 0;
        renderFiles();
      } else if (S.scrollY) {
        frame.contentWindow.postMessage({ sharit: 1, type: 'scroll', y: S.scrollY }, '*');
      }
      if (S.pendingHighlight && (S.pendingHighlight.page || 'index.html') === path) {
        const loc = S.pendingHighlight.locator;
        S.pendingHighlight = null;
        setTimeout(() => frame.contentWindow?.postMessage({ sharit: 1, type: 'highlight', locator: loc }, '*'), 150);
      }
    } else if (d.type === 'scroll') {
      S.scrollY = d.y || 0;
    } else if (d.type === 'error' || d.type === 'resource') {
      const message = d.type === 'error' ? `Ошибка в скрипте: ${d.message}` : `Не загрузилось: ${String(d.src || '').split('/').slice(5).join('/') || d.src}`;
      const selector = d.type === 'error' && d.source ? `${d.source}${d.line ? `:${d.line}` : ''}` : null;
      const page = d.page || S.page;
      if (!S.consoleIssues.some((i) => i.message === message && i.page === page)) {
        S.consoleIssues.push({ severity: 'error', code: 'console', page, message, selector, live: true });
        renderProblems();
      }
    } else if (d.type === 'external' && /^https?:\/\//.test(d.href)) {
      window.open(d.href, '_blank', 'noopener,noreferrer');
    }
  }

  // ---------- агент пишет файл вживую ----------
  function streamStart(toolId, p) {
    S.streams.set(toolId, p);
    S.writing.add(p);
    S.streamBuf.set(p, '');
    veil.classList.remove('hidden');
    veil.querySelector('span').textContent = `Пишу ${p}`;
    const followNow = S.follow && !matchMedia('(max-width: 900px)').matches;
    if (followNow || S.active === p) {
      if (!S.tabs.includes(p)) S.tabs.push(p);
      S.active = p;
      editor.open(p, '', { ro: true });
      preview.classList.add('hidden');
      assetView.classList.add('hidden');
      code.classList.remove('hidden');
    } else {
      editor.forget(p);
    }
    renderTabs();
    renderFiles();
    renderCodeStatus();
  }

  function streamDelta(toolId, text) {
    const p = S.streams.get(toolId);
    if (!p) return;
    S.streamBuf.set(p, (S.streamBuf.get(p) || '') + text);
    if (editor.path === p) editor.append(p, text);
  }

  function streamEnd(toolId) {
    const p = S.streams.get(toolId);
    S.streams.delete(toolId);
    if (p) {
      S.writing.delete(p);
      S.streamBuf.delete(p);
    }
    if (![...S.streams.values()].length) veil.classList.add('hidden');
    renderFiles();
    renderCodeStatus();
  }

  function streamCancel(toolId) {
    const p = S.streams.get(toolId);
    streamEnd(toolId);
    if (p) loadIntoEditor(p, true);
  }

  function onAgentFileChanged(p, kind) {
    S.saved.delete(p);
    if (kind === 'delete_file') {
      closeTab(p, true);
      editor.forget(p);
    } else if (p && (S.tabs.includes(p) || editor.path === p)) loadIntoEditor(p, true);
    debounce('files', 300, refreshFiles);
    reloadPreview();
  }

  function runStarted() {
    S.follow = true;
    editor.setReadOnly(true);
    renderTop();
    renderStageState();
    renderCodeStatus();
    renderMtabs();
  }

  async function runFinished(e) {
    S.streams.clear();
    S.writing.clear();
    S.streamBuf.clear();
    veil.classList.add('hidden');
    if (e.files) S.files = e.files;
    if (e.versions) S.versions = e.versions;
    if (e.qa) S.qa = e.qa;
    if (e.project) S.project = e.project;
    if (e.me) S.me = e.me;
    for (const p of S.tabs) if (p !== 'site') S.saved.delete(p);
    if (S.active !== 'site') await loadIntoEditor(S.active, true);
    editor.setReadOnly(false);
    if (S.follow && hasSite()) activate('site');
    renderAll();
    reloadPreview(true);
    agent.updateHint();
    if (matchMedia('(max-width: 900px)').matches && e.ok && hasSite()) mtabs.querySelector('[data-k="site"] .badge')?.classList.remove('hidden');
  }

  // ---------- проблемы ----------
  // Проблемы из последней проверки плюс ошибки, которые превью прислало прямо сейчас (без повторов).
  function allIssues() {
    const qa = S.qa?.issues || [];
    const seen = new Set(qa.map((i) => i.message));
    return [...qa, ...S.consoleIssues.filter((i) => !seen.has(i.message))];
  }

  function setProblemsOpen(open) {
    S.problemsOpen = open;
    renderProblems();
  }

  problemsHead.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    setProblemsOpen(!S.problemsOpen);
  });
  problemsHead.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setProblemsOpen(!S.problemsOpen);
    }
  });

  async function runCheck(btn) {
    if (!hasSite()) return toast('Сначала нужен сайт', 'info');
    btn.disabled = true;
    clear(btn).append(icon('loader-circle', { cls: 'spin' }), 'Проверяю…');
    try {
      const r = await post(`/api/projects/${id}/check`);
      S.qa = r.qa;
      setProblemsOpen(true);
    } catch (err) {
      toast(err.message, 'err');
    }
    renderProblems();
  }

  function renderProblems() {
    const issues = allIssues();
    const errors = issues.filter((i) => i.severity === 'error').length;
    const warnings = issues.filter((i) => i.severity === 'warning').length;
    problems.classList.toggle('open', S.problemsOpen);
    problemsHead.setAttribute('aria-expanded', String(S.problemsOpen));
    problemsList.classList.toggle('hidden', !S.problemsOpen);
    const checkBtn = h('button', { class: 'btn ghost sm', onclick: (e) => runCheck(e.currentTarget) }, icon('scan-eye'), 'Проверить');
    clear(problemsHead).append(
      h('span', { class: 'label' }, 'Проблемы'),
      h('span', { class: 'count sev-error' }, icon('circle-alert'), String(errors)),
      h('span', { class: 'count sev-warning' }, icon('triangle-alert'), String(warnings)),
      h('span', { class: 'grow note' }, S.qa?.at ? `проверено ${timeAgo(S.qa.at)}${S.qa.browser === false ? ' · без браузера' : ''}` : ''),
      checkBtn,
      icon(S.problemsOpen ? 'chevron-down' : 'chevron-up')
    );
    clear(problemsList);
    if (!S.problemsOpen) return;
    if (!S.qa && !issues.length) {
      problemsList.append(h('div', { class: 'problems-empty' }, 'Проверки ещё не было. Агент проверяет сайт сам после правок, а здесь можно запустить проверку вручную.'));
      return;
    }
    if (!issues.length) {
      problemsList.append(h('div', { class: 'problems-empty' }, 'Проблем не найдено: вёрстка, контраст, шрифты, ссылки и скрипты в порядке на компьютере и телефоне.'));
      return;
    }
    for (const it of issues) {
      const where = [it.page, (it.viewports || []).length === 1 ? VP_LABEL[it.viewports[0]] : null, it.live ? 'консоль' : null].filter(Boolean).join(' · ');
      problemsList.append(
        h(
          'div',
          { class: 'problem', role: 'button', tabindex: 0, title: it.locator ? 'Показать на сайте' : '', onclick: () => showIssue(it), onkeydown: (e) => e.key === 'Enter' && showIssue(it) },
          icon(SEV_ICON[it.severity] || 'info', { cls: `sev-${it.severity}` }),
          h('div', {}, it.message, it.selector ? h('span', { class: 'sel' }, it.selector) : null),
          h('span', { class: 'where' }, where)
        )
      );
    }
    if (errors + warnings > 0 && !agent.isRunning()) {
      problemsList.append(
        h('div', { class: 'problems-ask' }, h('button', { class: 'btn sm', onclick: () => {
          if (matchMedia('(max-width: 900px)').matches) setMtab('agent');
          agent.send('Исправь проблемы, которые нашла проверка сайта.');
        } }, icon('wrench'), 'Попросить агента исправить'))
      );
    }
  }

  function showIssue(it) {
    if (matchMedia('(max-width: 900px)').matches) setMtab('site');
    activate('site', { user: true });
    if (it.viewports?.length === 1) setDevice(it.viewports[0]);
    if (!it.locator) {
      if (it.page && it.page !== S.page && S.files.some((f) => f.path === it.page)) {
        S.page = it.page;
        reloadPreview(true);
      }
      return;
    }
    const page = it.page || 'index.html';
    if (page !== S.page) {
      S.page = page;
      S.pendingHighlight = it;
      reloadPreview(true);
    } else frame.contentWindow?.postMessage({ sharit: 1, type: 'highlight', locator: it.locator }, '*');
  }

  // ---------- версии ----------
  function versionsDialog() {
    const m = modal({ title: 'История версий', wide: true });
    const kindIcon = { agent: 'zap', manual: 'pencil', restore: 'rotate-ccw', publish: 'globe' };
    const list = h('div', { class: 'versions' });
    if (!S.versions.length) list.append(h('p', {}, 'Версий пока нет — они появятся после первой работы агента.'));
    S.versions.forEach((v, i) => {
      const isPub = S.project.publishedVersion === v.id && S.project.published;
      list.append(
        h(
          'div',
          { class: 'version' },
          icon(kindIcon[v.kind] || 'history'),
          h('div', { style: { minWidth: 0 } }, h('div', { class: 'label' }, v.label), h('small', {}, `${timeAgo(v.created_at)}${i === 0 ? ' · текущая' : ''}${isPub ? ' · опубликована' : ''}`)),
          i === 0
            ? null
            : h('button', { class: 'btn sm', onclick: async () => {
                if (!(await confirmDialog({ title: 'Вернуть эту версию?', text: 'Текстовые файлы станут такими, как в этой версии. Текущее состояние тоже останется в истории — к нему можно вернуться.', ok: 'Вернуть' }))) return;
                try {
                  const r = await post(`/api/projects/${id}/versions/${v.id}/restore`);
                  S.files = r.files;
                  S.versions = r.versions;
                  S.saved.clear();
                  S.dirty.clear();
                  for (const p of S.tabs) if (p !== 'site') await loadIntoEditor(p, true);
                  renderAll();
                  reloadPreview(true);
                  m.close();
                  toast('Версия возвращена', 'ok');
                } catch (err) {
                  toast(err.message, 'err');
                }
              } }, icon('rotate-ccw'), 'Вернуть')
        )
      );
    });
    m.body.append(list);
  }

  // На телефоне в шапке мало места: история и архив живут в этом меню.
  function moreDialog() {
    const m = modal({ title: S.project.title });
    m.body.append(
      h(
        'div',
        { class: 'menu-list' },
        h('button', { class: 'btn', onclick: () => (m.close(), versionsDialog()) }, icon('history'), 'История версий'),
        h('a', { class: 'btn', href: `/api/projects/${id}/export.zip`, onclick: () => m.close() }, icon('download'), 'Скачать ZIP'),
        h('button', { class: 'btn', onclick: () => (m.close(), navigate('/')) }, icon('house'), 'Все проекты')
      )
    );
  }

  // ---------- публикация ----------
  function publishDialog() {
    if (!hasSite()) return toast('Сначала сделай сайт — публиковать пока нечего', 'info');
    const m = modal({ title: S.project.published ? 'Сайт опубликован' : 'Опубликовать сайт' });
    const origin = S.project.siteUrl ? S.project.siteUrl.replace(/\/s\/[^/]+\/$/, '') : location.origin;
    const slugInput = h('input', { value: S.project.slug || slugify(S.project.title) || '', spellcheck: false, autocomplete: 'off', 'aria-label': 'Адрес сайта' });
    const go = h('button', { class: 'btn primary', type: 'submit' }, icon('globe'), S.project.published ? 'Обновить сайт' : 'Опубликовать');
    const body = [];
    if (S.project.published) {
      body.push(
        h('div', { class: 'live-url' }, icon('globe'), h('a', { href: S.project.siteUrl, target: '_blank', rel: 'noopener' }, S.project.siteUrl), h('button', { class: 'btn ghost sm icon', type: 'button', title: 'Скопировать', 'aria-label': 'Скопировать адрес', onclick: () => copyText(S.project.siteUrl) }, icon('copy'))),
        h('p', {}, 'На сайте сейчас версия на момент публикации. Изменения после неё увидят только после «Обновить сайт».')
      );
    } else {
      body.push(h('p', {}, 'Сайт получит свой адрес — им можно делиться в соцсетях и мессенджерах. Опубликованная версия не меняется, пока ты не обновишь её.'));
    }
    body.push(h('label', { class: 'field' }, h('span', {}, 'Адрес'), h('div', { class: 'url-row' }, h('span', { class: 'prefix' }, `${origin.replace(/^https?:\/\//, '')}/s/`), slugInput)));
    if (!S.me.demo && S.me.plan !== 'pro') body.push(h('p', { class: 'note' }, 'На бесплатном тарифе внизу сайта небольшая плашка «Сделано в Шарит». Убрать её можно с кодом тарифа Про.'));
    if (S.me.plan === 'pro') {
      const cb = h('input', { type: 'checkbox', checked: S.project.hideBadge });
      cb.addEventListener('change', async () => {
        try {
          const r = await patch(`/api/projects/${id}`, { hideBadge: cb.checked });
          S.project = r.project;
        } catch (err) {
          toast(err.message, 'err');
          cb.checked = !cb.checked;
        }
      });
      body.push(h('label', { class: 'field', style: { display: 'flex', gap: '8px', alignItems: 'center' } }, cb, h('span', { style: { margin: 0 } }, 'Скрыть плашку «Сделано в Шарит»')));
    }
    body.push(h('p', { class: 'note' }, 'Свой домен: скачай ZIP и загрузи файлы на любой хостинг — например, перетащи папку на Netlify Drop.'));
    const actions = h('div', { class: 'modal-actions' });
    if (S.project.published) {
      actions.append(
        h('button', { class: 'btn danger', type: 'button', onclick: async () => {
          try {
            const r = await post(`/api/projects/${id}/unpublish`);
            S.project = r.project;
            renderTop();
            m.close();
            toast('Сайт снят с публикации', 'ok');
          } catch (err) {
            toast(err.message, 'err');
          }
        } }, 'Снять с публикации')
      );
    }
    actions.append(go);
    m.body.append(
      h(
        'form',
        { onsubmit: async (e) => {
          e.preventDefault();
          go.disabled = true;
          try {
            const r = await post(`/api/projects/${id}/publish`, { slug: slugInput.value.trim().toLowerCase() });
            S.project = r.project;
            S.versions = r.versions;
            renderTop();
            m.close();
            publishedDialog();
          } catch (err) {
            toast(err.message, 'err');
            go.disabled = false;
          }
        } },
        body,
        actions
      )
    );
  }

  function publishedDialog() {
    const m = modal({ title: 'Готово, сайт в интернете' });
    m.body.append(
      h('div', { class: 'live-url' }, icon('globe'), h('a', { href: S.project.siteUrl, target: '_blank', rel: 'noopener' }, S.project.siteUrl), h('button', { class: 'btn ghost sm icon', title: 'Скопировать', 'aria-label': 'Скопировать адрес', onclick: () => copyText(S.project.siteUrl) }, icon('copy'))),
      h('p', {}, 'Отправь ссылку клиенту или поставь в профиль. Когда поменяешь что-то в редакторе, нажми «Опубликовать» ещё раз, чтобы обновить сайт.'),
      h('div', { class: 'modal-actions' }, h('a', { class: 'btn primary', href: S.project.siteUrl, target: '_blank', rel: 'noopener' }, icon('external-link'), 'Открыть сайт'))
    );
  }

  // ---------- мобильные вкладки ----------
  function setMtab(k) {
    S.mtab = k;
    wsEl.dataset.mtab = k;
    if (k === 'site' && S.active !== 'site') activate('site');
    if (k === 'code' && S.active === 'site') {
      const first = S.tabs.find((t) => t !== 'site') || S.files.find((f) => f.text)?.path;
      if (first) openTab(first, { follow: true });
    }
    renderMtabs();
  }

  function renderMtabs() {
    clear(mtabs);
    for (const [k, ic, label] of [
      ['agent', 'message-square', 'Агент'],
      ['site', 'monitor', 'Сайт'],
      ['code', 'code', 'Код'],
    ]) {
      mtabs.append(h('button', { class: S.mtab === k ? 'on' : '', 'data-k': k, onclick: () => setMtab(k) }, icon(ic), label, k === 'site' ? h('span', { class: 'badge hidden' }) : null));
    }
  }

  // ---------- перетаскивание картинок ----------
  let dragDepth = 0;
  const dropHint = h('div', { class: 'drop-hint hidden' }, 'Отпусти — загружу картинки в проект');
  wsEl.append(dropHint);
  const onDragEnter = (e) => {
    if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
    dragDepth++;
    dropHint.classList.remove('hidden');
  };
  const onDragLeave = () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) dropHint.classList.add('hidden');
  };
  const onDrop = (e) => {
    e.preventDefault();
    dragDepth = 0;
    dropHint.classList.add('hidden');
    const imgs = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
    if (imgs.length) agent.addFiles(imgs);
  };
  const onDragOver = (e) => e.preventDefault();
  wsEl.addEventListener('dragenter', onDragEnter);
  wsEl.addEventListener('dragleave', onDragLeave);
  wsEl.addEventListener('dragover', onDragOver);
  wsEl.addEventListener('drop', onDrop);

  const onBeforeUnload = (e) => {
    if (S.dirty.size) {
      for (const p of S.dirty) save(p);
      e.preventDefault();
    }
  };
  window.addEventListener('beforeunload', onBeforeUnload);

  // ---------- первая отрисовка ----------
  function renderAll() {
    renderTop();
    renderFiles();
    renderTabs();
    renderDevice();
    renderProblems();
    renderStageState();
    renderMtabs();
    renderCodeStatus();
  }

  renderAll();
  agent.renderHistory(data.messages);
  if (hasSite()) reloadPreview(true);
  if (hasSite()) setMtab(matchMedia('(max-width: 900px)').matches ? 'site' : 'agent');

  const startKey = `sharit:start:${id}`;
  const start = sessionStorage.getItem(startKey);
  if (data.run) {
    agent.resume();
    runStarted();
  } else if (start) {
    sessionStorage.removeItem(startKey);
    try {
      const { text, attachments } = JSON.parse(start);
      agent.send(text, attachments);
    } catch {
      // пусто
    }
  } else if (!hasSite()) agent.focus();

  return () => {
    window.removeEventListener('message', onFrameMessage);
    window.removeEventListener('beforeunload', onBeforeUnload);
    for (const t of Object.values(timers)) clearTimeout(t);
    for (const p of S.dirty) save(p);
    agent.destroy();
  };
}
