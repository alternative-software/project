// Разбор ответа нейросети: текст для человека, код сайта (целиком или правками), подсказки.

const SUGGEST_RE = /^[ \t*]*ПОДСКАЗКИ[ \t*]*:[ \t]*(.*)$/gm;

function indexOfCI(hay, needle, from = 0) {
  const re = new RegExp(escapeRe(needle), 'gi');
  re.lastIndex = from;
  const m = re.exec(hay);
  return m ? m.index : -1;
}

function lastIndexOfCI(hay, needle, from = 0) {
  const re = new RegExp(escapeRe(needle), 'gi');
  re.lastIndex = from;
  let m;
  let last = -1;
  while ((m = re.exec(hay))) last = m.index;
  return last;
}

function extractSuggestions(text) {
  let last = null;
  for (const m of text.matchAll(SUGGEST_RE)) last = m;
  if (!last) return { rest: text, suggestions: [] };
  const suggestions = last[1]
    .split('|')
    .map((s) => s.replace(/^[\s«"'`*-]+|[\s»"'`*.]+$/g, '').trim())
    .filter((s) => s.length > 0 && s.length <= 80)
    .slice(0, 4);
  return { rest: text.slice(0, last.index) + text.slice(last.index + last[0].length), suggestions };
}

export function parseOutput(raw) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  const result = { reply: '', html: null, edits: null, suggestions: [] };
  let outside = text;

  const fence = /```(html|edit)[^\n]*\n?/i.exec(text);
  if (fence) {
    const kind = fence[1].toLowerCase();
    const bodyStart = fence.index + fence[0].length;
    const before = text.slice(0, fence.index);
    let after = '';
    if (kind === 'html') {
      const endTag = lastIndexOfCI(text, '</html>', bodyStart);
      if (endTag >= 0) {
        result.html = text.slice(bodyStart, endTag + 7).trim();
        after = text.slice(endTag + 7).replace(/^\s*```/, '');
      } else {
        const close = text.indexOf('\n```', bodyStart);
        result.html = (close >= 0 ? text.slice(bodyStart, close) : text.slice(bodyStart)).trim();
        after = close >= 0 ? text.slice(close + 4) : '';
      }
    } else {
      const lastMarker = text.lastIndexOf('>>>>>>> REPLACE');
      const close = text.indexOf('```', lastMarker >= 0 ? lastMarker : bodyStart);
      result.edits = parseEdits(close >= 0 ? text.slice(bodyStart, close) : text.slice(bodyStart));
      after = close >= 0 ? text.slice(close + 3) : '';
    }
    outside = before + '\n' + after;
  } else {
    // Модель могла забыть ``` — ищем документ напрямую.
    let start = indexOfCI(text, '<!doctype html');
    if (start < 0) start = indexOfCI(text, '<html');
    const end = lastIndexOfCI(text, '</html>');
    if (start >= 0 && end > start) {
      result.html = text.slice(start, end + 7).trim();
      outside = text.slice(0, start) + '\n' + text.slice(end + 7);
    }
  }

  const { rest, suggestions } = extractSuggestions(outside);
  result.suggestions = suggestions;
  result.reply = cleanReply(rest);
  return result;
}

function cleanReply(s) {
  return s
    .replace(/```[a-z]*\n?/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 2000);
}

// Формат правок:
// <<<<<<< SEARCH
// старое
// =======
// новое
// >>>>>>> REPLACE
export function parseEdits(body) {
  const lines = String(body).replace(/\r\n/g, '\n').split('\n');
  const edits = [];
  let state = 'idle';
  let search = [];
  let replace = [];
  for (const line of lines) {
    const t = line.trimEnd();
    if (state === 'idle') {
      if (/^<{5,9} ?SEARCH$/.test(t.trim())) {
        state = 'search';
        search = [];
        replace = [];
      }
    } else if (state === 'search') {
      if (/^={5,9}$/.test(t.trim())) state = 'replace';
      else search.push(line);
    } else if (state === 'replace') {
      if (/^>{5,9} ?REPLACE$/.test(t.trim())) {
        edits.push({ search: search.join('\n'), replace: replace.join('\n') });
        state = 'idle';
      } else replace.push(line);
    }
  }
  return edits;
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Применяет правки по очереди. Сначала точное совпадение, потом — с гибкими пробелами.
export function applyEdits(html, edits) {
  let out = String(html);
  const failed = [];
  edits.forEach((e, i) => {
    const search = e.search;
    if (!search.trim()) {
      failed.push(i);
      return;
    }
    const idx = out.indexOf(search);
    if (idx >= 0) {
      out = out.slice(0, idx) + e.replace + out.slice(idx + search.length);
      return;
    }
    // Пробелы и переносы — любые; на границе тегов («>…<») пробел может и вовсе отсутствовать.
    const pattern = search
      .trim()
      .split(/\s+/)
      .map(escapeRe)
      .join('\\s+')
      .replace(/>\\s\+/g, '>\\s*')
      .replace(/\\s\+</g, '\\s*<');
    const m = new RegExp(pattern).exec(out);
    if (m) {
      out = out.slice(0, m.index) + e.replace.trim() + out.slice(m.index + m[0].length);
      return;
    }
    failed.push(i);
  });
  return { html: out, failed };
}

export function looksLikeHtml(html) {
  return typeof html === 'string' && html.length > 40 && /<(body|html|div|main|section)[\s>]/i.test(html);
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ', '&laquo;': '«', '&raquo;': '»', '&mdash;': '—', '&ndash;': '–' };

export function decodeEntities(s) {
  return String(s).replace(/&(amp|lt|gt|quot|#39|nbsp|laquo|raquo|mdash|ndash);/g, (m) => ENTITIES[m] || m);
}

export function extractTitle(html) {
  const m = /<title[^>]*>([\s\S]{1,200}?)<\/title>/i.exec(html || '');
  if (!m) return null;
  const t = decodeEntities(m[1].replace(/\s+/g, ' ').trim());
  return t ? t.slice(0, 80) : null;
}

export function extractDescription(html) {
  const m = /<meta\s+name=["']description["']\s+content=["']([^"']{1,300})["']/i.exec(html || '');
  return m ? decodeEntities(m[1].trim()) : '';
}

// Видимый текст сайта — дешёвый контекст для плана заработка.
export function textSummary(html, limit = 2500) {
  return decodeEntities(
    String(html || '')
      .replace(/<(script|style|svg)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  ).slice(0, limit);
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// JSON внутри <script> без риска закрыть тег.
export function safeJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
