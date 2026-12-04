// Подключение к Claude: клиент, серверный фолбэк, учёт расходов и понятные ошибки.
import Anthropic from '@anthropic-ai/sdk';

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

// Сводим usage (с учётом попыток фолбэка) в одну запись для учёта расходов.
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

export function addUsage(a, b) {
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

// Общие поля запроса: модель и, где поддерживается, серверный фолбэк.
export function requestBase(model) {
  const base = { model };
  if (FALLBACK_MODELS.has(model)) {
    base.betas = [FALLBACK_BETA];
    base.fallbacks = 'default';
  }
  return base;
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

export function hasCredentials(signedIn = false) {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || signedIn);
}

export function createClient({ signedIn = false, forceDemo = false } = {}) {
  if (forceDemo || !hasCredentials(signedIn)) return null;
  return new Anthropic({ maxRetries: 2, timeout: 15 * 60 * 1000 });
}

export class AIError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function isApiError(err) {
  return err instanceof Anthropic.APIError || err instanceof Anthropic.APIUserAbortError;
}

export function mapError(err) {
  if (err instanceof AIError) return err;
  if (err instanceof Anthropic.APIUserAbortError || err?.name === 'AbortError') return new AIError('aborted', 'Остановлено');
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError)
    return new AIError('config', 'Нейросеть не подключена: проверь ANTHROPIC_API_KEY на сервере');
  if (err instanceof Anthropic.RateLimitError) return new AIError('busy', 'Шарит сейчас перегружен — попробуй через минуту');
  if (err instanceof Anthropic.BadRequestError) return new AIError('bad_request', 'Запрос не прошёл. Попробуй короче или без картинок');
  if (err instanceof Anthropic.InternalServerError) return new AIError('busy', 'Нейросеть перегружена — попробуй через минуту');
  if (err instanceof Anthropic.APIConnectionError) return new AIError('network', 'Нет связи с нейросетью — попробуй ещё раз');
  if (err instanceof Anthropic.APIError) return new AIError('ai_error', 'Ошибка нейросети — попробуй ещё раз');
  return new AIError('ai_error', 'Что-то пошло не так — попробуй ещё раз');
}
