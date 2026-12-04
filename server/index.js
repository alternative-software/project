// Сервер Шарита: API, стрим генерации, хостинг опубликованных сайтов, заявки.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store, newSlug, newId } from './db.js';
import { createAI, detectSignIn } from './ai.js';
import { TEMKI, getTemka } from './temki.js';
import { extractTitle, extractDescription, escapeHtml, safeJsonForScript } from './protocol.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

function readConfig(overrides = {}) {
  const env = process.env;
  return {
    port: Number(env.PORT || 3000),
    publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
    dataDir: env.DATA_DIR || path.join(root, 'data'),
    model: env.MODEL || 'claude-opus-5-5',
    modelFree: env.MODEL_FREE || env.MODEL || 'claude-opus-5-5',
    modelMoney: env.MODEL_MONEY || env.MODEL || 'claude-opus-5-5',
    effortBuild: env.EFFORT_BUILD || 'medium',
    effortMoney: env.EFFORT_MONEY || 'low',
    freeDaily: Number(env.FREE_DAILY ?? 5),
    adminToken: env.ADMIN_TOKEN || '',
    buyUrl: env.BUY_URL || '',
    forceDemo: env.DEMO === '1',
    tzOffsetHours: Number(env.TZ_OFFSET_HOURS ?? 3),
    trustProxy: env.TRUST_PROXY === '1',
    ...overrides,
  };
}

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function rateLimit({ windowMs, max, key = (req) => req.ip }) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, windowMs);
  timer.unref();
  return (req, res, next) => {
    const k = key(req);
    const now = Date.now();
    let h = hits.get(k);
    if (!h || h.reset < now) {
      h = { n: 0, reset: now + windowMs };
      hits.set(k, h);
    }
    h.n += 1;
    if (h.n > max) return res.status(429).json({ error: 'Слишком часто. Подожди немного и попробуй снова.' });
    next();
  };
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

function checkMagic(buf, type) {
  if (type === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (type === 'image/png') return buf.slice(0, 4).toString('hex') === '89504e47';
  if (type === 'image/gif') return buf.slice(0, 4).toString('ascii') === 'GIF8';
  if (type === 'image/webp') return buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  return false;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function createServer(overrides = {}) {
  const cfg = readConfig(overrides);
  const store = overrides.store || new Store(cfg.dataDir, { tzOffsetHours: cfg.tzOffsetHours });
  const ai = overrides.ai || createAI(cfg);
  const uploadsDir = path.join(cfg.dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const busy = new Set(); // проекты, по которым сейчас идёт генерация

  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (!req.path.startsWith('/s/')) res.set('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  const baseUrl = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;

  // ---------- сессия (анонимная, по cookie) ----------
  function session(req, res, next) {
    const sid = parseCookies(req.headers.cookie).sid;
    let user = sid ? store.getUser(sid) : null;
    if (!user) {
      user = store.createUser();
      const secure = (cfg.publicUrl || '').startsWith('https://') || req.secure;
      res.cookie('sid', user.id, { httpOnly: true, sameSite: 'lax', secure, maxAge: 365 * 24 * 3600 * 1000, path: '/' });
    }
    req.user = user;
    next();
  }

  // Защита от CSRF: все изменяющие запросы должны нести заголовок, который нельзя подделать с чужого сайта.
  function csrf(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.path.startsWith('/admin/')) return next();
    if (req.get('x-sharit') !== '1') return res.status(403).json({ error: 'forbidden' });
    next();
  }

  function meInfo(user) {
    const fresh = store.getUser(user.id) || user;
    const freeUsed = store.freeUsedToday(fresh.id);
    return {
      credits: fresh.credits,
      plan: fresh.plan,
      freeDaily: cfg.freeDaily,
      freeLeft: Math.max(0, cfg.freeDaily - freeUsed),
    };
  }

  function publicProject(p, req) {
    let moneyPlan = null;
    try {
      moneyPlan = p.money_plan ? JSON.parse(p.money_plan) : null;
    } catch {}
    return {
      id: p.id,
      title: p.title,
      temka: p.temka,
      html: p.html,
      slug: p.slug,
      published: !!p.published_at,
      url: p.slug ? `${baseUrl(req)}/s/${p.slug}` : null,
      showcase: !!p.showcase,
      hideBadge: !!p.hide_badge,
      views: p.views,
      moneyPlan,
      canUndo: store.countVersions(p.id) > 1,
      leads: store.countLeads(p.id),
      remixOf: p.remix_of,
    };
  }

  function ownProject(req) {
    const p = store.getProject(req.params.id);
    if (!p || p.user_id !== req.user.id) throw new HttpError(404, 'Проект не найден');
    return p;
  }

  function saveImages(images) {
    const out = [];
    for (const img of (Array.isArray(images) ? images : []).slice(0, 3)) {
      const type = String(img?.mediaType || '');
      if (!IMAGE_TYPES[type]) throw new HttpError(400, 'Можно прикреплять только картинки JPG, PNG, WEBP или GIF');
      const buf = Buffer.from(String(img.data || ''), 'base64');
      if (buf.length < 64 || buf.length > 3_500_000) throw new HttpError(400, 'Картинка слишком большая — максимум около 3 МБ');
      if (!checkMagic(buf, type)) throw new HttpError(400, 'Файл не похож на картинку');
      const name = `${newId(12)}.${IMAGE_TYPES[type]}`;
      fs.writeFileSync(path.join(uploadsDir, name), buf);
      out.push({ mediaType: type, data: buf.toString('base64'), url: `/u/${name}` });
    }
    return out;
  }

  const api = express.Router();
  api.use(express.json({ limit: '12mb' }));
  api.use(csrf);

  // ---------- публичное ----------
  api.get('/temki', (req, res) => {
    res.json({ temki: TEMKI.map(({ must, sell, ...t }) => t) });
  });

  api.get('/showcase', (req, res) => {
    const items = store.showcase(24).map((p) => ({
      title: p.title,
      slug: p.slug,
      views: p.views,
      emoji: getTemka(p.temka)?.emoji || '✨',
      url: `/s/${p.slug}`,
    }));
    res.json({ items });
  });

  const leadLimiter = rateLimit({ windowMs: 3600_000, max: 20, key: (req) => `${req.ip}:${req.params.slug}` });
  api.post('/sites/:slug/leads', leadLimiter, (req, res) => {
    const p = store.getProjectBySlug(req.params.slug);
    if (!p || !p.published_at) throw new HttpError(404, 'Сайт не найден');
    const raw = req.body?.data;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, 'Пустая заявка');
    const data = {};
    for (const [k, v] of Object.entries(raw).slice(0, 20)) {
      const key = String(k).slice(0, 60).trim();
      if (key) data[key] = String(v ?? '').slice(0, 1000);
    }
    if (!Object.keys(data).length || JSON.stringify(data).length > 8000) throw new HttpError(400, 'Некорректная заявка');
    store.addLead(p.id, data);
    res.json({ ok: true });
  });

  // ---------- админка (по токену) ----------
  function admin(req, res, next) {
    const token = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!cfg.adminToken || !token || !safeEqual(token, cfg.adminToken)) return res.status(404).json({ error: 'not found' });
    next();
  }
  api.post('/admin/codes', admin, (req, res) => {
    const credits = Math.max(1, Math.min(100000, Number(req.body?.credits) || 50));
    const uses = Math.max(1, Math.min(100000, Number(req.body?.uses) || 1));
    const count = Math.max(1, Math.min(500, Number(req.body?.count) || 1));
    res.json({ codes: store.createCodes({ credits, uses, count }), credits, uses });
  });
  api.get('/admin/stats', admin, (req, res) => res.json(store.stats()));
  api.post('/admin/hide', admin, (req, res) => {
    const p = store.getProjectBySlug(String(req.body?.slug || ''));
    if (!p) throw new HttpError(404, 'нет такого сайта');
    store.updateProject(p.id, { hidden: req.body?.hidden === false ? 0 : 1 });
    res.json({ ok: true });
  });

  // ---------- всё, что ниже, — для пользователя ----------
  api.use(session);

  api.get('/me', (req, res) => {
    res.json({ me: meInfo(req.user), demo: ai.demo, model: ai.model, buyUrl: cfg.buyUrl });
  });

  api.post('/redeem', rateLimit({ windowMs: 600_000, max: 10 }), (req, res) => {
    const r = store.redeem(req.user.id, req.body?.code);
    if (!r.ok) throw new HttpError(400, r.error);
    res.json({ ok: true, added: r.credits, me: meInfo(req.user) });
  });

  api.get('/projects', (req, res) => {
    res.json({ projects: store.listProjects(req.user.id).map((p) => ({ ...p, has_html: !!p.has_html, published: !!p.published_at })) });
  });

  api.post('/projects', rateLimit({ windowMs: 60_000, max: 20 }), (req, res) => {
    const remix = req.body?.remix ? String(req.body.remix) : null;
    if (remix) {
      const src = store.getProjectBySlug(remix);
      if (!src || !src.published_at || !src.html) throw new HttpError(404, 'Этот сайт не найден');
      const p = store.createProject(req.user.id, {
        temka: src.temka,
        title: `Ремикс: ${src.title}`.slice(0, 80),
        html: src.html,
        remixOf: src.id,
      });
      store.addMessage(p.id, {
        role: 'assistant',
        text: `Это твоя копия сайта «${src.title}». Скажи, что поменять: название, цвета, тексты — я всё переделаю под тебя.`,
        suggestions: ['Поменяй название', 'Сделай в другом стиле', 'Как на этом заработать?'],
      });
      return res.json({ id: p.id });
    }
    const temka = getTemka(req.body?.temka) ? req.body.temka : null;
    const p = store.createProject(req.user.id, { temka });
    res.json({ id: p.id });
  });

  api.get('/projects/:id', (req, res) => {
    const p = ownProject(req);
    res.json({ project: publicProject(p, req), messages: store.listMessages(p.id), me: meInfo(req.user) });
  });

  api.patch('/projects/:id', (req, res) => {
    const p = ownProject(req);
    const fields = {};
    if (typeof req.body?.title === 'string' && req.body.title.trim()) {
      fields.title = req.body.title.trim().slice(0, 80);
      fields.title_custom = 1;
    }
    if (typeof req.body?.showcase === 'boolean') fields.showcase = req.body.showcase ? 1 : 0;
    if (typeof req.body?.hideBadge === 'boolean') {
      if (req.body.hideBadge && store.getUser(req.user.id).plan !== 'pro') {
        throw new HttpError(402, 'Убрать бейдж можно в Pro', 'pro_only');
      }
      fields.hide_badge = req.body.hideBadge ? 1 : 0;
    }
    store.updateProject(p.id, fields);
    res.json({ project: publicProject(store.getProject(p.id), req) });
  });

  api.delete('/projects/:id', (req, res) => {
    const p = ownProject(req);
    store.deleteProject(p.id);
    res.json({ ok: true });
  });

  const chatLimiter = rateLimit({ windowMs: 60_000, max: 12 });
  api.post('/projects/:id/chat', chatLimiter, async (req, res) => {
    const p = ownProject(req);
    const text = String(req.body?.text || '').trim().slice(0, 4000);
    const rawImages = Array.isArray(req.body?.images) ? req.body.images : [];
    if (!text && !rawImages.length) throw new HttpError(400, 'Напиши, что сделать');
    if (busy.has(p.id)) throw new HttpError(409, 'Шарит ещё работает над прошлым сообщением');

    const charge = ai.demo ? null : store.charge(req.user.id, 'chat', cfg.freeDaily);
    if (!ai.demo && !charge) throw new HttpError(402, 'Генерации на сегодня закончились', 'no_credits');

    let images;
    try {
      images = saveImages(rawImages);
    } catch (e) {
      store.refund(charge, req.user.id);
      throw e;
    }

    busy.add(p.id);
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    const send = (obj) => {
      if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(obj)}\n\n`);
    };
    const ping = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) res.write(': ping\n\n');
    }, 15_000);

    const history = store.listMessages(p.id, 30);
    const userText = text || 'Вот картинки — используй их на сайте.';
    const userMsgId = store.addMessage(p.id, { role: 'user', text: userText, images: images.map((i) => i.url) });
    send({ type: 'start' });
    const started = Date.now();
    try {
      const model = charge?.paidWith === 'free' ? cfg.modelFree : cfg.model;
      const result = await ai.studio({ project: p, history, userText, images, onEvent: send, model });
      if (result.usage && charge) store.recordUsage(charge.usageId, result.usage);
      else if (result.usage) store.logUsage(req.user.id, 'chat', result.usage);
      if (result.html) {
        const fields = { html: result.html };
        if (!p.title_custom) {
          const t = extractTitle(result.html);
          if (t) fields.title = t;
        }
        store.updateProject(p.id, fields);
        store.addVersion(p.id, result.html);
      } else {
        store.updateProject(p.id, {});
      }
      const msgId = store.addMessage(p.id, {
        role: 'assistant',
        text: result.reply,
        changed: result.changed,
        suggestions: result.suggestions,
      });
      send({
        type: 'done',
        message: { id: msgId, role: 'assistant', text: result.reply, changed: result.changed, suggestions: result.suggestions },
        project: publicProject(store.getProject(p.id), req),
        me: meInfo(req.user),
        seconds: Math.round((Date.now() - started) / 1000),
      });
    } catch (err) {
      store.deleteMessage(userMsgId);
      store.refund(charge, req.user.id);
      if (err.usage) store.logUsage(req.user.id, 'chat_failed', err.usage);
      if (!err.code) console.error('[chat]', err);
      send({ type: 'error', code: err.code || 'error', message: err.code ? err.message : 'Что-то сломалось — попробуй ещё раз', me: meInfo(req.user) });
    } finally {
      clearInterval(ping);
      busy.delete(p.id);
      if (!res.writableEnded) res.end();
    }
  });

  api.post('/projects/:id/undo', (req, res) => {
    const p = ownProject(req);
    const html = store.undo(p.id);
    if (!html) throw new HttpError(400, 'Откатывать некуда');
    res.json({ project: publicProject(store.getProject(p.id), req) });
  });

  api.post('/projects/:id/publish', (req, res) => {
    const p = ownProject(req);
    if (!p.html) throw new HttpError(400, 'Сначала собери сайт — опубликовать пока нечего');
    let slug = p.slug;
    while (!slug) {
      const candidate = newSlug();
      if (!store.getProjectBySlug(candidate)) slug = candidate;
    }
    const fields = { slug, published_at: Date.now() };
    if (typeof req.body?.showcase === 'boolean') fields.showcase = req.body.showcase ? 1 : 0;
    store.updateProject(p.id, fields);
    res.json({ project: publicProject(store.getProject(p.id), req) });
  });

  api.post('/projects/:id/unpublish', (req, res) => {
    const p = ownProject(req);
    store.updateProject(p.id, { published_at: null });
    res.json({ project: publicProject(store.getProject(p.id), req) });
  });

  api.post('/projects/:id/money', rateLimit({ windowMs: 60_000, max: 6 }), async (req, res) => {
    const p = ownProject(req);
    if (p.money_plan && !req.body?.refresh) return res.json({ plan: JSON.parse(p.money_plan), me: meInfo(req.user) });
    const charge = ai.demo ? null : store.charge(req.user.id, 'money', cfg.freeDaily);
    if (!ai.demo && !charge) throw new HttpError(402, 'Генерации на сегодня закончились', 'no_credits');
    try {
      const { plan, usage } = await ai.money({ project: p, firstPrompt: store.firstUserMessage(p.id) });
      if (usage && charge) store.recordUsage(charge.usageId, usage);
      store.updateProject(p.id, { money_plan: JSON.stringify(plan) });
      res.json({ plan, me: meInfo(req.user) });
    } catch (err) {
      store.refund(charge, req.user.id);
      if (err.usage) store.logUsage(req.user.id, 'money_failed', err.usage);
      if (!err.code) console.error('[money]', err);
      throw new HttpError(502, err.code ? err.message : 'Не получилось составить план — попробуй ещё раз', err.code);
    }
  });

  api.get('/projects/:id/leads', (req, res) => {
    const p = ownProject(req);
    res.json({ leads: store.listLeads(p.id) });
  });

  api.get('/projects/:id/export', (req, res) => {
    const p = ownProject(req);
    if (!p.html) throw new HttpError(400, 'Сайт ещё пустой');
    const html = p.html.replace(/(["'(])\/u\//g, `$1${baseUrl(req)}/u/`);
    const name = (p.slug || p.id).replace(/[^a-z0-9_-]/gi, '') || 'site';
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${name}.html"`);
    res.send(html);
  });

  api.use((req, res) => res.status(404).json({ error: 'Не найдено' }));
  // eslint-disable-next-line no-unused-vars
  api.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Слишком большой запрос — картинки поменьше' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Кривой JSON' });
    const status = err.status && err.status < 600 ? err.status : 500;
    if (status >= 500 && !(err instanceof HttpError)) console.error('[api]', err);
    res.status(status).json({ error: status >= 500 && !(err instanceof HttpError) ? 'Ошибка сервера' : err.message, code: err.code });
  });

  app.use('/api', api);

  // ---------- опубликованные сайты ----------
  app.get('/s/:slug', (req, res) => {
    const p = store.getProjectBySlug(req.params.slug);
    if (!p || !p.published_at || !p.html || p.hidden) {
      res.status(404).set('Content-Type', 'text/html; charset=utf-8');
      return res.send(notFoundPage());
    }
    store.addView(p.id);
    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'no-cache');
    res.send(renderSitePage(p));
  });

  app.use('/u', express.static(uploadsDir, { maxAge: '30d', index: false, fallthrough: false }));
  app.use(express.static(path.join(root, 'public'), { index: 'index.html', maxAge: '5m' }));
  app.use((req, res) => res.status(404).set('Content-Type', 'text/html; charset=utf-8').send(notFoundPage()));

  return { app, store, ai, cfg };
}

function notFoundPage() {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Не найдено — Шарит</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0b10;color:#f4f4f8;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-align:center;padding:24px}a{display:inline-block;margin-top:16px;padding:14px 22px;border-radius:14px;background:#c6ff3d;color:#0b0b10;font-weight:800;text-decoration:none}</style></head>
<body><div><div style="font-size:56px">🫥</div><h1>Тут ничего нет</h1><p>Сайт сняли с публикации или ссылка с ошибкой.</p><a href="/">Сделать свой сайт</a></div></body></html>`;
}

function renderSitePage(p) {
  const title = escapeHtml(p.title || 'Сайт');
  const desc = escapeHtml(extractDescription(p.html) || 'Сайт, сделанный в Шарите');
  const data = safeJsonForScript({ slug: p.slug, html: p.html });
  const badge = p.hide_badge
    ? ''
    : `<a class="sh-badge" href="/?remix=${encodeURIComponent(p.slug)}" target="_blank" rel="noopener">⚡ сделано в <b>шарит</b><span>· сделай такой же за минуту →</span></a>`;
  return `<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
<meta name="description" content="${desc}">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${desc}">
<meta property="og:type" content="website">
<link rel="icon" href="/favicon.svg">
<style>
html,body{margin:0;height:100%;background:#fff}
body{display:flex;flex-direction:column;height:100vh;height:100dvh}
#site{flex:1;min-height:0;width:100%;border:0;display:block}
.sh-badge{flex:none;display:flex;align-items:center;justify-content:center;gap:6px;height:34px;padding:0 12px env(safe-area-inset-bottom);box-sizing:content-box;background:#0b0b10;color:#fff;font:600 12px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-decoration:none}
.sh-badge b{color:#c6ff3d}
.sh-badge span{opacity:.7}
</style>
</head>
<body>
<iframe id="site" title="${title}" allow="clipboard-write; web-share; fullscreen"></iframe>
${badge}
<script id="sh-data" type="application/json">${data}</script>
<script src="/bridge.js"></script>
<script>
(function () {
  var d = JSON.parse(document.getElementById('sh-data').textContent);
  SharitBridge.mount(document.getElementById('site'), d.html, {
    storeKey: 'sharit:site:' + d.slug,
    mode: 'live',
    url: location.origin + location.pathname,
    onLead: function (data) {
      return fetch('/api/sites/' + encodeURIComponent(d.slug) + '/leads', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-sharit': '1' },
        body: JSON.stringify({ data: data })
      }).then(function (r) { return r.ok; }).catch(function () { return false; });
    }
  });
})();
</script>
<noscript>Чтобы открыть сайт, включи JavaScript.</noscript>
</body>
</html>`;
}

// Запуск: npm start
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const hasKey = !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
  const signedIn = !hasKey && (await detectSignIn());
  const { app, cfg, ai } = createServer({ signedIn });
  app.listen(cfg.port, () => {
    const how = hasKey ? 'ключ из окружения' : 'вход через ant auth login';
    const free = cfg.modelFree !== cfg.model ? `, бесплатные — ${cfg.modelFree}` : '';
    const mode = ai.demo
      ? 'ДЕМО (Claude не подключён — нейросеть имитируется). Подключить: ant auth login или ANTHROPIC_API_KEY в .env'
      : `Claude: ${ai.model}${free} (${how})`;
    console.log(`\n  ⚡ Шарит запущен: http://localhost:${cfg.port}\n  Режим: ${mode}\n`);
  });
}
