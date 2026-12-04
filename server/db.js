// Хранилище на встроенном SQLite (node:sqlite): люди, проекты из файлов, версии, сообщения, промокоды, расходы.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { LIMITS, FileError, isTextPath, mimeFor, sortPaths } from './files.js';

const MAX_VERSIONS = 60;
const SCHEMA_VERSION = 2;

export function newId(bytes = 9) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function newSlug() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (const b of crypto.randomBytes(8)) s += alphabet[b % alphabet.length];
  return s;
}

export function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const part = () => {
    let s = '';
    for (const b of crypto.randomBytes(4)) s += alphabet[b % alphabet.length];
    return s;
  };
  return `SHARIT-${part()}-${part()}`;
}

export class Store {
  constructor(dataDir, { tzOffsetHours = 3 } = {}) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.tzOffsetMs = tzOffsetHours * 3600_000;
    this.db = new DatabaseSync(path.join(dataDir, 'sharit.db'));
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version < SCHEMA_VERSION) {
      // Первая версия Шарита хранила сайт одним HTML — её проекты к новой модели не подходят.
      this.db.exec('DROP TABLE IF EXISTS leads; DROP TABLE IF EXISTS versions; DROP TABLE IF EXISTS messages; DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS projects;');
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        credits INTEGER NOT NULL DEFAULT 0,
        plan TEXT NOT NULL DEFAULT 'free'
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT 'Новый сайт',
        title_custom INTEGER NOT NULL DEFAULT 0,
        preview_token TEXT NOT NULL UNIQUE,
        slug TEXT UNIQUE,
        published_at INTEGER,
        published_version INTEGER,
        hide_badge INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0,
        views INTEGER NOT NULL DEFAULT 0,
        qa TEXT,
        thumb BLOB,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS files (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        path TEXT NOT NULL,
        content TEXT,
        data BLOB,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        meta TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (project_id, path)
      );
      CREATE TABLE IF NOT EXISTS versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'agent',
        files TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id, id);
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        steps TEXT,
        attachments TEXT,
        version_id INTEGER,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id, id);
      CREATE TABLE IF NOT EXISTS codes (
        code TEXT PRIMARY KEY,
        credits INTEGER NOT NULL,
        uses_left INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS redemptions (
        code TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (code, user_id)
      );
      CREATE TABLE IF NOT EXISTS usage (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        kind TEXT NOT NULL,
        paid_with TEXT NOT NULL,
        day INTEGER NOT NULL,
        model TEXT,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read INTEGER NOT NULL DEFAULT 0,
        cache_write INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_usage_user_day ON usage(user_id, day);
      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
  }

  close() {
    this.db.close();
  }

  day(ts = Date.now()) {
    return Math.floor((ts + this.tzOffsetMs) / 86_400_000);
  }

  tx(fn) {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---------- пользователи и генерации ----------
  getUser(id) {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
  }

  createUser() {
    const id = newId(18);
    this.db.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)').run(id, Date.now());
    return this.getUser(id);
  }

  freeUsedToday(userId) {
    return this.db.prepare("SELECT COUNT(*) AS n FROM usage WHERE user_id = ? AND day = ? AND paid_with = 'free'").get(userId, this.day()).n;
  }

  // Сколько долларов за сегодня ушло на бесплатные запуски всех людей вместе.
  freeSpendToday() {
    return this.db.prepare("SELECT COALESCE(SUM(cost_usd), 0) AS s FROM usage WHERE day = ? AND paid_with = 'free'").get(this.day()).s;
  }

  // Списывает одну генерацию: сначала бесплатные на сегодня, потом купленные.
  charge(userId, kind, freeDaily) {
    const user = this.getUser(userId);
    if (!user) return null;
    let paidWith = null;
    if (this.freeUsedToday(userId) < freeDaily) paidWith = 'free';
    else if (user.credits > 0) {
      const r = this.db.prepare('UPDATE users SET credits = credits - 1 WHERE id = ? AND credits > 0').run(userId);
      if (r.changes === 1) paidWith = 'credit';
    }
    if (!paidWith) return null;
    const r = this.db
      .prepare('INSERT INTO usage (user_id, kind, paid_with, day, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, kind, paidWith, this.day(), Date.now());
    return { usageId: Number(r.lastInsertRowid), paidWith };
  }

  refund(charge, userId) {
    if (!charge) return;
    this.db.prepare('DELETE FROM usage WHERE id = ?').run(charge.usageId);
    if (charge.paidWith === 'credit') this.db.prepare('UPDATE users SET credits = credits + 1 WHERE id = ?').run(userId);
  }

  recordUsage(usageId, u) {
    this.db
      .prepare(
        'UPDATE usage SET model = ?, input_tokens = input_tokens + ?, output_tokens = output_tokens + ?, cache_read = cache_read + ?, cache_write = cache_write + ?, cost_usd = cost_usd + ? WHERE id = ?'
      )
      .run(u.model || null, u.input || 0, u.output || 0, u.cacheRead || 0, u.cacheWrite || 0, u.cost || 0, usageId);
  }

  // ---------- промокоды ----------
  createCodes({ credits, uses = 1, count = 1 }) {
    const codes = [];
    const stmt = this.db.prepare('INSERT INTO codes (code, credits, uses_left, created_at) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < count; i++) {
      const code = newCode();
      stmt.run(code, credits, uses, Date.now());
      codes.push(code);
    }
    return codes;
  }

  redeem(userId, rawCode) {
    const code = String(rawCode || '').trim().toUpperCase();
    const row = this.db.prepare('SELECT * FROM codes WHERE code = ?').get(code);
    if (!row || row.uses_left <= 0) return { ok: false, error: 'Такого кода нет или он уже использован' };
    const used = this.db.prepare('SELECT 1 FROM redemptions WHERE code = ? AND user_id = ?').get(code, userId);
    if (used) return { ok: false, error: 'Этот код уже активирован' };
    try {
      this.tx(() => {
        const r = this.db.prepare('UPDATE codes SET uses_left = uses_left - 1 WHERE code = ? AND uses_left > 0').run(code);
        if (r.changes !== 1) throw new Error('race');
        this.db.prepare('INSERT INTO redemptions (code, user_id, created_at) VALUES (?, ?, ?)').run(code, userId, Date.now());
        this.db.prepare("UPDATE users SET credits = credits + ?, plan = 'pro' WHERE id = ?").run(row.credits, userId);
      });
    } catch {
      return { ok: false, error: 'Не получилось активировать код, попробуй ещё раз' };
    }
    return { ok: true, credits: row.credits };
  }

  // ---------- проекты ----------
  createProject(userId, { title = 'Новый сайт' } = {}) {
    const id = newId(9);
    const now = Date.now();
    this.db
      .prepare('INSERT INTO projects (id, user_id, title, preview_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, userId, title, newId(18), now, now);
    return this.getProject(id);
  }

  getProject(id) {
    return this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) || null;
  }

  getProjectByToken(token) {
    return this.db.prepare('SELECT * FROM projects WHERE preview_token = ?').get(token) || null;
  }

  getProjectBySlug(slug) {
    return this.db.prepare('SELECT * FROM projects WHERE slug = ?').get(slug) || null;
  }

  listProjects(userId) {
    return this.db
      .prepare(
        `SELECT p.id, p.title, p.slug, p.published_at, p.views, p.updated_at, p.created_at, (p.thumb IS NOT NULL) AS has_thumb,
                (SELECT COUNT(*) FROM files f WHERE f.project_id = p.id AND f.path LIKE '%.html') AS pages
         FROM projects p WHERE p.user_id = ? ORDER BY p.updated_at DESC LIMIT 200`
      )
      .all(userId);
  }

  updateProject(id, fields) {
    const allowed = ['title', 'title_custom', 'slug', 'published_at', 'published_version', 'hide_badge', 'hidden', 'qa', 'thumb'];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (!keys.length) return;
    const sql = `UPDATE projects SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`;
    this.db.prepare(sql).run(...keys.map((k) => fields[k]), Date.now(), id);
  }

  touchProject(id) {
    this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(Date.now(), id);
  }

  deleteProject(id) {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  addView(id) {
    this.db.prepare('UPDATE projects SET views = views + 1 WHERE id = ?').run(id);
  }

  // ---------- файлы ----------
  listFiles(projectId) {
    const rows = this.db.prepare('SELECT path, mime, size, meta, updated_at FROM files WHERE project_id = ?').all(projectId);
    const order = sortPaths(rows.map((r) => r.path));
    const byPath = new Map(rows.map((r) => [r.path, r]));
    return order.map((p) => {
      const r = byPath.get(p);
      return { path: r.path, mime: r.mime, size: r.size, text: isTextPath(r.path), meta: r.meta ? JSON.parse(r.meta) : null, updated_at: r.updated_at };
    });
  }

  getFile(projectId, filePath) {
    return this.db.prepare('SELECT * FROM files WHERE project_id = ? AND path = ?').get(projectId, filePath) || null;
  }

  // Все текстовые файлы проекта: { путь: содержимое }
  textFiles(projectId) {
    const out = {};
    for (const r of this.db.prepare('SELECT path, content FROM files WHERE project_id = ? AND content IS NOT NULL ORDER BY path').all(projectId)) {
      out[r.path] = r.content;
    }
    return out;
  }

  textTotal(projectId, except = null) {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(size), 0) AS s FROM files WHERE project_id = ? AND content IS NOT NULL AND path != ?')
      .get(projectId, except || '');
    return row.s;
  }

  countFiles(projectId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM files WHERE project_id = ?').get(projectId).n;
  }

  writeText(projectId, filePath, content) {
    const size = Buffer.byteLength(content, 'utf8');
    const exists = this.getFile(projectId, filePath);
    if (!exists && this.countFiles(projectId) >= LIMITS.maxFiles) throw new FileError(`В проекте не больше ${LIMITS.maxFiles} файлов`);
    if (this.textTotal(projectId, filePath) + size > LIMITS.maxTotalText) throw new FileError('Проект слишком большой: удали лишние файлы');
    this.db
      .prepare(
        `INSERT INTO files (project_id, path, content, data, mime, size, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?)
         ON CONFLICT(project_id, path) DO UPDATE SET content = excluded.content, data = NULL, mime = excluded.mime, size = excluded.size, updated_at = excluded.updated_at`
      )
      .run(projectId, filePath, content, mimeFor(filePath), size, Date.now());
    this.touchProject(projectId);
  }

  writeAsset(projectId, filePath, data, mime, meta = null) {
    const assets = this.db.prepare("SELECT COUNT(*) AS n FROM files WHERE project_id = ? AND content IS NULL").get(projectId).n;
    if (assets >= LIMITS.maxAssets) throw new FileError(`В проекте не больше ${LIMITS.maxAssets} картинок`);
    this.db
      .prepare(
        `INSERT INTO files (project_id, path, content, data, mime, size, meta, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?)
         ON CONFLICT(project_id, path) DO UPDATE SET content = NULL, data = excluded.data, mime = excluded.mime, size = excluded.size, meta = excluded.meta, updated_at = excluded.updated_at`
      )
      .run(projectId, filePath, data, mime, data.length, meta ? JSON.stringify(meta) : null, Date.now());
    this.touchProject(projectId);
  }

  deleteFile(projectId, filePath) {
    const r = this.db.prepare('DELETE FROM files WHERE project_id = ? AND path = ?').run(projectId, filePath);
    this.touchProject(projectId);
    return r.changes > 0;
  }

  // ---------- версии (снимки текстовых файлов) ----------
  addVersion(projectId, label, kind = 'agent') {
    const files = this.textFiles(projectId);
    const last = this.db.prepare('SELECT id, kind, files, created_at FROM versions WHERE project_id = ? ORDER BY id DESC LIMIT 1').get(projectId);
    const json = JSON.stringify(files);
    if (last && last.files === json) return last.id; // ничего не изменилось
    const published = this.getProject(projectId)?.published_version || 0;
    // Подряд идущие ручные правки в течение 3 минут склеиваем в одну версию.
    // Опубликованную версию не трогаем никогда: сайт в интернете показывает именно её.
    if (last && last.id !== published && kind === 'manual' && last.kind === 'manual' && Date.now() - last.created_at < 180_000) {
      this.db.prepare('UPDATE versions SET files = ?, label = ?, created_at = ? WHERE id = ?').run(json, label, Date.now(), last.id);
      return last.id;
    }
    const r = this.db
      .prepare('INSERT INTO versions (project_id, label, kind, files, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(projectId, label, kind, json, Date.now());
    this.db
      .prepare(
        `DELETE FROM versions WHERE project_id = ? AND id != ? AND id NOT IN
         (SELECT id FROM versions WHERE project_id = ? ORDER BY id DESC LIMIT ${MAX_VERSIONS})`
      )
      .run(projectId, published, projectId);
    return Number(r.lastInsertRowid);
  }

  latestVersionId(projectId) {
    const row = this.db.prepare('SELECT id FROM versions WHERE project_id = ? ORDER BY id DESC LIMIT 1').get(projectId);
    return row ? row.id : null;
  }

  listVersions(projectId) {
    return this.db
      .prepare('SELECT id, label, kind, created_at, length(files) AS bytes FROM versions WHERE project_id = ? ORDER BY id DESC LIMIT ?')
      .all(projectId, MAX_VERSIONS);
  }

  versionFiles(projectId, versionId) {
    const row = this.db.prepare('SELECT files FROM versions WHERE project_id = ? AND id = ?').get(projectId, versionId);
    return row ? JSON.parse(row.files) : null;
  }

  // Вернуть текстовые файлы к снимку (картинки не трогаем).
  restoreVersion(projectId, versionId) {
    const snapshot = this.versionFiles(projectId, versionId);
    if (!snapshot) return null;
    this.tx(() => {
      this.db.prepare('DELETE FROM files WHERE project_id = ? AND content IS NOT NULL').run(projectId);
      const ins = this.db.prepare('INSERT INTO files (project_id, path, content, mime, size, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
      for (const [p, content] of Object.entries(snapshot)) ins.run(projectId, p, content, mimeFor(p), Buffer.byteLength(content, 'utf8'), Date.now());
    });
    this.touchProject(projectId);
    return this.addVersion(projectId, 'Возврат к прошлой версии', 'restore');
  }

  // ---------- сообщения ----------
  addMessage(projectId, { role, text, steps = null, attachments = null, versionId = null }) {
    const r = this.db
      .prepare('INSERT INTO messages (project_id, role, text, steps, attachments, version_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(projectId, role, text, steps ? JSON.stringify(steps) : null, attachments?.length ? JSON.stringify(attachments) : null, versionId, Date.now());
    return Number(r.lastInsertRowid);
  }

  listMessages(projectId, limit = 80) {
    return this.db
      .prepare('SELECT * FROM messages WHERE project_id = ? ORDER BY id DESC LIMIT ?')
      .all(projectId, limit)
      .reverse()
      .map((m) => ({
        id: m.id,
        role: m.role,
        text: m.text,
        steps: m.steps ? JSON.parse(m.steps) : [],
        attachments: m.attachments ? JSON.parse(m.attachments) : [],
        version_id: m.version_id,
        created_at: m.created_at,
      }));
  }

  // ---------- статистика для админа ----------
  stats() {
    const one = (sql, ...a) => this.db.prepare(sql).get(...a);
    const today = this.day();
    return {
      users: one('SELECT COUNT(*) AS n FROM users').n,
      projects: one('SELECT COUNT(*) AS n FROM projects').n,
      published: one('SELECT COUNT(*) AS n FROM projects WHERE published_at IS NOT NULL').n,
      pro_users: one("SELECT COUNT(*) AS n FROM users WHERE plan = 'pro'").n,
      authors: one('SELECT COUNT(DISTINCT user_id) AS n FROM usage').n, // хоть раз запускали агента
      purchases: one('SELECT COUNT(*) AS n FROM redemptions').n, // активаций промокодов
      runs_today: one('SELECT COUNT(*) AS n FROM usage WHERE day = ?', today).n,
      spend_today_usd: Number(one('SELECT COALESCE(SUM(cost_usd), 0) AS s FROM usage WHERE day = ?', today).s.toFixed(4)),
      spend_free_today_usd: Number(this.freeSpendToday().toFixed(4)),
      spend_total_usd: Number(one('SELECT COALESCE(SUM(cost_usd), 0) AS s FROM usage').s.toFixed(4)),
    };
  }
}
