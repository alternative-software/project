// Агент Шарита: думает над брифом, пишет файлы сайта, открывает его в браузере, смотрит
// на скриншоты и исправляет, пока не будет не стыдно показать. Всё — потоком в интерфейс.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTextFile, normalizePath, isAssetPath, diffStat, FileError, isHtml } from './files.js';
import { formatReport } from './qa.js';
import { AIError, isApiError, mapError, summarizeUsage, addUsage, requestBase } from './ai.js';
import { photosToolResult } from './photos.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const AGENT_SYSTEM = fs.readFileSync(path.join(here, 'prompts/agent.md'), 'utf8');

const MAX_TOKENS = 64000;
const MAX_CHECKS = 4;
const MAX_AUTO_ROUNDS = 2;
const INLINE_LIMIT = 60_000; // столько текста файлов кладём в запрос сразу, остальное — через read_file
const READ_LIMIT = 150_000;

// ---------- инструменты ----------
const TOOL_DEFS = {
  write_file: {
    name: 'write_file',
    description:
      'Создать файл или полностью переписать его. Для небольших изменений в существующем файле используй edit_file. Текстовые файлы: html, css, js, svg, json, md, txt, xml, webmanifest.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Путь от корня сайта: index.html, styles.css, script.js, about.html, favicon.svg, DESIGN.md' },
        content: { type: 'string', description: 'Полное содержимое файла' },
      },
      required: ['path', 'content'],
    },
  },
  edit_file: {
    name: 'edit_file',
    description:
      'Заменить фрагмент текста в существующем файле. old_string должен встречаться в файле ровно один раз и совпадать посимвольно, с пробелами и переносами — бери его с запасом контекста. Чтобы заменить все вхождения, передай replace_all: true.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_string: { type: 'string', description: 'Точный фрагмент, который нужно заменить' },
        new_string: { type: 'string', description: 'Чем заменить' },
        replace_all: { type: 'boolean', description: 'Заменить все вхождения' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  read_file: {
    name: 'read_file',
    description: 'Прочитать текстовый файл проекта целиком.',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  delete_file: {
    name: 'delete_file',
    description: 'Удалить файл проекта.',
    input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  check_site: {
    name: 'check_site',
    description:
      'Открыть сайт в браузере Chromium на компьютере (1440px) и телефоне (390px). Возвращает отчёт: прокрутка вбок, контраст, шрифты без кириллицы, битые ссылки и картинки, ошибки скриптов, мелкий текст, маленькие кнопки, невидимые блоки. И скриншоты страницы page: первый экран на компьютере, всю страницу на компьютере (уменьшено вдвое) и на телефоне. Остальные страницы проверяются без скриншотов.',
    input_schema: {
      type: 'object',
      properties: {
        page: { type: 'string', description: 'Страница для скриншотов, по умолчанию index.html' },
        screenshots: { type: 'string', enum: ['both', 'desktop', 'mobile', 'none'], description: 'Какие скриншоты нужны, по умолчанию both' },
      },
    },
  },
  find_photos: {
    name: 'find_photos',
    description:
      'Найти фотографии для сайта на фотостоке. Возвращает адреса и маленькие превью, чтобы выбрать подходящие. Пиши запрос по-английски, конкретно: «barber shaving client close-up», а не «барбершоп».',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Что должно быть на фото, по-английски' },
        orientation: { type: 'string', enum: ['landscape', 'portrait', 'square'] },
      },
      required: ['query'],
    },
  },
};

export function toolsFor({ photos }) {
  const names = ['write_file', 'edit_file', 'read_file', 'delete_file', 'check_site'];
  if (photos) names.push('find_photos');
  // Запрос идёт потоком, поэтому пусть и большие параметры (содержимое файлов) приходят сразу, по мере генерации.
  return names.map((n) => ({ ...TOOL_DEFS[n], eager_input_streaming: true }));
}

// Схемы в API не проверяются при потоковой выдаче параметров — проверяем сами.
export function validateInput(name, input) {
  const str = (v) => typeof v === 'string';
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'Параметры должны быть объектом';
  switch (name) {
    case 'write_file':
      if (!str(input.path) || !str(input.content)) return 'Нужны строковые параметры path и content';
      return null;
    case 'edit_file':
      if (!str(input.path) || !str(input.old_string) || !str(input.new_string)) return 'Нужны строковые параметры path, old_string и new_string';
      if (input.replace_all != null && typeof input.replace_all !== 'boolean') return 'replace_all должен быть true или false';
      return null;
    case 'read_file':
    case 'delete_file':
      return str(input.path) ? null : 'Нужен строковый параметр path';
    case 'check_site':
      if (input.page != null && !str(input.page)) return 'page должен быть строкой';
      if (input.screenshots != null && !['both', 'desktop', 'mobile', 'none'].includes(input.screenshots)) return 'screenshots: both, desktop, mobile или none';
      return null;
    case 'find_photos':
      if (!str(input.query) || !input.query.trim()) return 'Нужен параметр query';
      if (input.orientation != null && !['landscape', 'portrait', 'square'].includes(input.orientation)) return 'orientation: landscape, portrait или square';
      return null;
    default:
      return `Нет инструмента ${name}`;
  }
}

// ---------- разбор параметров, которые приходят кусками ----------
// Достаёт строковое поле из ещё не законченного JSON по мере поступления — чтобы показывать код, пока он пишется.
export class JsonStringStreamer {
  constructor(field) {
    this.re = new RegExp(`"${field}"\\s*:\\s*"`);
    this.buf = '';
    this.pos = -1;
    this.done = false;
  }

  push(chunk) {
    this.buf += chunk;
    if (this.done) return '';
    if (this.pos < 0) {
      const m = this.re.exec(this.buf);
      if (!m) return '';
      this.pos = m.index + m[0].length;
    }
    const s = this.buf;
    let i = this.pos;
    let out = '';
    while (i < s.length) {
      const c = s[i];
      if (c === '"') {
        this.done = true;
        i++;
        break;
      }
      if (c === '\\') {
        if (i + 1 >= s.length) break; // экранирование ещё не дошло целиком
        const e = s[i + 1];
        if (e === 'u') {
          if (i + 6 > s.length) break;
          out += String.fromCharCode(parseInt(s.slice(i + 2, i + 6), 16));
          i += 6;
          continue;
        }
        out += { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' }[e] ?? e;
        i += 2;
        continue;
      }
      out += c;
      i++;
    }
    this.pos = i;
    return out;
  }
}

export function extractStringField(json, field) {
  const m = new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(json);
  if (!m) return null;
  try {
    return JSON.parse(`"${m[1]}"`);
  } catch {
    return null;
  }
}

// После переключения модели посреди ответа API просит вернуть историю без «отменённой» части:
// до последнего блока fallback оставляем только текст и сам блок fallback.
export function sanitizeAssistantContent(content) {
  let boundary = -1;
  content.forEach((b, i) => {
    if (b.type === 'fallback') boundary = i;
  });
  if (boundary < 0) return { content, dropped: [] };
  const dropped = [];
  const out = content.filter((b, i) => {
    if (i >= boundary) return true;
    if (b.type === 'text') return true;
    if (b.type === 'tool_use') dropped.push(b.id);
    return false;
  });
  return { content: out, dropped };
}

// ---------- контекст запроса ----------
const kb = (n) => (n < 1024 ? `${n} Б` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} КБ`);

export function buildHistory(messages, limit = 10) {
  const out = [];
  for (const m of messages.slice(-limit)) {
    const text = String(m.text || '').trim();
    if (!text || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const last = out[out.length - 1];
    if (last && last.role === m.role) last.content += `\n\n${text}`;
    else out.push({ role: m.role, content: text });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  while (out.length && out[out.length - 1].role !== 'assistant') out.pop();
  return out;
}

export function buildUserTurn({ files, assets, texts, request, attachments = [], images = [], photos, today }) {
  const hasSite = files.some((f) => isHtml(f.path));
  const lines = [];
  lines.push(`Сегодня ${today}. ${hasSite ? 'Это правка существующего сайта.' : 'Сайта ещё нет — это новый сайт.'}`);
  if (files.length) {
    lines.push('', 'Файлы проекта:');
    for (const f of files) {
      if (f.text) lines.push(`- ${f.path} (${kb(f.size)})`);
      else {
        const m = f.meta || {};
        lines.push(`- ${f.path} (картинка${m.width ? ` ${m.width}×${m.height}` : ''}, ${kb(f.size)}${m.original ? `, исходное имя «${m.original}»` : ''})`);
      }
    }
  }
  lines.push(
    '',
    photos
      ? 'Фото со стока можно найти инструментом find_photos.'
      : 'Фотостока нет: используй картинки из assets/, а где фото нет — SVG-иллюстрации, типографику и CSS.'
  );
  if (attachments.length) {
    lines.push('', `К этому сообщению человек приложил картинки — они уже лежат в проекте: ${attachments.map((a) => `${a.path}${a.width ? ` (${a.width}×${a.height})` : ''}`).join(', ')}. Если это фото для сайта — ставь их; если это пример или скриншот — используй как ориентир.`);
  }
  const shown = Object.entries(texts);
  if (shown.length) {
    lines.push('', '<files>');
    for (const [p, c] of shown) lines.push(`<file path="${p}">\n${c}\n</file>`);
    lines.push('</files>');
    const hidden = files.filter((f) => f.text && !Object.hasOwn(texts, f.path));
    if (hidden.length) lines.push(`Остальные файлы (${hidden.map((f) => f.path).join(', ')}) читай через read_file, если нужны.`);
  }
  lines.push('', '<request>', request, '</request>');
  const content = [];
  for (const img of images) content.push({ type: 'image', source: { type: 'base64', media_type: img.mime, data: img.data.toString('base64') } });
  content.push({ type: 'text', text: lines.join('\n') });
  return { role: 'user', content };
}

// Какие файлы показать сразу: всё, если проект небольшой, иначе самое важное.
export function pickInlineTexts(files, read) {
  const textFiles = files.filter((f) => f.text);
  const total = textFiles.reduce((s, f) => s + f.size, 0);
  const chosen = total <= INLINE_LIMIT ? textFiles.map((f) => f.path) : ['DESIGN.md', 'index.html', 'styles.css'].filter((p) => textFiles.some((f) => f.path === p));
  const out = {};
  for (const p of chosen) {
    const c = read(p);
    if (c != null) out[p] = c;
  }
  return out;
}

function countOccurrences(hay, needle) {
  let n = 0;
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
  return n;
}

// Если фрагмент не нашёлся, покажем агенту, где в файле похожее место, — чтобы не тратить ход на чтение.
function nearMiss(content, oldString) {
  const lines = content.split('\n');
  const show = (first, last, note = '') => {
    const from = Math.max(0, first - 2);
    const to = Math.min(lines.length, last + 3, from + 14);
    return `\n${note}Похожее место (строки ${from + 1}–${to}):\n${lines.slice(from, to).join('\n')}`;
  };
  // Чаще всего фрагмент отличается только пробелами или переносами: ищем без них.
  const squeeze = (s) => s.replace(/\s+/g, '');
  const needle = squeeze(oldString);
  if (needle.length >= 4) {
    let flat = '';
    const lineOf = [];
    lines.forEach((l, i) => {
      const s = squeeze(l);
      flat += s;
      for (let k = 0; k < s.length; k++) lineOf.push(i);
    });
    const at = flat.indexOf(needle);
    if (at >= 0) return show(lineOf[at], lineOf[at + needle.length - 1], 'Отличие только в пробелах или переносах строк. ');
  }
  // Иначе — самая длинная строка фрагмента, которая встречается в файле ровно один раз.
  const wanted = [...new Set(oldString.split('\n').map((l) => l.trim()).filter((l) => l.length >= 8))].sort((a, b) => b.length - a.length);
  for (const w of wanted) {
    const hits = lines.reduce((acc, l, i) => (l.includes(w) ? [...acc, i] : acc), []);
    if (hits.length === 1) return show(hits[0], hits[0]);
  }
  return '';
}

function formatDate(d) {
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}

// ---------- сам агент ----------
export function createAgent({ client, qa, photos = null, log = () => {} }) {
  const tools = toolsFor({ photos });

  async function run({ ws, request, attachments = [], images = [], history = [], model, effort = 'high', onEvent = () => {}, signal, maxTurns = 24 }) {
    const emit = (e) => {
      try {
        onEvent(e);
      } catch (err) {
        log('onEvent', err);
      }
    };
    const files = ws.list();
    const userTurn = buildUserTurn({
      files,
      texts: pickInlineTexts(files, ws.read),
      request,
      attachments,
      images,
      photos: !!photos,
      today: formatDate(new Date()),
    });
    const messages = [...buildHistory(history), userTurn];
    const steps = [];
    const changed = new Set();
    const state = { seq: 0, changeSeq: 0, checkSeq: 0, checks: 0, autoRounds: 0, lastQa: null, thumb: null };
    let usage = null;
    let lastText = '';
    let turns = 0;

    const aborted = () => signal?.aborted;

    async function runCheck(id, { page = 'index.html', screenshots = 'both', auto = false }) {
      emit({ type: 'check_start', id, auto });
      const r = await qa.check(ws.site(), { page, screenshots, thumb: true });
      state.checks++;
      state.checkSeq = ++state.seq;
      state.lastQa = r;
      if (r.thumb) state.thumb = r.thumb;
      const brief = r.issues.slice(0, 40).map(({ severity, code, page: pg, viewports, message, selector, locator }) => ({ severity, code, page: pg, viewports, message, selector, locator }));
      emit({ type: 'check_result', id, auto, counts: r.counts, issues: brief, ms: r.ms, browser: r.browser });
      steps.push({ kind: 'check', auto, counts: r.counts, browser: r.browser });
      return r;
    }

    async function execute(tu, input) {
      const ok = (text, extra = {}) => ({ result: { type: 'tool_result', tool_use_id: tu.id, content: text }, extra });
      switch (tu.name) {
        case 'write_file': {
          const { path: p, size } = checkTextFile(input.path, input.content);
          const before = ws.read(p);
          ws.write(p, input.content);
          changed.add(p);
          state.changeSeq = ++state.seq;
          const st = diffStat(before ?? '', input.content);
          steps.push({ kind: 'write', path: p, added: st.added, removed: st.removed, created: before == null });
          emit({ type: 'tool_done', id: tu.id, name: tu.name, path: p, ok: true, added: st.added, removed: st.removed, size, created: before == null });
          return ok(`${before == null ? 'Создан' : 'Перезаписан'} ${p}: ${kb(size)}.`);
        }
        case 'edit_file': {
          const p = normalizePath(input.path);
          const before = ws.read(p);
          if (before == null) throw new FileError(isAssetPath(p) ? `${p} — картинка, её нельзя править текстом` : `Файла ${p} нет. Создай его через write_file`);
          if (!input.old_string) throw new FileError('old_string пустой — укажи, что заменить');
          if (input.old_string === input.new_string) throw new FileError('old_string и new_string совпадают — нечего менять');
          const n = countOccurrences(before, input.old_string);
          if (n === 0) throw new FileError(`Фрагмент не найден в ${p}. Скопируй его из файла точно, с пробелами и переносами.${nearMiss(before, input.old_string)}`);
          if (n > 1 && !input.replace_all) throw new FileError(`Фрагмент встречается в ${p} ${n} раз(а). Добавь контекста, чтобы он был единственным, или передай replace_all: true`);
          const after = input.replace_all ? before.split(input.old_string).join(input.new_string) : before.replace(input.old_string, () => input.new_string);
          checkTextFile(p, after);
          ws.write(p, after);
          changed.add(p);
          state.changeSeq = ++state.seq;
          const st = diffStat(before, after);
          steps.push({ kind: 'edit', path: p, added: st.added, removed: st.removed });
          emit({ type: 'tool_done', id: tu.id, name: tu.name, path: p, ok: true, added: st.added, removed: st.removed });
          return ok(`Готово: ${p}, замен ${input.replace_all ? n : 1}.`);
        }
        case 'read_file': {
          const p = normalizePath(input.path);
          const c = ws.read(p);
          if (c == null) {
            const exists = ws.list().find((f) => f.path === p);
            if (exists) throw new FileError(`${p} — картинка ${exists.meta?.width ? `${exists.meta.width}×${exists.meta.height}` : ''}, её нельзя прочитать как текст. Ставь на сайт по этому пути`);
            throw new FileError(`Файла ${p} нет. Есть: ${ws.list().map((f) => f.path).join(', ') || 'ничего'}`);
          }
          steps.push({ kind: 'read', path: p });
          emit({ type: 'tool_done', id: tu.id, name: tu.name, path: p, ok: true });
          return ok(c.length > READ_LIMIT ? `${c.slice(0, READ_LIMIT)}\n…(файл обрезан: показаны первые ${READ_LIMIT} символов)` : c || '(файл пустой)');
        }
        case 'delete_file': {
          const p = normalizePath(input.path);
          if (p === 'index.html') throw new FileError('Главную страницу удалять нельзя — перепиши её через write_file');
          if (!ws.remove(p)) throw new FileError(`Файла ${p} нет`);
          changed.add(p);
          state.changeSeq = ++state.seq;
          steps.push({ kind: 'delete', path: p });
          emit({ type: 'tool_done', id: tu.id, name: tu.name, path: p, ok: true });
          return ok(`Удалён ${p}.`);
        }
        case 'check_site': {
          if (state.checks >= MAX_CHECKS) throw new FileError('Лимит проверок на этот запрос исчерпан. Заверши работу и коротко ответь человеку');
          const page = input.page ? normalizePath(input.page) : 'index.html';
          const r = await runCheck(tu.id, { page, screenshots: input.screenshots || 'both' });
          const content = [{ type: 'text', text: formatReport(r) }];
          for (const s of r.screenshots) {
            content.push({ type: 'text', text: `${s.label}:` });
            content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: s.data.toString('base64') } });
          }
          return ok(content);
        }
        case 'find_photos': {
          emit({ type: 'status', text: `Ищу фото: ${input.query}` });
          const list = await photos.search(input.query.trim(), { orientation: input.orientation, count: 8 });
          steps.push({ kind: 'photos', query: input.query, count: list.length });
          emit({ type: 'tool_done', id: tu.id, name: tu.name, ok: true, count: list.length, query: input.query });
          return ok(photosToolResult(photos.provider, input.query, list));
        }
        default:
          throw new FileError(`Нет инструмента ${tu.name}`);
      }
    }

    async function callModel() {
      for (let attempt = 0; ; attempt++) {
        const blocks = new Map();
        try {
          const stream = client.beta.messages.stream(
            {
              ...requestBase(model),
              max_tokens: MAX_TOKENS,
              thinking: { type: 'adaptive', display: 'summarized' },
              output_config: { effort },
              cache_control: { type: 'ephemeral' },
              system: [{ type: 'text', text: AGENT_SYSTEM, cache_control: { type: 'ephemeral' } }],
              tools,
              messages,
            },
            { signal }
          );
          for await (const ev of stream) {
            if (ev.type === 'content_block_start') {
              const b = ev.content_block;
              if (b.type === 'tool_use') {
                blocks.set(ev.index, { id: b.id, name: b.name, json: '', path: null, streamer: b.name === 'write_file' ? new JsonStringStreamer('content') : null });
                emit({ type: 'tool_start', id: b.id, name: b.name });
              } else if (b.type === 'fallback') {
                emit({ type: 'status', text: 'Продолжаю на другой модели' });
              }
            } else if (ev.type === 'content_block_delta') {
              const d = ev.delta;
              if (d.type === 'text_delta') emit({ type: 'text', text: d.text });
              else if (d.type === 'thinking_delta') emit({ type: 'thinking', text: d.thinking });
              else if (d.type === 'input_json_delta') {
                const st = blocks.get(ev.index);
                if (!st) continue;
                st.json += d.partial_json;
                if (st.path == null) {
                  const p = extractStringField(st.json, 'path');
                  if (p != null) {
                    st.path = p;
                    emit({ type: 'tool_path', id: st.id, path: p });
                  }
                }
                if (st.streamer) {
                  const t = st.streamer.push(d.partial_json);
                  if (t) emit({ type: 'file_delta', id: st.id, text: t });
                }
              }
            } else if (ev.type === 'content_block_stop') {
              // Параметры инструмента пришли целиком; выполнится он после конца ответа.
              const st = blocks.get(ev.index);
              if (st) emit({ type: 'tool_ready', id: st.id });
            }
          }
          const final = await stream.finalMessage();
          const raw = new Map([...blocks.values()].map((b) => [b.id, b.json]));
          return { final, raw };
        } catch (err) {
          // Типизированные ошибки API и отмену пробрасываем; остальное — нечитаемый JSON параметров, повторяем шаг.
          if (isApiError(err) || aborted() || attempt >= 2) throw err;
          log('agent: повтор шага после ошибки разбора', err);
          emit({ type: 'retry' });
        }
      }
    }

    try {
      for (turns = 1; turns <= maxTurns; turns++) {
        if (aborted()) throw new AIError('aborted', 'Остановлено');
        emit({ type: 'turn', n: turns });
        const { final, raw } = await callModel();
        usage = addUsage(usage, summarizeUsage(final, model));
        const { content, dropped } = sanitizeAssistantContent(final.content);
        for (const id of dropped) emit({ type: 'tool_cancel', id });
        messages.push({ role: 'assistant', content });

        if (final.stop_reason === 'refusal') throw new AIError('refusal', 'Шарит не будет это делать. Давай сделаем другой сайт?');

        const text = content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('')
          .trim();
        if (text) {
          lastText = text;
          steps.push({ kind: 'text', text });
        }
        const toolUses = content.filter((b) => b.type === 'tool_use');

        if (final.stop_reason === 'max_tokens') {
          if (!toolUses.length) break;
          // Параметры могли оборваться посередине — такие инструменты не запускаем.
          for (const tu of toolUses) emit({ type: 'tool_done', id: tu.id, name: tu.name, ok: false, error: 'Ответ оборвался' });
          messages.push({
            role: 'user',
            content: toolUses.map((tu) => ({
              type: 'tool_result',
              tool_use_id: tu.id,
              is_error: true,
              content: 'Ответ оборвался на лимите длины, инструмент не выполнен. Пиши короче: большой файл — сначала основа через write_file, потом дополнения через edit_file.',
            })),
          });
          continue;
        }

        if (!toolUses.length) {
          // Агент закончил. Если после последней проверки были правки — проверим сами.
          if (state.changeSeq > state.checkSeq && state.autoRounds < MAX_AUTO_ROUNDS && turns < maxTurns) {
            emit({ type: 'status', text: 'Проверяю сайт после правок' });
            const r = await runCheck(`auto-${turns}`, { screenshots: 'none', auto: true });
            if (r.counts.errors > 0) {
              state.autoRounds++;
              messages.push({
                role: 'user',
                content: [{ type: 'text', text: `Автопроверка после твоих правок:\n${formatReport(r)}\n\nИсправь ошибки. Потом коротко ответь человеку, что получилось.` }],
              });
              continue;
            }
          }
          break;
        }

        const results = [];
        for (const tu of toolUses) {
          if (aborted()) throw new AIError('aborted', 'Остановлено');
          const json = raw.get(tu.id) ?? '';
          let input;
          try {
            input = json.trim() ? JSON.parse(json) : {};
          } catch {
            emit({ type: 'tool_done', id: tu.id, name: tu.name, ok: false, error: 'Параметры не разобрались' });
            results.push({ type: 'tool_result', tool_use_id: tu.id, is_error: true, content: JSON.stringify({ INVALID_JSON: json.slice(0, 4000) }) });
            continue;
          }
          const problem = validateInput(tu.name, input);
          if (problem) {
            emit({ type: 'tool_done', id: tu.id, name: tu.name, ok: false, error: problem });
            results.push({ type: 'tool_result', tool_use_id: tu.id, is_error: true, content: problem });
            continue;
          }
          try {
            const { result } = await execute(tu, input);
            results.push(result);
          } catch (err) {
            if (!(err instanceof FileError)) log(`agent tool ${tu.name}`, err);
            const message = err instanceof FileError ? err.message : `Не получилось: ${String(err.message || err).split('\n')[0]}`;
            steps.push({ kind: 'error', name: tu.name, path: input.path ? String(input.path) : undefined, message });
            emit({ type: 'tool_done', id: tu.id, name: tu.name, path: input.path, ok: false, error: message });
            results.push({ type: 'tool_result', tool_use_id: tu.id, is_error: true, content: message });
          }
        }
        messages.push({ role: 'user', content: results });
      }

      if (turns > maxTurns) lastText = 'Я сделал всё, что успел за один запуск. Напиши «продолжай», и я доделаю.';
      // Итоговая проверка для панели «Проблемы» и обложки проекта, если после последней проверки что-то менялось.
      if (changed.size && state.changeSeq > state.checkSeq && !aborted()) {
        await runCheck('final', { screenshots: 'none', auto: true }).catch((e) => log('final qa', e));
      }
      return { summary: lastText || (changed.size ? 'Готово.' : 'Ничего не менял.'), steps, usage, changed: [...changed], qa: state.lastQa, thumb: state.thumb, turns: Math.min(turns, maxTurns) };
    } catch (err) {
      const mapped = mapError(err);
      mapped.usage = usage;
      mapped.steps = steps;
      mapped.changed = [...changed];
      mapped.partialText = lastText;
      throw mapped;
    }
  }

  return { run, tools };
}
