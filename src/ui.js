// Мелкие помощники интерфейса: создание элементов, иконки, уведомления, модальные окна, форматирование.
import ICONS from './generated/icons.js';

export function h(tag, props = {}, ...children) {
  const el = tag === 'svg' ? document.createElementNS('http://www.w3.org/2000/svg', 'svg') : document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k in el && typeof v !== 'string' && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function icon(name, { size, cls = '' } = {}) {
  const wrap = document.createElement('span');
  wrap.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-${name} ${cls}" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  const svg = wrap.firstChild;
  if (size) {
    svg.style.width = `${size}px`;
    svg.style.height = `${size}px`;
  }
  return svg;
}

export function brandMark() {
  const wrap = document.createElement('span');
  wrap.className = 'brand-mark';
  wrap.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3.2v9.6h10V3.2M8 3.2v9.6" fill="none" stroke="#0a0a0b" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  return wrap;
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

export function toast(message, kind = 'info', ms = 3200) {
  const box = document.getElementById('toasts');
  const name = kind === 'err' ? 'circle-alert' : kind === 'ok' ? 'circle-check' : 'info';
  const el = h('div', { class: `toast ${kind}`, role: kind === 'err' ? 'alert' : 'status' }, icon(name), h('span', {}, message));
  box.append(el);
  setTimeout(() => el.remove(), ms);
}

// Модальное окно: возвращает { el, body, close }. Закрывается по Esc и клику мимо.
export function modal({ title, wide = false, onClose } = {}) {
  const body = h('div', { class: 'modal-body' });
  const closeBtn = h('button', { class: 'btn ghost icon', 'aria-label': 'Закрыть' }, icon('x'));
  const box = h('div', { class: `modal${wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('div', { class: 'modal-head' }, h('h3', {}, title), closeBtn), body);
  const overlay = h('div', { class: 'overlay' }, box);
  const prevFocus = document.activeElement;
  function close() {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
    prevFocus?.focus?.();
  }
  function onKey(e) {
    if (e.key === 'Escape') close();
  }
  closeBtn.addEventListener('click', close);
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener('keydown', onKey);
  document.body.append(overlay);
  setTimeout(() => (box.querySelector('input,textarea,button.primary') || closeBtn).focus(), 0);
  return { el: box, body, close };
}

export function confirmDialog({ title, text, ok = 'Да', danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    const m = modal({
      title,
      onClose: () => {
        if (!answered) resolve(false);
      },
    });
    const yes = h('button', { class: `btn ${danger ? 'danger' : 'primary'}` }, ok);
    const no = h('button', { class: 'btn' }, 'Отмена');
    yes.addEventListener('click', () => {
      answered = true;
      m.close();
      resolve(true);
    });
    no.addEventListener('click', () => m.close());
    m.body.append(h('p', {}, text), h('div', { class: 'modal-actions' }, no, yes));
  });
}

export function plural(n, [one, few, many]) {
  const a = Math.abs(n) % 10;
  const b = Math.abs(n) % 100;
  if (a === 1 && b !== 11) return one;
  if (a >= 2 && a <= 4 && (b < 12 || b > 14)) return few;
  return many;
}

export function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 45) return 'только что';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} ${plural(m, ['минуту', 'минуты', 'минут'])} назад`;
  const hrs = Math.round(m / 60);
  if (hrs < 24) return `${hrs} ${plural(hrs, ['час', 'часа', 'часов'])} назад`;
  const d = new Date(ts);
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
}

export function fmtSize(n) {
  if (n < 1024) return `${n} Б`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} КБ`;
  return `${(n / 1024 / 1024).toFixed(1)} МБ`;
}

export function autosize(textarea, max = 320) {
  const fit = () => {
    // Скрытое поле (например, вкладка «Агент» на телефоне закрыта) не меряем — иначе получится высота 0.
    if (!textarea.isConnected || textarea.offsetParent === null) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, max)}px`;
  };
  textarea.addEventListener('input', fit);
  textarea.addEventListener('focus', fit);
  requestAnimationFrame(fit);
  return fit;
}

// Подпись сочетания клавиш под систему: ⌘S на Mac, Ctrl+S на остальных.
export const MOD_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl+';

export function fileIcon(path) {
  if (path.startsWith('assets/') || /\.(png|jpe?g|webp|gif|avif|ico)$/i.test(path)) return 'file-image';
  if (path.endsWith('.html')) return 'file-code';
  if (path.endsWith('.css')) return 'paintbrush';
  if (/\.(m?js|json)$/.test(path)) return 'braces';
  if (path.endsWith('.svg')) return 'file-image';
  if (path.endsWith('.md')) return 'file-text';
  return 'file';
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Скопировано', 'ok', 1600);
  } catch {
    toast('Не получилось скопировать', 'err');
  }
}
