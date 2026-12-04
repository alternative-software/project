// Мозги Шарита: вызовы Claude (или демо-режим без ключа).
import Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { temkiForPrompt, getTemka } from './temki.js';
import { parseOutput, applyEdits, looksLikeHtml, textSummary } from './protocol.js';
import { demoStudioRaw, demoMoneyPlan, streamText } from './demo.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const STUDIO_SYSTEM = fs
  .readFileSync(path.join(here, 'prompts/studio.md'), 'utf8')
  .replace('{{TEMKI}}', temkiForPrompt());
const MONEY_SYSTEM = fs.readFileSync(path.join(here, 'prompts/money.md'), 'utf8');

// Серверный фолбэк: если классификаторы безопасности модели ложно сработают,
// API сам повторит запрос на рекомендованной модели — без отказа пользователю.
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const FALLBACK_MODELS = new Set(['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5']);

// $ за 1M токенов: [вход, выход, чтение кэша] — для оценки расходов в админке.
const PRICES = {
  'claude-opus-5-5': [4, 20, 0.2],
  'claude-opus-5': [5, 25, 0.5],
  'claude-opus-4-8': [5, 25, 0.5],
  'claude-sonnet-5-5': [2, 10, 0.1],
  'claude-sonnet-5': [2, 10, 0.2],
  'claude-haiku-5-5': [0.1, 0.5, 0.01],
  'claude-fable-5-2': [8, 40, 0.2],
};

export function estimateCost(model, u) {
  const p = PRICES[model] || PRICES['claude-opus-5-5'];
  return (
    ((u.input_tokens || 0) * p[0] +
      (u.cache_creation_input_tokens || 0) * p[0] * 1.25 +
      (u.cache_read_input_tokens || 0) * p[2] +
      (u.output_tokens || 0) * p[1]) /
    1e6
  );
}

// Сводим usage (с учётом попыток фолбэка) в одну строку для учёта расходов.
export function summarizeUsage(message, requestedModel) {
  const usage = message?.usage || {};
  const parts = Array.isArray(usage.iterations) && usage.iterations.length ? usage.iterations : [usage];
  const sum = { model: message?.model || requestedModel, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  for (const it of parts) {
    sum.input += it.input_tokens || 0;
    sum.output += it.output_tokens || 0;
    sum.cacheRead += it.cache_read_input_tokens || 0;
    sum.cacheWrite += it.cache_creation_input_tokens || 0;
    sum.cost += estimateCost(it.model || requestedModel, it);
  }
  return sum;
}

function addUsage(a, b) {
  if (!a) return b;
  if (!b) return a;
  return {
    model: b.model || a.model,
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cost: a.cost + b.cost,
  };
}

// Вход через `ant auth login` (без ключа): SDK сам найдёт профиль — нам нужно только знать, что он есть.
export async function detectSignIn() {
  try {
    const { loadConfig } = await import('@anthropic-ai/sdk/core/credentials');
    return !!(await loadConfig());
  } catch {
    return false;
  }
}

export class AIError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function mapError(err) {
  if (err instanceof AIError) return err;
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError)
    return new AIError('config', 'Нейросеть не подключена: проверь ANTHROPIC_API_KEY на сервере');
  if (err instanceof Anthropic.RateLimitError) return new AIError('busy', 'Шарит сейчас перегружен — попробуй через минуту');
  if (err instanceof Anthropic.BadRequestError) return new AIError('bad_request', 'Запрос не прошёл. Попробуй короче или без картинок');
  if (err instanceof Anthropic.InternalServerError) return new AIError('busy', 'Нейросеть перегружена — попробуй через минуту');
  if (err instanceof Anthropic.APIConnectionError) return new AIError('network', 'Нет связи с нейросетью — попробуй ещё раз');
  if (err instanceof Anthropic.APIError) return new AIError('ai_error', 'Ошибка нейросети — попробуй ещё раз');
  return new AIError('ai_error', 'Что-то пошло не так — попробуй ещё раз');
}

const MONEY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'who_pays', 'price', 'first_week', 'where_to_find', 'dm_script', 'tiktok', 'upsells', 'honest_note'],
  properties: {
    headline: { type: 'string', description: 'Короткий заголовок плана, например «Как поднять 15–30к на этом сайте»' },
    who_pays: { type: 'string' },
    price: {
      type: 'object',
      additionalProperties: false,
      required: ['range', 'comment'],
      properties: { range: { type: 'string' }, comment: { type: 'string' } },
    },
    first_week: { type: 'array', items: { type: 'string' }, description: 'Действия по дням на первую неделю' },
    where_to_find: { type: 'array', items: { type: 'string' } },
    dm_script: { type: 'string', description: 'Готовое сообщение потенциальному клиенту' },
    tiktok: {
      type: 'object',
      additionalProperties: false,
      required: ['hook', 'scenes', 'caption', 'hashtags'],
      properties: {
        hook: { type: 'string' },
        scenes: { type: 'array', items: { type: 'string' } },
        caption: { type: 'string' },
        hashtags: { type: 'array', items: { type: 'string' } },
      },
    },
    upsells: { type: 'array', items: { type: 'string' } },
    honest_note: { type: 'string' },
  },
};

// История чата — только тексты (без старых версий кода), чтобы запросы были дешёвыми.
export function buildHistory(history) {
  const out = [];
  for (const m of history.slice(-16)) {
    const parts = [(m.text || '').trim()];
    if (m.images?.length) parts.push(`[прикреплены картинки: ${m.images.join(', ')}]`);
    if (m.role === 'assistant' && m.changed) parts.push('[сайт обновлён]');
    const text = parts.filter(Boolean).join('\n') || (m.role === 'assistant' ? '[сайт обновлён]' : '…');
    out.push({ role: m.role, content: text });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

export function buildUserTurn(project, userText, images, extra = '') {
  const parts = [];
  for (const img of images) {
    parts.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } });
  }
  let t = project.html ? `<current_site>\n${project.html}\n</current_site>` : '<current_site>Сайта пока нет.</current_site>';
  const temka = getTemka(project.temka);
  if (temka) t += `\n\nВыбранная темка: ${temka.emoji} ${temka.title}.`;
  if (images.length) {
    t += `\n\nПользователь прикрепил картинки, их адреса: ${images.map((i) => i.url).join(', ')}. Если они нужны на сайте — вставляй ровно эти адреса.`;
  }
  t += `\n\nСообщение пользователя:\n${userText}`;
  if (extra) t += `\n\n${extra}`;
  parts.push({ type: 'text', text: t });
  return { role: 'user', content: parts };
}

export function createAI(cfg) {
  const hasCredentials = !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || cfg.signedIn);
  const client = cfg.client || (hasCredentials && !cfg.forceDemo ? new Anthropic() : null);

  function requestBase(model) {
    const base = { model };
    if (FALLBACK_MODELS.has(model)) {
      base.betas = [FALLBACK_BETA];
      base.fallbacks = 'default';
    }
    return base;
  }

  async function streamOnce({ messages, onEvent, model = cfg.model }) {
    const stream = client.beta.messages.stream({
      ...requestBase(model),
      max_tokens: 64000,
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: cfg.effortBuild },
      system: [{ type: 'text', text: STUDIO_SYSTEM, cache_control: { type: 'ephemeral' } }],
      messages,
    });
    for await (const event of stream) {
      if (event.type === 'content_block_delta') {
        if (event.delta.type === 'text_delta') onEvent({ type: 'text', text: event.delta.text });
        else if (event.delta.type === 'thinking_delta') onEvent({ type: 'thinking', text: event.delta.thinking });
      }
    }
    const final = await stream.finalMessage();
    const usage = summarizeUsage(final, model);
    if (final.stop_reason === 'refusal') {
      throw Object.assign(new AIError('refusal', 'Шарит не будет такое делать. Давай придумаем легальную темку?'), { usage });
    }
    const raw = final.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('');
    return { raw, usage, truncated: final.stop_reason === 'max_tokens' };
  }

  async function studioRaw({ messages, project, userText, onEvent, model }) {
    if (!client) {
      const raw = demoStudioRaw(project, userText);
      await streamText(raw, onEvent, { fast: !!cfg.demoFast });
      return { raw, usage: null, truncated: false };
    }
    return streamOnce({ messages, onEvent, model });
  }

  return {
    demo: !client,
    model: client ? cfg.model : 'demo',

    // Один ход в студии: ответ человеку + новый код сайта (если менялся).
    // model — можно передать другую модель (например, подешевле для бесплатных генераций).
    async studio({ project, history, userText, images = [], onEvent, model = cfg.model }) {
      let usage = null;
      try {
        const messages = [...buildHistory(history), buildUserTurn(project, userText, images)];
        const first = await studioRaw({ messages, project, userText, onEvent, model });
        usage = first.usage;
        if (first.truncated) {
          throw new AIError('too_big', 'Ответ получился слишком большим и не влез. Попроси сделать попроще.');
        }
        const parsed = parseOutput(first.raw);
        let html = null;

        if (parsed.html) {
          html = parsed.html;
        } else if (parsed.edits && parsed.edits.length) {
          const applied = project.html ? applyEdits(project.html, parsed.edits) : { failed: [0] };
          if (!applied.failed.length) {
            html = applied.html;
          } else if (client) {
            // Правки не совпали с кодом — просим документ целиком.
            onEvent({ type: 'reset', text: 'Правки не встали — переписываю сайт целиком…' });
            const retryMessages = [
              ...buildHistory(history),
              buildUserTurn(
                project,
                userText,
                images,
                '(Служебно: прошлые правки не применились — фрагменты SEARCH не совпали с кодом. Верни ПОЛНЫЙ обновлённый документ одним блоком ```html.)'
              ),
            ];
            const second = await streamOnce({ messages: retryMessages, onEvent, model });
            usage = addUsage(usage, second.usage);
            const p2 = parseOutput(second.raw);
            if (!p2.html || second.truncated) throw new AIError('edit_failed', 'Не получилось внести правку — попробуй сформулировать иначе');
            html = p2.html;
            parsed.reply = p2.reply || parsed.reply;
            if (p2.suggestions.length) parsed.suggestions = p2.suggestions;
          } else {
            throw new AIError('edit_failed', 'Не получилось внести правку — попробуй сформулировать иначе');
          }
        }

        if (html && !looksLikeHtml(html)) throw new AIError('bad_html', 'Нейросеть вернула что-то не то — попробуй ещё раз');
        const changed = !!html && html !== project.html;
        return {
          reply: parsed.reply || (changed ? 'Готово 🔥' : 'Окей!'),
          suggestions: parsed.suggestions,
          html: changed ? html : null,
          changed,
          usage,
        };
      } catch (err) {
        const mapped = mapError(err);
        mapped.usage = err.usage || usage;
        throw mapped;
      }
    },

    // План заработка на проекте: кто платит, сколько, где искать, сообщение клиенту, сценарий тиктока.
    async money({ project, firstPrompt }) {
      if (!client) return { plan: demoMoneyPlan(project), usage: null };
      const temka = getTemka(project.temka);
      const content = [
        `Название проекта: ${project.title}`,
        temka
          ? `Темка: ${temka.title} (кто платит: ${temka.who}; ориентир цены: ${temka.price})`
          : 'Темка не выбрана — определи сам по содержанию сайта.',
        firstPrompt ? `Что пользователь просил вначале: ${firstPrompt}` : '',
        `Текст сайта: ${textSummary(project.html) || 'сайт ещё пустой'}`,
      ]
        .filter(Boolean)
        .join('\n');
      try {
        const resp = await client.beta.messages.create({
          ...requestBase(cfg.modelMoney),
          max_tokens: 16000,
          thinking: { type: 'adaptive' },
          output_config: { effort: cfg.effortMoney, format: { type: 'json_schema', schema: MONEY_SCHEMA } },
          system: [{ type: 'text', text: MONEY_SYSTEM, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content }],
        });
        const usage = summarizeUsage(resp, cfg.modelMoney);
        if (resp.stop_reason === 'refusal') throw Object.assign(new AIError('refusal', 'Шарит не стал составлять план для этого проекта'), { usage });
        const text = resp.content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('');
        let plan;
        try {
          plan = JSON.parse(text);
        } catch {
          throw Object.assign(new AIError('bad_json', 'План не собрался — попробуй ещё раз'), { usage });
        }
        return { plan, usage };
      } catch (err) {
        const mapped = mapError(err);
        mapped.usage = err.usage || null;
        throw mapped;
      }
    },
  };
}
