// Хранилище на встроенном SQLite (node:sqlite) — ничего не нужно ставить отдельно.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MAX_VERSIONS = 30;

export function newId(bytes = 9) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function newSlug() {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  const buf = crypto.randomBytes(7);
  for (const b of buf) s += alphabet[b % alphabet.length];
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
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL,
        credits INTEGER NOT NULL DEFAULT 0,
        plan TEXT NOT NULL DEFAULT 'free'
      );
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT 'Новый проект',
        title_custom INTEGER NOT NULL DEFAULT 0,
        temka TEXT,
        html TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        slug TEXT UNIQUE,
        published_at INTEGER,
        showcase INTEGER NOT NULL DEFAULT 1,
        hidden INTEGER NOT NULL DEFAULT 0,
        hide_badge INTEGER NOT NULL DEFAULT 0,
        views INTEGER NOT NULL DEFAULT 0,
        remix_of TEXT,
        money_plan TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id, updated_at DESC);
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        images TEXT,
        changed INTEGER NOT NULL DEFAULT 0,
        suggestions TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_project ON messages(project_id, id);
      CREATE TABLE IF NOT EXISTS versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        html TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_versions_project ON versions(project_id, id);
      CREATE TABLE IF NOT EXISTS leads (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        data TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_leads_project ON leads(project_id, id);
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
    `);
  }

  day(ts = Date.now()) {
    return Math.floor((ts + this.tzOffsetMs) / 86_400_000);
  }

  // ---------- пользователи ----------
  getUser(id) {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
  }

  createUser() {
    const id = newId(18);
    this.db.prepare('INSERT INTO users (id, created_at) VALUES (?, ?)').run(id, Date.now());
    return this.getUser(id);
  }

  freeUsedToday(userId) {
    return this.db
      .prepare("SELECT COUNT(*) AS n FROM usage WHERE user_id = ? AND day = ? AND paid_with = 'free'")
      .get(userId, this.day()).n;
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

  // Лог расходов на демо/бесплатных без списания (например, для админки).
  logUsage(userId, kind, u) {
    const r = this.db
      .prepare('INSERT INTO usage (user_id, kind, paid_with, day, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, kind, 'internal', this.day(), Date.now());
    this.recordUsage(Number(r.lastInsertRowid), u);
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
    if (used) return { ok: false, error: 'Ты уже активировал этот код' };
    this.db.exec('BEGIN');
    try {
      const r = this.db.prepare('UPDATE codes SET uses_left = uses_left - 1 WHERE code = ? AND uses_left > 0').run(code);
      if (r.changes !== 1) throw new Error('race');
      this.db.prepare('INSERT INTO redemptions (code, user_id, created_at) VALUES (?, ?, ?)').run(code, userId, Date.now());
      this.db.prepare("UPDATE users SET credits = credits + ?, plan = 'pro' WHERE id = ?").run(row.credits, userId);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      return { ok: false, error: 'Не получилось активировать код, попробуй ещё раз' };
    }
    return { ok: true, credits: row.credits };
  }

  // ---------- проекты ----------
  createProject(userId, { temka = null, title = 'Новый проект', html = null, remixOf = null } = {}) {
    const id = newId(9);
    const now = Date.now();
    this.db
      .prepare('INSERT INTO projects (id, user_id, title, temka, html, created_at, updated_at, remix_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, title, temka, html, now, now, remixOf);
    if (html) this.addVersion(id, html);
    return this.getProject(id);
  }

  getProject(id) {
    return this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) || null;
  }

  getProjectBySlug(slug) {
    return this.db.prepare('SELECT * FROM projects WHERE slug = ?').get(slug) || null;
  }

  listProjects(userId) {
    return this.db
      .prepare(
        `SELECT p.id, p.title, p.temka, p.slug, p.published_at, p.views, p.updated_at, p.created_at,
                (p.html IS NOT NULL) AS has_html,
                (SELECT COUNT(*) FROM leads l WHERE l.project_id = p.id) AS leads
         FROM projects p WHERE p.user_id = ? ORDER BY p.updated_at DESC LIMIT 200`
      )
      .all(userId);
  }

  updateProject(id, fields) {
    const allowed = ['title', 'title_custom', 'html', 'slug', 'published_at', 'showcase', 'hidden', 'hide_badge', 'money_plan', 'temka'];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (!keys.length) return;
    const sql = `UPDATE projects SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`;
    this.db.prepare(sql).run(...keys.map((k) => fields[k]), Date.now(), id);
  }

  deleteProject(id) {
    this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
  }

  addView(id) {
    this.db.prepare('UPDATE projects SET views = views + 1 WHERE id = ?').run(id);
  }

  showcase(limit = 24) {
    return this.db
      .prepare(
        `SELECT id, title, temka, slug, views, published_at FROM projects
         WHERE slug IS NOT NULL AND published_at IS NOT NULL AND showcase = 1 AND hidden = 0
         ORDER BY views DESC, published_at DESC LIMIT ?`
      )
      .all(limit);
  }

  // ---------- версии ----------
  addVersion(projectId, html) {
    this.db.prepare('INSERT INTO versions (project_id, html, created_at) VALUES (?, ?, ?)').run(projectId, html, Date.now());
    this.db
      .prepare(
        `DELETE FROM versions WHERE project_id = ? AND id NOT IN
         (SELECT id FROM versions WHERE project_id = ? ORDER BY id DESC LIMIT ${MAX_VERSIONS})`
      )
      .run(projectId, projectId);
  }

  countVersions(projectId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM versions WHERE project_id = ?').get(projectId).n;
  }

  // Откат: удаляем последнюю версию и возвращаем предыдущую.
  undo(projectId) {
    const rows = this.db.prepare('SELECT id, html FROM versions WHERE project_id = ? ORDER BY id DESC LIMIT 2').all(projectId);
    if (rows.length < 2) return null;
    this.db.prepare('DELETE FROM versions WHERE id = ?').run(rows[0].id);
    this.updateProject(projectId, { html: rows[1].html });
    return rows[1].html;
  }

  // ---------- сообщения ----------
  addMessage(projectId, { role, text, images = null, changed = false, suggestions = null }) {
    const r = this.db
      .prepare('INSERT INTO messages (project_id, role, text, images, changed, suggestions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(
        projectId,
        role,
        text,
        images && images.length ? JSON.stringify(images) : null,
        changed ? 1 : 0,
        suggestions && suggestions.length ? JSON.stringify(suggestions) : null,
        Date.now()
      );
    return Number(r.lastInsertRowid);
  }

  deleteMessage(id) {
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(id);
  }

  firstUserMessage(projectId) {
    const row = this.db.prepare("SELECT text FROM messages WHERE project_id = ? AND role = 'user' ORDER BY id LIMIT 1").get(projectId);
    return row ? row.text : '';
  }

  listMessages(projectId, limit = 60) {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE project_id = ? ORDER BY id DESC LIMIT ?')
      .all(projectId, limit)
      .reverse();
    return rows.map((m) => ({
      id: m.id,
      role: m.role,
      text: m.text,
      images: m.images ? JSON.parse(m.images) : [],
      changed: !!m.changed,
      suggestions: m.suggestions ? JSON.parse(m.suggestions) : [],
      created_at: m.created_at,
    }));
  }

  // ---------- заявки ----------
  addLead(projectId, data) {
    this.db.prepare('INSERT INTO leads (project_id, data, created_at) VALUES (?, ?, ?)').run(projectId, JSON.stringify(data), Date.now());
  }

  listLeads(projectId) {
    return this.db
      .prepare('SELECT id, data, created_at FROM leads WHERE project_id = ? ORDER BY id DESC LIMIT 500')
      .all(projectId)
      .map((l) => ({ id: l.id, data: JSON.parse(l.data), created_at: l.created_at }));
  }

  countLeads(projectId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM leads WHERE project_id = ?').get(projectId).n;
  }

  // ---------- статистика для админа ----------
  stats() {
    const one = (sql, ...a) => this.db.prepare(sql).get(...a);
    const today = this.day();
    return {
      users: one('SELECT COUNT(*) AS n FROM users').n,
      projects: one('SELECT COUNT(*) AS n FROM projects').n,
      published: one('SELECT COUNT(*) AS n FROM projects WHERE published_at IS NOT NULL').n,
      leads: one('SELECT COUNT(*) AS n FROM leads').n,
      pro_users: one("SELECT COUNT(*) AS n FROM users WHERE plan = 'pro'").n,
      generations_today: one('SELECT COUNT(*) AS n FROM usage WHERE day = ?', today).n,
      spend_today_usd: Number(one('SELECT COALESCE(SUM(cost_usd), 0) AS s FROM usage WHERE day = ?', today).s.toFixed(4)),
      spend_total_usd: Number(one('SELECT COALESCE(SUM(cost_usd), 0) AS s FROM usage').s.toFixed(4)),
    };
  }
}
