// Демо-режим без ключа Claude: настоящий цикл агента, настоящая проверка в браузере,
// но ответы модели заранее записаны — из готовых сайтов в папке demo-sites/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DIR = path.join(here, '..', 'demo-sites');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function* pieces(text, size) {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}

// Поток в форме SDK: асинхронный итератор событий + finalMessage().
export function fakeStream(turn, { signal, delay = 10, chunk = 180, model = 'demo' } = {}) {
  let n = 0;
  const content = turn.content.map((b) => (b.type === 'tool_use' ? { type: 'tool_use', id: b.id || `toolu_demo_${Date.now().toString(36)}_${n++}`, name: b.name, input: b.input } : b));
  const stopReason = turn.stop_reason || (content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn');
  const final = { id: `msg_demo_${Date.now().toString(36)}`, type: 'message', role: 'assistant', model, content, stop_reason: stopReason, usage: { input_tokens: 0, output_tokens: 0 } };
  const check = () => {
    if (signal?.aborted) throw new Anthropic.APIUserAbortError();
  };
  async function* events() {
    yield { type: 'message_start', message: { ...final, content: [], stop_reason: null } };
    for (const [index, b] of content.entries()) {
      check();
      if (b.type === 'text' || b.type === 'thinking') {
        const key = b.type === 'text' ? 'text' : 'thinking';
        yield { type: 'content_block_start', index, content_block: { type: b.type, [key]: '' } };
        for (const p of pieces(b[key], Math.max(8, Math.floor(chunk / 4)))) {
          if (delay) await sleep(delay);
          check();
          yield { type: 'content_block_delta', index, delta: b.type === 'text' ? { type: 'text_delta', text: p } : { type: 'thinking_delta', thinking: p } };
        }
      } else if (b.type === 'tool_use') {
        yield { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } };
        for (const p of pieces(JSON.stringify(b.input), chunk)) {
          if (delay) await sleep(delay);
          check();
          yield { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: p } };
        }
      } else {
        yield { type: 'content_block_start', index, content_block: b };
      }
      yield { type: 'content_block_stop', index };
    }
    yield { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 0 } };
    yield { type: 'message_stop' };
  }
  const it = events();
  let drained = false;
  return {
    [Symbol.asyncIterator]() {
      return {
        next: async () => {
          const r = await it.next();
          if (r.done) drained = true;
          return r;
        },
      };
    },
    async finalMessage() {
      if (!drained) for await (const _ of { [Symbol.asyncIterator]: () => it });
      return final;
    },
  };
}

// Клиент, который вместо модели отдаёт заранее записанные ходы: script(messages, номер вызова) → { content, stop_reason }.
export function scriptedClient(script, opts = {}) {
  let call = 0;
  return {
    calls: () => call,
    beta: {
      messages: {
        stream(params, reqOpts = {}) {
          const turn = script(params.messages, call++, params);
          return fakeStream(turn, { ...opts, signal: reqOpts.signal });
        },
      },
    },
  };
}

// ---------- готовые демо-сайты ----------
let cache = null;

export function demoSites() {
  if (cache) return cache;
  cache = [];
  if (!fs.existsSync(DEMO_DIR)) return cache;
  for (const id of fs.readdirSync(DEMO_DIR).sort()) {
    const dir = path.join(DEMO_DIR, id);
    const manifestPath = path.join(dir, 'demo.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const files = {};
    for (const name of manifest.files) files[name] = fs.readFileSync(path.join(dir, name), 'utf8');
    cache.push({ id, ...manifest, order: manifest.files, files });
  }
  return cache;
}

export function pickDemo(request) {
  const sites = demoSites();
  if (!sites.length) return null;
  const text = String(request || '').toLowerCase();
  let best = sites[0];
  let bestScore = 0;
  for (const s of sites) {
    const score = (s.keywords || []).filter((k) => text.includes(k)).length;
    if (score > bestScore) {
      best = s;
      bestScore = score;
    }
  }
  return best;
}

const DEMO_EDIT_REPLY =
  'Это демо-режим: я показываю, как работаю, на заранее сделанном сайте, а настоящие правки делает нейросеть. Подключи ключ Claude на сервере (переменная ANTHROPIC_API_KEY) — и я поменяю что угодно: тексты, цвета, разделы, страницы.';

// Сценарий демо: новый сайт — пишем файлы по одному, проверяем в браузере, отвечаем; правка — честно объясняем.
export function demoScript(request, { hasSite }) {
  const site = pickDemo(request);
  return (messages, call) => {
    if (hasSite || !site) return { content: [{ type: 'text', text: DEMO_EDIT_REPLY }] };
    if (call === 0) {
      const content = [{ type: 'thinking', thinking: site.thinking || 'Продумываю бриф: голос, идея, картинка первого экрана, цвета, шрифты и сетка.' }, { type: 'text', text: site.intro }];
      for (const name of site.order) content.push({ type: 'tool_use', name: 'write_file', input: { path: name, content: site.files[name] } });
      return { content };
    }
    if (call === 1) return { content: [{ type: 'text', text: 'Проверяю, как сайт выглядит на компьютере и телефоне.' }, { type: 'tool_use', name: 'check_site', input: {} }] };
    return { content: [{ type: 'text', text: site.summary }] };
  };
}

export function demoClient(request, { hasSite, delay = 8 } = {}) {
  return scriptedClient(demoScript(request, { hasSite }), { delay, chunk: 220 });
}
