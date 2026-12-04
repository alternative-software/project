// Главная: поле «опиши сайт», примеры и мои проекты.
import { h, icon, brandMark, clear, toast, autosize, timeAgo, modal, plural } from './ui.js';
import { get, post, uploadAsset } from './api.js';

const EXAMPLES = [
  ['Пекарня', 'Сайт пекарни «Опара» на Петроградской: хлеб на закваске, круассаны, завтраки с 8 утра, предзаказ к выходным через Telegram'],
  ['Сервер Minecraft', 'Лендинг для сервера Minecraft «Глина»: выживание с экономикой, IP для подключения с кнопкой копирования, правила, донат-привилегии, Discord'],
  ['Маникюр на дому', 'Мастер маникюра Алина, Екатеринбург, принимаю дома на Уралмаше: прайс, примеры работ, запись в WhatsApp'],
  ['Портфолио фотографа', 'Портфолио свадебного фотографа: серии снимков, как проходит съёмка, пакеты и цены, ответы на частые вопросы'],
];

export async function renderHome(root, { navigate, me }) {
  clear(root);
  const textarea = h('textarea', { placeholder: 'Например: сайт для кофейни «Зерно» в Казани — меню и цены, как добраться, запись на дегустацию', rows: 3, 'aria-label': 'Опиши сайт' });
  const files = [];
  const chips = h('div', { class: 'chips hidden' });
  const fileInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/avif', multiple: true, class: 'sr-only' });
  const go = h('button', { class: 'btn primary', type: 'submit' }, 'Сделать сайт', icon('arrow-right'));
  const free = me.freePaused ? 'Бесплатные запуски на сегодня разобрали' : `Сегодня ${me.freeLeft} из ${me.freeDaily} бесплатных запусков`;
  const hint = h('span', { class: 'grow' }, me.demo ? 'Демо-режим: покажу, как работаю, на готовом примере' : `${free}${me.credits ? ` · купленных: ${me.credits}` : ''}`);

  function renderChips() {
    clear(chips);
    chips.classList.toggle('hidden', !files.length);
    files.forEach((f, i) =>
      chips.append(
        h('div', { class: 'chip' }, h('img', { src: URL.createObjectURL(f), alt: f.name }), h('button', { type: 'button', 'aria-label': 'Убрать', onclick: () => {
          files.splice(i, 1);
          renderChips();
        } }, icon('x')))
      )
    );
  }

  fileInput.addEventListener('change', () => {
    for (const f of fileInput.files) if (files.length < 8) files.push(f);
    fileInput.value = '';
    renderChips();
  });

  async function start(e) {
    e?.preventDefault();
    const text = textarea.value.trim();
    if (!text) {
      textarea.focus();
      return;
    }
    go.disabled = true;
    try {
      const { project } = await post('/api/projects', {});
      const attachments = [];
      for (const f of files) {
        const { file } = await uploadAsset(project.id, f);
        attachments.push(file.path);
      }
      sessionStorage.setItem(`sharit:start:${project.id}`, JSON.stringify({ text, attachments }));
      navigate(`/project/${project.id}`);
    } catch (err) {
      toast(err.message, 'err');
      go.disabled = false;
    }
  }

  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) start(e);
  });

  const form = h(
    'form',
    { class: 'prompt', onsubmit: start },
    textarea,
    chips,
    h('div', { class: 'prompt-bar' }, h('button', { type: 'button', class: 'btn ghost icon', title: 'Приложить фото или скриншот', 'aria-label': 'Приложить картинки', onclick: () => fileInput.click() }, icon('paperclip')), fileInput, hint, go)
  );
  autosize(textarea, 320);

  const projectsBox = h('div', {}, h('div', { class: 'empty-note' }, 'Загружаю проекты…'));
  const credits = h('span', { class: 'tag' }, me.demo ? 'Демо-режим' : `${me.freeLeft + me.credits} ${plural(me.freeLeft + me.credits, ['запуск', 'запуска', 'запусков'])}`);

  root.append(
    h(
      'div',
      { class: 'home' },
      h('header', { class: 'home-top' }, h('a', { class: 'brand', href: '/', onclick: (e) => (e.preventDefault(), navigate('/')) }, brandMark(), 'Шарит'), h('div', { class: 'right' }, credits, h('button', { class: 'btn ghost', onclick: () => redeemDialog(navigate, { buyUrl: me.buyUrl }) }, icon('ticket'), h('span', { class: 'hide-m' }, 'Ввести код')))),
      h(
        'main',
        { class: 'home-main' },
        h(
          'section',
          { class: 'hero' },
          h('h1', {}, 'Сайты, которые не нужно переделывать'),
          h('p', { class: 'lead' }, 'Опиши, что нужно. Шарит придумает дизайн, напишет код, сам откроет сайт на компьютере и телефоне, найдёт ошибки и исправит их. Готовый сайт публикуется в один клик или скачивается архивом.'),
          form,
          h('div', { class: 'examples' }, EXAMPLES.map(([label, text]) => h('button', { class: 'example', type: 'button', onclick: () => {
            textarea.value = text;
            textarea.dispatchEvent(new Event('input'));
            textarea.focus();
          } }, label))),
          h(
            'div',
            { class: 'how' },
            h('span', {}, icon('pencil'), 'Дизайн-решения в DESIGN.md'),
            h('span', {}, icon('code'), 'Чистый HTML и CSS без шаблонов'),
            h('span', {}, icon('scan-eye'), 'Проверка в браузере на 1440 и 390 px'),
            h('span', {}, icon('globe'), 'Публикация и ZIP')
          )
        ),
        h('section', {}, h('div', { class: 'section-head' }, h('h2', {}, 'Мои сайты'), h('span', {}, 'Хранятся в этом браузере')), projectsBox)
      ),
      h('footer', { class: 'home-foot' }, h('span', {}, 'Шарит — редактор сайтов с нейросетью, которая сама проверяет свою работу'), h('span', {}, 'Иконки на сайтах — Lucide (ISC)'))
    )
  );
  textarea.focus();

  try {
    const { projects } = await get('/api/projects');
    clear(projectsBox);
    if (!projects.length) {
      projectsBox.append(h('div', { class: 'empty-note' }, 'Здесь появятся твои сайты. Начни с описания выше.'));
      return;
    }
    projectsBox.append(
      h(
        'div',
        { class: 'grid' },
        projects.map((p) =>
          h(
            'a',
            { class: 'card', href: `/project/${p.id}`, onclick: (e) => {
              if (e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              navigate(`/project/${p.id}`);
            } },
            h('div', { class: 'shot' }, p.thumb ? h('img', { src: p.thumb, alt: '', loading: 'lazy' }) : icon('file-code', { size: 22 })),
            h('div', { class: 'meta' }, h('div', { class: 't' }, h('b', {}, p.title), h('small', {}, `${timeAgo(p.updatedAt)}${p.pages > 1 ? ` · ${p.pages} ${plural(p.pages, ['страница', 'страницы', 'страниц'])}` : ''}`)), p.published ? h('span', { class: 'tag live' }, h('span', { class: 'dot' }), 'На сайте') : null)
          )
        )
      )
    );
  } catch (err) {
    clear(projectsBox).append(h('div', { class: 'empty-note' }, err.message));
  }
}

// Ввод промокода. reason — почему открыли (например, кончились бесплатные запуски), buyUrl — где купить код.
export function redeemDialog(onDone, { buyUrl = '', reason = '' } = {}) {
  const m = modal({ title: reason ? 'Запуски закончились' : 'Активировать код' });
  const input = h('input', { class: 'input mono', placeholder: 'SHARIT-XXXX-XXXX', autocomplete: 'off', spellcheck: false });
  const ok = h('button', { class: 'btn primary', type: 'submit' }, 'Активировать');
  const form = h(
    'form',
    { onsubmit: async (e) => {
      e.preventDefault();
      ok.disabled = true;
      try {
        const r = await post('/api/redeem', { code: input.value });
        toast(`Добавлено запусков: ${r.credits}`, 'ok');
        m.close();
        if (typeof onDone === 'function') onDone(location.pathname);
      } catch (err) {
        toast(err.message, 'err');
        ok.disabled = false;
      }
    } },
    reason ? h('p', {}, reason) : null,
    h('p', {}, 'Код даёт дополнительные запуски агента и тариф Про: без плашки «Сделано в Шарит» на опубликованных сайтах.'),
    h('label', { class: 'field' }, h('span', {}, 'Код'), input),
    h(
      'div',
      { class: 'modal-actions' },
      buyUrl ? h('a', { class: 'btn', href: buyUrl, target: '_blank', rel: 'noopener' }, icon('external-link'), 'Купить запуски') : null,
      ok
    )
  );
  m.body.append(form);
}
