// Точка входа интерфейса: два экрана — главная и проект — и простой роутер на History API.
import { renderHome } from './home.js';
import { renderWorkspace } from './workspace.js';
import { get } from './api.js';

const root = document.getElementById('app');
const HOME_TITLE = 'Шарит — сайты, которые не нужно переделывать';
let cleanup = null;
let seq = 0;

async function loadMe() {
  try {
    return await get('/api/me');
  } catch {
    return { demo: false, credits: 0, freeLeft: 0, freeDaily: 0, plan: 'free', photos: false };
  }
}

async function route() {
  const my = ++seq;
  try {
    cleanup?.();
  } catch {
    // старый экран уже разобран
  }
  cleanup = null;
  const me = await loadMe();
  if (my !== seq) return; // пока грузились, пользователь ушёл на другой экран
  const m = /^\/project\/([A-Za-z0-9_-]{6,40})\/?$/.exec(location.pathname);
  document.body.classList.toggle('in-ws', !!m);
  if (m) {
    const done = await renderWorkspace(root, { id: m[1], navigate, me });
    if (my === seq) cleanup = done;
    else done?.();
  } else {
    if (location.pathname !== '/') history.replaceState(null, '', '/');
    document.title = HOME_TITLE;
    await renderHome(root, { navigate, me });
  }
}

// Переход внутри приложения. Тот же адрес — просто перерисовать экран (например, после ввода кода).
function navigate(path) {
  if (path !== location.pathname) history.pushState(null, '', path);
  window.scrollTo(0, 0);
  route();
}

addEventListener('popstate', route);
route();
