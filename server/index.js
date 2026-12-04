// Сервер Шарита: API редактора, запуски агента с потоковыми событиями, превью, публикация сайтов.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store, newSlug } from './db.js';
import { createClient, detectSignIn, hasCredentials, AIError } from './ai.js';
import { createAgent } from './agent.js';
import { createQA } from './qa.js';
import { createPhotos } from './photos.js';
import { demoClient } from './demo.js';
import { buildZip, zipName } from './zip.js';
import { prepareHtml, resolveSitePath, sandboxHeaders, notFoundPage } from './render.js';
import { normalizePath, isTextPath, isAssetPath, isHtml, mimeFor, assetName, imageSize, checkTextFile, FileError, LIMITS } from './files.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');

function readConfig(overrides = {}) {
  const env = process.env;
  return {
    port: Number(env.PORT || 3000),
    publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
    sitesOrigin: (env.SITES_ORIGIN || '').replace(/\/$/, ''),
    dataDir: env.DATA_DIR || path.join(root, 'data'),
    model: env.MODEL || 'claude-opus-5-5',
    modelFree: env.MODEL_FREE || env.MODEL || 'claude-opus-5-5',
    effortNew: env.EFFORT_NEW || 'high',
    effortEdit: env.EFFORT_EDIT || 'medium',
    freeDaily: Number(env.FREE_DAILY ?? 3),
    freeBudgetUsd: Number(env.FREE_BUDGET_USD || 0),
    maxRuns: Number(env.MAX_PARALLEL_RUNS ?? 4),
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
    if (i > 0) {
      try {
        out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        // битая cookie — пропускаем
      }
    }
  }
  return out;
}

const UPLOAD_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];
const VISION_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function checkMagic(buf, type) {
  if (buf.length < 12) return false;
  if (type === 'image/jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (type === 'image/png') return buf.subarray(0, 4).toString('hex') === '89504e47';
  if (type === 'image/gif') return buf.subarray(0, 4).toString('ascii') === 'GIF8';
  if (type === 'image/webp') return buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  if (type === 'image/avif') return buf.subarray(4, 8).toString('ascii') === 'ftyp' && /avi[fs]/.test(buf.subarray(8, 12).toString('ascii'));
  return false;
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const RESERVED_SLUGS = new Set(['admin', 'api', 'app', 'www', 'sharit', 'static', 'assets', 'login', 'new', 'p', 's']);
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

function titleFromHtml(html) {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html || '');
  if (!m) return null;
  const t = m[1]
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&[a-z]+;|&#\d+;/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .split(/\s[—|–-]\s/)[0]
    .trim();
  return t ? t.slice(0, 60) : null;
}

// Запуск агента живёт отдельно от соединения: можно закрыть вкладку и вернуться — события буферизуются.
class Run {
  constructor(projectId) {
    this.id = crypto.randomBytes(6).toString('base64url');
    this.projectId = projectId;
    this.events = [];
    this.listeners = new Set();
    this.done = false;
    this.controller = new AbortController();
    this.startedAt = Date.now();
  }

  push(e) {
    const ev = { seq: this.events.length + 1, ...e };
    this.events.push(ev);
    for (const l of this.listeners) l(ev);
  }

  finish() {
    this.done = true;
    for (const l of this.listeners) l(null);
    this.listeners.clear();
  }
}

export function createServer(overrides = {}) {
  const cfg = readConfig(overrides);
  const log = overrides.log || ((...a) => console.error(...a));
  const store = overrides.store || new Store(cfg.dataDir, { tzOffsetHours: cfg.tzOffsetHours });
  const client = overrides.client !== undefined ? overrides.client : createClient({ signedIn: cfg.signedIn, forceDemo: cfg.forceDemo });
  const demo = !client;
  const qa = overrides.qa || createQA({ log });
  const photos = overrides.photos !== undefined ? overrides.photos : createPhotos();
  const runs = new Map(); // projectId → Run
  const snapshots = new Map(); // кэш опубликованных версий

  const app = express();
  app.disable('x-powered-by');
  app.set('etag', false);
  if (cfg.trustProxy) app.set('trust proxy', 1);

  const baseUrl = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;
  const siteUrl = (req, slug) => `${cfg.sitesOrigin || baseUrl(req)}/s/${slug}/`;
  const sitesHost = cfg.sitesOrigin ? new URL(cfg.sitesOrigin).host : null;

  // На отдельном домене для сайтов отдаём только сайты — никакого API и cookie приложения.
  app.use((req, res, next) => {
    if (sitesHost && req.get('host') === sitesHost && !req.path.startsWith('/s/')) {
      return res.status(404).type('html').send(notFoundPage());
    }
    next();
  });

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    if (!req.path.startsWith('/p/') && !req.path.startsWith('/s/')) {
      res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      res.set('X-Frame-Options', 'SAMEORIGIN');
    }
    next();
  });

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

  // Защита от CSRF: изменяющие запросы должны нести заголовок, который чужой сайт подделать не может.
  function csrf(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    if (req.get('x-sharit') !== '1') return res.status(403).json({ error: 'forbidden' });
    next();
  }

  // Дневной бюджет на бесплатные запуски: когда он исчерпан, бесплатные встают до завтра, купленные работают.
  const freePaused = () => cfg.freeBudgetUsd > 0 && store.freeSpendToday() >= cfg.freeBudgetUsd;

  function meInfo(user) {
    const fresh = store.getUser(user.id) || user;
    const freeUsed = store.freeUsedToday(fresh.id);
    const paused = freePaused();
    return {
      credits: fresh.credits,
      plan: fresh.plan,
      freeDaily: cfg.freeDaily,
      freeLeft: paused ? 0 : Math.max(0, cfg.freeDaily - freeUsed),
      freePaused: paused,
      demo,
      photos: !!photos,
      buyUrl: cfg.buyUrl,
    };
  }

  function ownProject(req) {
    const p = store.getProject(req.params.id);
    if (!p || p.user_id !== req.user.id) throw new HttpError(404, 'Проект не найден');
    return p;
  }

  function parseQa(p) {
    if (!p.qa) return null;
    try {
      return JSON.parse(p.qa);
    } catch {
      return null;
    }
  }

  function projectInfo(req, p) {
    return {
      id: p.id,
      title: p.title,
      titleCustom: !!p.title_custom,
      previewUrl: `/p/${p.preview_token}/`,
      slug: p.slug,
      published: !!p.published_at,
      publishedAt: p.published_at,
      publishedVersion: p.published_version,
      siteUrl: p.slug && p.published_at ? siteUrl(req, p.slug) : null,
      hideBadge: !!p.hide_badge,
      views: p.views,
      hasThumb: !!p.thumb,
      updatedAt: p.updated_at,
      createdAt: p.created_at,
      running: !!runs.get(p.id) && !runs.get(p.id).done,
    };
  }

  function siteFor(projectId) {
    const list = store.listFiles(projectId);
    return {
      files: store.textFiles(projectId),
      assets: list.filter((f) => !f.text).map((f) => f.path),
      loadAsset: (p) => {
        const f = store.getFile(projectId, p);
        return f && f.data ? { data: Buffer.from(f.data), mime: f.mime } : null;
      },
    };
  }

  function workspace(projectId) {
    return {
      list: () => store.listFiles(projectId),
      read: (p) => {
        const f = store.getFile(projectId, p);
        return f && f.content != null ? f.content : null;
      },
      write: (p, content) => store.writeText(projectId, p, content),
      remove: (p) => store.deleteFile(projectId, p),
      site: () => siteFor(projectId),
    };
  }

  function saveQa(projectId, r) {
    const fields = { qa: JSON.stringify({ at: Date.now(), counts: r.counts, browser: r.browser, issues: r.issues.slice(0, 60).map(({ severity, code, page, viewports, message, selector, locator }) => ({ severity, code, page, viewports, message, selector, locator })) }) };
    if (r.thumb) fields.thumb = r.thumb;
    store.updateProject(projectId, fields);
  }

  // ---------- админка: отдельно от сессий, вход только по заголовку x-admin-token ----------
  const admin = express.Router();
  admin.use((req, res, next) => {
    const token = req.get('x-admin-token') || '';
    if (!cfg.adminToken || !token || !safeEqual(token, cfg.adminToken)) return res.status(404).json({ error: 'Не найдено' });
    next();
  });
  admin.use(express.json({ limit: '10kb' }));
  admin.get('/stats', (req, res) => {
    res.json({ ...store.stats(), demo, model: cfg.model, modelFree: cfg.modelFree, runsActive: [...runs.values()].filter((r) => !r.done).length });
  });
  admin.post('/codes', (req, res) => {
    const credits = Math.max(1, Math.min(10_000, Number(req.body?.credits) || 50));
    const uses = Math.max(1, Math.min(10_000, Number(req.body?.uses) || 1));
    const count = Math.max(1, Math.min(200, Number(req.body?.count) || 1));
    res.json({ codes: store.createCodes({ credits, uses, count }) });
  });
  // Модерация: скрыть сайт по адресу. Скрытый сайт не открывается, и владелец не может опубликовать его снова.
  admin.post('/hide', (req, res) => {
    const p = store.getProjectBySlug(String(req.body?.slug || '').trim().toLowerCase());
    if (!p) return res.status(404).json({ error: 'Сайт с таким адресом не найден' });
    const hidden = req.body?.hidden !== false;
    store.updateProject(p.id, { hidden: hidden ? 1 : 0 });
    res.json({ ok: true, slug: p.slug, hidden });
  });
  admin.use((req, res) => res.status(404).json({ error: 'Не найдено' }));
  app.use('/api/admin', admin);

  const api = express.Router();
  api.use(session, csrf);
  api.use(express.json({ limit: '1mb' }));

  api.get('/me', (req, res) => res.json(meInfo(req.user)));

  // ---------- проекты ----------
  api.get('/projects', (req, res) => {
    const list = store.listProjects(req.user.id).map((p) => ({
      id: p.id,
      title: p.title,
      slug: p.slug,
      published: !!p.published_at,
      views: p.views,
      pages: p.pages,
      thumb: p.has_thumb ? `/api/projects/${p.id}/thumb.jpg?v=${p.updated_at}` : null,
      updatedAt: p.updated_at,
      siteUrl: p.slug && p.published_at ? siteUrl(req, p.slug) : null,
    }));
    res.json({ projects: list });
  });

  api.post('/projects', rateLimit({ windowMs: 3600_000, max: 60, key: (req) => req.user.id }), (req, res) => {
    const title = String(req.body?.title || '').trim().slice(0, 60);
    const p = store.createProject(req.user.id, title ? { title } : {});
    if (title) store.updateProject(p.id, { title_custom: 1 });
    res.status(201).json({ project: projectInfo(req, store.getProject(p.id)) });
  });

  api.get('/projects/:id', (req, res) => {
    const p = ownProject(req);
    const run = runs.get(p.id);
    res.json({
      project: projectInfo(req, p),
      files: store.listFiles(p.id),
      messages: store.listMessages(p.id),
      versions: store.listVersions(p.id),
      qa: parseQa(p),
      run: run && !run.done ? { id: run.id } : null,
    });
  });

  api.patch('/projects/:id', (req, res) => {
    const p = ownProject(req);
    const fields = {};
    if (typeof req.body?.title === 'string') {
      const t = req.body.title.trim().slice(0, 60);
      if (!t) throw new HttpError(400, 'Название не может быть пустым');
      fields.title = t;
      fields.title_custom = 1;
    }
    if (typeof req.body?.hideBadge === 'boolean') {
      if (req.body.hideBadge && store.getUser(req.user.id).plan !== 'pro') throw new HttpError(402, 'Убрать плашку можно на тарифе Про', 'pro_only');
      fields.hide_badge = req.body.hideBadge ? 1 : 0;
    }
    store.updateProject(p.id, fields);
    res.json({ project: projectInfo(req, store.getProject(p.id)) });
  });

  api.delete('/projects/:id', (req, res) => {
    const p = ownProject(req);
    runs.get(p.id)?.controller.abort();
    store.deleteProject(p.id);
    res.json({ ok: true });
  });

  api.get('/projects/:id/thumb.jpg', (req, res) => {
    const p = ownProject(req);
    if (!p.thumb) throw new HttpError(404, 'Нет обложки');
    res.set('Cache-Control', 'private, max-age=86400');
    res.type('image/jpeg').send(Buffer.from(p.thumb));
  });

  // ---------- файлы ----------
  const filePath = (req) => normalizePath((Array.isArray(req.params.path) ? req.params.path.join('/') : String(req.params.path || '')) || '');

  api.get('/projects/:id/files/*path', (req, res) => {
    const p = ownProject(req);
    const fp = filePath(req);
    const f = store.getFile(p.id, fp);
    if (!f) throw new HttpError(404, 'Файл не найден');
    if (f.content != null) return res.json({ path: f.path, content: f.content, size: f.size });
    res.set('Cache-Control', 'private, max-age=60');
    res.type(f.mime).send(Buffer.from(f.data));
  });

  api.put('/projects/:id/files/*path', (req, res) => {
    const p = ownProject(req);
    if (runs.get(p.id) && !runs.get(p.id).done) throw new HttpError(409, 'Агент сейчас работает над проектом — дождись конца или останови его');
    const { path: fp } = checkTextFile(filePath(req), req.body?.content);
    store.writeText(p.id, fp, req.body.content);
    const version = store.addVersion(p.id, `Правка ${fp}`, 'manual');
    res.json({ ok: true, file: store.listFiles(p.id).find((f) => f.path === fp), version, versions: store.listVersions(p.id) });
  });

  api.delete('/projects/:id/files/*path', (req, res) => {
    const p = ownProject(req);
    if (runs.get(p.id) && !runs.get(p.id).done) throw new HttpError(409, 'Агент сейчас работает над проектом');
    const fp = filePath(req);
    if (fp === 'index.html') throw new HttpError(400, 'Главную страницу удалить нельзя');
    if (!store.deleteFile(p.id, fp)) throw new HttpError(404, 'Файл не найден');
    const version = isTextPath(fp) ? store.addVersion(p.id, `Удалён ${fp}`, 'manual') : null;
    res.json({ ok: true, files: store.listFiles(p.id), version, versions: store.listVersions(p.id) });
  });

  api.post('/projects/:id/rename', (req, res) => {
    const p = ownProject(req);
    if (runs.get(p.id) && !runs.get(p.id).done) throw new HttpError(409, 'Агент сейчас работает над проектом');
    const from = normalizePath(String(req.body?.from || ''));
    const to = normalizePath(String(req.body?.to || ''));
    const f = store.getFile(p.id, from);
    if (!f) throw new HttpError(404, 'Файл не найден');
    if (store.getFile(p.id, to)) throw new HttpError(409, `Файл ${to} уже есть`);
    if (isTextPath(from) !== isTextPath(to)) throw new HttpError(400, 'Нельзя менять тип файла');
    store.tx(() => {
      if (f.content != null) store.writeText(p.id, to, f.content);
      else store.writeAsset(p.id, to, Buffer.from(f.data), f.mime, f.meta ? JSON.parse(f.meta) : null);
      store.deleteFile(p.id, from);
    });
    const version = store.addVersion(p.id, `${from} → ${to}`, 'manual');
    res.json({ ok: true, files: store.listFiles(p.id), version });
  });

  api.post(
    '/projects/:id/assets',
    rateLimit({ windowMs: 600_000, max: 80, key: (req) => req.user.id }),
    express.raw({ type: UPLOAD_TYPES, limit: LIMITS.maxAssetBytes }),
    (req, res) => {
      const p = ownProject(req);
      const mime = String(req.get('content-type') || '').split(';')[0].trim();
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || !buf.length) throw new HttpError(400, 'Пустой файл');
      if (!UPLOAD_TYPES.includes(mime) || !checkMagic(buf, mime)) throw new HttpError(400, 'Это не похоже на картинку PNG, JPG, WEBP, GIF или AVIF');
      let original = 'photo';
      try {
        original = decodeURIComponent(String(req.get('x-filename') || 'photo')).slice(0, 120);
      } catch {
        // оставляем photo
      }
      const taken = new Set(store.listFiles(p.id).map((f) => f.path));
      const fp = assetName(original, mime, taken);
      const size = imageSize(buf);
      store.writeAsset(p.id, fp, buf, mime, { ...(size || {}), original });
      res.status(201).json({ file: store.listFiles(p.id).find((f) => f.path === fp) });
    }
  );

  // ---------- версии ----------
  api.get('/projects/:id/versions', (req, res) => {
    const p = ownProject(req);
    res.json({ versions: store.listVersions(p.id), published: p.published_version });
  });

  api.get('/projects/:id/versions/:vid', (req, res) => {
    const p = ownProject(req);
    const files = store.versionFiles(p.id, Number(req.params.vid));
    if (!files) throw new HttpError(404, 'Версия не найдена');
    res.json({ files });
  });

  api.post('/projects/:id/versions/:vid/restore', (req, res) => {
    const p = ownProject(req);
    if (runs.get(p.id) && !runs.get(p.id).done) throw new HttpError(409, 'Агент сейчас работает над проектом');
    const v = store.restoreVersion(p.id, Number(req.params.vid));
    if (!v) throw new HttpError(404, 'Версия не найдена');
    res.json({ ok: true, version: v, files: store.listFiles(p.id), versions: store.listVersions(p.id) });
  });

  // ---------- проверка по кнопке ----------
  api.post('/projects/:id/check', rateLimit({ windowMs: 60_000, max: 8, key: (req) => req.user.id }), async (req, res) => {
    const p = ownProject(req);
    const r = await qa.check(siteFor(p.id), { screenshots: 'none', thumb: true });
    saveQa(p.id, r);
    res.json({ qa: parseQa(store.getProject(p.id)) });
  });

  // ---------- агент ----------
  api.post('/projects/:id/run', rateLimit({ windowMs: 3600_000, max: 40, key: (req) => req.user.id }), (req, res) => {
    const p = ownProject(req);
    const current = runs.get(p.id);
    if (current && !current.done) throw new HttpError(409, 'Я уже работаю над этим проектом');
    const active = [...runs.values()].filter((r) => !r.done).length;
    if (active >= cfg.maxRuns) throw new HttpError(503, 'Сейчас много запусков — попробуй через минуту', 'busy');
    const text = String(req.body?.text || '').trim().slice(0, 6000);
    if (!text) throw new HttpError(400, 'Напиши, что сделать');
    const assetsNow = new Map(store.listFiles(p.id).filter((f) => !f.text).map((f) => [f.path, f]));
    const attachments = (Array.isArray(req.body?.attachments) ? req.body.attachments : [])
      .filter((x) => typeof x === 'string' && assetsNow.has(x))
      .slice(0, 8)
      .map((x) => ({ path: x, width: assetsNow.get(x).meta?.width, height: assetsNow.get(x).meta?.height }));

    let charge = null;
    if (!demo) {
      const paused = freePaused();
      charge = store.charge(req.user.id, 'run', paused ? 0 : cfg.freeDaily);
      if (!charge && paused && store.freeUsedToday(req.user.id) < cfg.freeDaily) {
        throw new HttpError(402, 'Бесплатные запуски на сегодня разобрали. Приходи завтра или активируй код.', 'no_credits');
      }
      if (!charge) throw new HttpError(402, 'Бесплатные запуски на сегодня закончились. Приходи завтра или активируй код.', 'no_credits');
    }
    const hasSite = store.listFiles(p.id).some((f) => isHtml(f.path));
    const history = store.listMessages(p.id, 20);
    store.addMessage(p.id, { role: 'user', text, attachments: attachments.map((a) => a.path) });

    const run = new Run(p.id);
    runs.set(p.id, run);
    res.status(202).json({ run: run.id, me: meInfo(req.user) });

    const images = [];
    for (const a of attachments) {
      const f = store.getFile(p.id, a.path);
      if (f && f.data && VISION_TYPES.has(f.mime) && f.size <= 4_500_000) images.push({ mime: f.mime, data: Buffer.from(f.data) });
    }
    const model = charge?.paidWith === 'free' ? cfg.modelFree : cfg.model;
    const agent = createAgent({ client: client || demoClient(text, { hasSite, delay: cfg.demoDelay ?? 8 }), qa, photos: demo ? null : photos, log });
    const userId = req.user.id;

    (async () => {
      let result = null;
      let failure = null;
      try {
        result = await agent.run({
          ws: workspace(p.id),
          request: text,
          attachments,
          images,
          history,
          model: demo ? 'demo' : model,
          effort: hasSite ? cfg.effortEdit : cfg.effortNew,
          signal: run.controller.signal,
          onEvent: (e) => run.push(e),
        });
      } catch (err) {
        failure = err instanceof AIError ? err : new AIError('ai_error', 'Что-то пошло не так — попробуй ещё раз');
        if (!(err instanceof AIError)) log('run', err);
      }
      try {
        const usage = result?.usage || failure?.usage;
        if (charge && usage) store.recordUsage(charge.usageId, usage);
        const changed = result?.changed || failure?.changed || [];
        if (failure && !changed.length && charge && ['config', 'busy', 'network', 'ai_error', 'bad_request'].includes(failure.code)) store.refund(charge, userId);
        let versionId = null;
        if (changed.length) {
          const label = (failure ? 'Незаконченный запуск: ' : '') + text.replace(/\s+/g, ' ').slice(0, 70);
          versionId = store.addVersion(p.id, label, 'agent');
        }
        const fresh = store.getProject(p.id);
        if (fresh && !fresh.title_custom) {
          const t = titleFromHtml(store.getFile(p.id, 'index.html')?.content);
          if (t && t !== fresh.title) store.updateProject(p.id, { title: t });
        }
        if (result?.qa) saveQa(p.id, { ...result.qa, thumb: result.thumb || result.qa.thumb });
        const steps = result?.steps || failure?.steps || [];
        const replyText = result ? result.summary : failure.code === 'aborted' ? 'Остановлено.' : failure.message;
        const messageId = store.addMessage(p.id, { role: 'assistant', text: replyText, steps, versionId });
        const message = store.listMessages(p.id, 1)[0];
        if (failure) run.push({ type: 'error', code: failure.code, message: failure.message });
        run.push({
          type: 'done',
          ok: !failure,
          message: message && message.id === messageId ? message : null,
          files: store.listFiles(p.id),
          versions: store.listVersions(p.id),
          qa: parseQa(store.getProject(p.id)),
          project: store.getProject(p.id) ? projectInfo(req, store.getProject(p.id)) : null,
          me: meInfo({ id: userId }),
        });
      } catch (e) {
        log('run finish', e);
        run.push({ type: 'error', code: 'save', message: 'Не получилось сохранить результат' });
        run.push({ type: 'done', ok: false });
      } finally {
        run.finish();
        setTimeout(() => {
          if (runs.get(p.id) === run) runs.delete(p.id);
        }, 10 * 60_000).unref();
      }
    })();
  });

  api.post('/projects/:id/stop', (req, res) => {
    const p = ownProject(req);
    const run = runs.get(p.id);
    if (run && !run.done) run.controller.abort();
    res.json({ ok: true });
  });

  // События запуска: SSE с буфером, можно переподключиться с нужного места.
  api.get('/projects/:id/events', (req, res) => {
    const p = ownProject(req);
    const run = runs.get(p.id);
    if (!run) throw new HttpError(404, 'Сейчас ничего не запущено');
    const from = Number(req.get('last-event-id') || req.query.from || 0);
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 1500\n\n');
    const send = (ev) => {
      if (!ev) {
        res.end();
        return;
      }
      res.write(`id: ${ev.seq}\ndata: ${JSON.stringify(ev)}\n\n`);
    };
    for (const ev of run.events) if (ev.seq > from) send(ev);
    if (run.done) return res.end();
    run.listeners.add(send);
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000);
    req.on('close', () => {
      clearInterval(ping);
      run.listeners.delete(send);
    });
  });

  // ---------- публикация и выгрузка ----------
  api.post('/projects/:id/publish', (req, res) => {
    const p = ownProject(req);
    if (p.hidden) throw new HttpError(403, 'Сайт скрыт модератором и не может быть опубликован', 'hidden');
    if (!store.getFile(p.id, 'index.html')) throw new HttpError(400, 'Сначала сделай сайт — публиковать пока нечего');
    let slug = p.slug;
    if (req.body?.slug != null && req.body.slug !== p.slug) {
      const wanted = String(req.body.slug).trim().toLowerCase();
      if (!SLUG_RE.test(wanted)) throw new HttpError(400, 'Адрес: 3–40 символов, латиница, цифры и дефис');
      if (RESERVED_SLUGS.has(wanted)) throw new HttpError(400, 'Этот адрес занят');
      const other = store.getProjectBySlug(wanted);
      if (other && other.id !== p.id) throw new HttpError(409, 'Этот адрес уже занят');
      slug = wanted;
    }
    if (!slug) {
      do slug = newSlug();
      while (store.getProjectBySlug(slug));
    }
    const version = store.addVersion(p.id, 'Публикация', 'publish');
    store.updateProject(p.id, { slug, published_at: Date.now(), published_version: version });
    res.json({ project: projectInfo(req, store.getProject(p.id)), versions: store.listVersions(p.id) });
  });

  api.post('/projects/:id/unpublish', (req, res) => {
    const p = ownProject(req);
    store.updateProject(p.id, { published_at: null });
    res.json({ project: projectInfo(req, store.getProject(p.id)) });
  });

  api.get('/projects/:id/export.zip', (req, res) => {
    const p = ownProject(req);
    const files = store.listFiles(p.id).map((f) => {
      const full = store.getFile(p.id, f.path);
      return full.content != null ? { path: f.path, content: full.content } : { path: f.path, data: Buffer.from(full.data) };
    });
    if (!files.length) throw new HttpError(400, 'В проекте пока нет файлов');
    const zip = buildZip({ title: p.title, files });
    res.set('Content-Disposition', `attachment; filename="${zipName(p.title, p.slug)}"`);
    res.type('application/zip').send(zip);
  });

  // ---------- коды и админка ----------
  api.post('/redeem', rateLimit({ windowMs: 600_000, max: 10, key: (req) => req.user.id }), (req, res) => {
    const r = store.redeem(req.user.id, req.body?.code);
    if (!r.ok) throw new HttpError(400, r.error);
    res.json({ ok: true, credits: r.credits, me: meInfo(req.user) });
  });

  api.use((req, res) => res.status(404).json({ error: 'Не найдено' }));
  app.use('/api', api);

  // ---------- превью и опубликованные сайты ----------
  function serveSite(res, { pagePath, has, read, mode, badge, embeddable, cache, onPage }) {
    const resolved = resolveSitePath(pagePath, has);
    if (!resolved) {
      sandboxHeaders(res, { embeddable, cache: 'no-store' });
      return res.status(404).type('html').send(notFoundPage());
    }
    const f = read(resolved);
    if (!f) {
      sandboxHeaders(res, { embeddable, cache: 'no-store' });
      return res.status(404).type('html').send(notFoundPage());
    }
    if (mode !== 'export') sandboxHeaders(res, { embeddable, cache });
    else res.set('Cache-Control', cache);
    if (f.content != null) {
      if (isHtml(resolved)) {
        onPage?.(resolved);
        return res.type(mimeFor(resolved)).send(prepareHtml(f.content, { mode, badge, appUrl: cfg.publicUrl }));
      }
      return res.type(mimeFor(resolved)).send(f.content);
    }
    return res.type(f.mime).send(Buffer.from(f.data));
  }

  // Адрес сайта всегда со слэшем на конце, иначе относительные ссылки поедут.
  const needsSlash = (req) => !req.params.path && !req.path.endsWith('/');

  app.get('/p/:token{/*path}', (req, res) => {
    if (needsSlash(req)) return res.redirect(301, `/p/${encodeURIComponent(req.params.token)}/`);
    const p = store.getProjectByToken(req.params.token);
    if (!p) return res.status(404).type('html').send(notFoundPage());
    const all = new Set(store.listFiles(p.id).map((f) => f.path));
    serveSite(res, {
      pagePath: (req.params.path || []).join('/'),
      has: (x) => all.has(x),
      read: (x) => store.getFile(p.id, x),
      mode: 'preview',
      badge: false,
      embeddable: false,
      cache: 'no-store',
    });
  });

  function publishedSnapshot(p) {
    const key = `${p.id}:${p.published_version}`;
    let snap = snapshots.get(key);
    if (!snap) {
      snap = store.versionFiles(p.id, p.published_version) || {};
      snapshots.set(key, snap);
      if (snapshots.size > 100) snapshots.delete(snapshots.keys().next().value);
    }
    return snap;
  }

  app.get('/s/:slug{/*path}', (req, res) => {
    if (needsSlash(req)) return res.redirect(301, `/s/${encodeURIComponent(req.params.slug)}/`);
    const p = store.getProjectBySlug(String(req.params.slug).toLowerCase());
    if (!p || p.hidden || !p.published_at || !p.published_version) return res.status(404).type('html').send(notFoundPage());
    const snap = publishedSnapshot(p);
    const assets = new Set(store.listFiles(p.id).filter((f) => !f.text).map((f) => f.path));
    const owner = store.getUser(p.user_id);
    serveSite(res, {
      pagePath: (req.params.path || []).join('/'),
      has: (x) => Object.hasOwn(snap, x) || assets.has(x),
      read: (x) => (Object.hasOwn(snap, x) ? { content: snap[x] } : store.getFile(p.id, x)),
      mode: cfg.sitesOrigin && sitesHost === req.get('host') ? 'export' : 'sandboxed',
      badge: !(p.hide_badge && owner?.plan === 'pro'),
      embeddable: true,
      cache: 'public, max-age=60',
      onPage: (x) => {
        if (x === 'index.html') store.addView(p.id);
      },
    });
  });

  // ---------- само приложение ----------
  const publicDir = path.join(root, 'public');
  app.use(
    express.static(publicDir, {
      index: false,
      setHeaders: (res, file) => {
        if (file.includes(`${path.sep}dist${path.sep}`) || file.endsWith('.woff2')) res.set('Cache-Control', 'public, max-age=300');
      },
    })
  );
  const indexHtml = () => fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  app.get(['/', '/project/:id'], session, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.set(
      'Content-Security-Policy',
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: blob: https:",
        `frame-src 'self'${cfg.sitesOrigin ? ` ${cfg.sitesOrigin}` : ''}`,
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "frame-ancestors 'self'",
      ].join('; ')
    );
    res.type('html').send(indexHtml());
  });

  app.use((req, res) => res.status(404).type('html').send(notFoundPage()));

  // Ошибки: понятные сообщения для людей, подробности — в лог.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err instanceof FileError) return res.status(400).json({ error: err.message, code: err.code });
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message, code: err.code });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Файл слишком большой' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Неверный запрос' });
    log('http', err);
    res.status(500).json({ error: 'Что-то сломалось на сервере. Попробуй ещё раз.' });
  });

  Object.assign(app.locals, { store, qa, cfg, runs, demo });
  return app;
}

// Запуск из командной строки: node server/index.js
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const signedIn = !hasCredentials() ? await detectSignIn() : false;
  const app = createServer({ signedIn });
  const { cfg, demo, qa } = app.locals;
  const server = app.listen(cfg.port, () => {
    console.log(`Шарит: http://localhost:${cfg.port}${demo ? '  (демо-режим: нет ключа Claude — агент показывает готовые примеры)' : `  (модель ${cfg.model})`}`);
  });
  qa.available().then((ok) => {
    if (!ok) console.log(`Самопроверка в браузере выключена: ${qa.lastError()}`);
  });
  const shutdown = () => {
    server.close();
    qa.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
