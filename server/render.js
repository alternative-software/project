// Как отдавать файлы сайта: превью в редакторе, опубликованный сайт и выгрузка в ZIP.
import { expandIcons } from './icons.js';
import { isHtml } from './files.js';

// Превью и сайты на домене приложения работают в песочнице (CSP sandbox): у них «чужой» origin,
// поэтому скрипт сайта не может действовать от имени владельца Шарита.
export const SANDBOX_CSP = 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads';

// Подложка для localStorage: в песочнице хранилище недоступно, и без неё скрипты сайта падали бы.
const STORAGE_SHIM =
  "(function(){function m(){var d={};return{getItem:function(k){return Object.prototype.hasOwnProperty.call(d,k)?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}" +
  "['localStorage','sessionStorage'].forEach(function(n){try{window[n].getItem('_')}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(_){}}})})();";

// Связь превью с редактором: ошибки скриптов, текущая страница и прокрутка, внешние ссылки
// открываем в новой вкладке, а по команде редактора подсвечиваем элемент, о котором говорит проверка.
const PREVIEW_BRIDGE =
  "(function(){var P=window.parent;if(P===window)return;function g(){return location.pathname.split('/').slice(3).join('/')||'index.html'}function s(x){x.sharit=1;x.page=g();try{P.postMessage(x,'*')}catch(e){}}" +
  "addEventListener('error',function(e){if(e.target&&e.target!==window&&e.target.tagName){s({type:'resource',tag:e.target.tagName.toLowerCase(),src:e.target.src||e.target.href||''});return}s({type:'error',message:String(e.message||'Ошибка скрипта'),source:String(e.filename||'').split('/').pop(),line:e.lineno||0})},true);" +
  "addEventListener('unhandledrejection',function(e){var r=e.reason;s({type:'error',message:'Promise: '+String(r&&r.message||r)})});" +
  "addEventListener('DOMContentLoaded',function(){s({type:'page',path:g(),title:document.title})});" +
  "var t=0;addEventListener('scroll',function(){clearTimeout(t);t=setTimeout(function(){s({type:'scroll',y:Math.round(scrollY)})},150)},{passive:true});" +
  "document.addEventListener('click',function(e){var a=e.target&&e.target.closest&&e.target.closest('a[href]');if(!a)return;var h=a.getAttribute('href')||'';if(/^(https?:)?\\/\\//i.test(h)&&a.origin!==location.origin){e.preventDefault();s({type:'external',href:a.href})}},true);" +
  "addEventListener('message',function(e){if(e.source!==P)return;var d=e.data||{};if(!d.sharit)return;" +
  "if(d.type==='scroll'){scrollTo({top:d.y||0,behavior:'instant'});return}" +
  "if(d.type==='highlight'){var el=null;try{el=document.querySelector(d.locator)}catch(_){}if(!el)return;el.scrollIntoView({block:'center',behavior:'instant'});" +
  "var r=el.getBoundingClientRect(),o=document.getElementById('__sharit_hl');if(!o){o=document.createElement('div');o.id='__sharit_hl';document.body.appendChild(o)}" +
  "o.style.cssText='position:absolute;pointer-events:none;z-index:2147483647;border-radius:4px;outline:2px solid #4f8cff;outline-offset:2px;background:rgba(79,140,255,.12);transition:opacity .4s;opacity:1;left:'+(r.left+scrollX)+'px;top:'+(r.top+scrollY)+'px;width:'+r.width+'px;height:'+r.height+'px';" +
  "clearTimeout(o._t);o._t=setTimeout(function(){o.style.opacity='0'},2200)}});" +
  '})();';

function injectAfterHead(html, snippet) {
  const m = /<head\b[^>]*>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + snippet + html.slice(m.index + m[0].length);
  const h = /<html\b[^>]*>/i.exec(html);
  if (h) return html.slice(0, h.index + h[0].length) + snippet + html.slice(h.index + h[0].length);
  return snippet + html;
}

function injectBeforeBodyEnd(html, snippet) {
  const i = html.search(/<\/body\s*>/i);
  if (i >= 0) return html.slice(0, i) + snippet + html.slice(i);
  return html + snippet;
}

export function badgeHtml(appUrl) {
  const href = appUrl ? `${appUrl.replace(/\/$/, '')}/?ref=badge` : '/?ref=badge';
  return (
    `<a href="${href}" target="_blank" rel="noopener" data-sharit-badge style="all:initial;position:fixed;right:12px;bottom:12px;z-index:2147483647;display:inline-flex;align-items:center;gap:7px;padding:7px 11px 7px 9px;border-radius:8px;background:#111113;color:#ededf0;font:500 12px/1 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;box-shadow:0 1px 2px rgba(0,0,0,.25),0 0 0 1px rgba(255,255,255,.08);cursor:pointer;text-decoration:none">` +
    `<span style="all:initial;width:14px;height:14px;border-radius:4px;background:#ededf0;display:inline-block"></span>` +
    `<span style="all:initial;font:500 12px/1 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#ededf0">Сделано в Шарит</span></a>`
  );
}

// Для самопроверки: анимации и переходы почти мгновенные, чтобы снимать и мерить готовое состояние.
const QA_STYLE =
  '<style id="__sharit_qa">*,*::before,*::after{transition-duration:1ms!important;transition-delay:0s!important;animation-duration:1ms!important;animation-delay:0s!important;animation-iteration-count:1!important;scroll-behavior:auto!important;caret-color:transparent!important}</style>';

// HTML для показа: иконки → SVG, плюс служебные вставки в зависимости от режима.
export function prepareHtml(html, { mode, badge = false, appUrl = '' } = {}) {
  let out = expandIcons(html);
  if (mode === 'preview') out = injectAfterHead(out, `<script>${STORAGE_SHIM}${PREVIEW_BRIDGE}</script>`);
  else if (mode === 'sandboxed') out = injectAfterHead(out, `<script>${STORAGE_SHIM}</script>`);
  else if (mode === 'qa') out = injectAfterHead(out, `<script>${STORAGE_SHIM}</script>${QA_STYLE}`);
  if (badge) out = injectBeforeBodyEnd(out, badgeHtml(appUrl));
  return out;
}

// Какой файл отдать по адресу: '' → index.html, 'about' → about.html или about/index.html.
export function resolveSitePath(rawPath, has) {
  let p = String(rawPath || '');
  try {
    p = decodeURIComponent(p);
  } catch {
    // путь уже раскодирован или битый — берём как есть
  }
  p = p.replace(/^\/+/, '');
  if (p.includes('..')) return null;
  if (p === '' || p.endsWith('/')) p += 'index.html';
  if (has(p)) return p;
  if (!/\.[a-z0-9]+$/i.test(p)) {
    if (has(`${p}.html`)) return `${p}.html`;
    if (has(`${p}/index.html`)) return `${p}/index.html`;
  }
  return null;
}

export function sandboxHeaders(res, { embeddable = false, cache = 'no-store' } = {}) {
  res.setHeader('Content-Security-Policy', `${SANDBOX_CSP}${embeddable ? '' : "; frame-ancestors 'self'"}`);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', cache);
}

export function notFoundPage() {
  return '<!DOCTYPE html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Страница не найдена</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#fafafa;color:#222"><div style="text-align:center;padding:24px"><p style="font-size:44px;font-weight:700;margin:0 0 8px">404</p><p style="margin:0;color:#666">Такой страницы на сайте нет</p></div></body></html>';
}

export { isHtml };
