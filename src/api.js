// Запросы к серверу Шарита. Заголовок x-sharit защищает от подделки запросов с чужих сайтов.
export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api(method, url, body, { headers = {} } = {}) {
  const opts = { method, headers: { 'x-sharit': '1', ...headers }, credentials: 'same-origin' };
  if (body instanceof Blob || body instanceof ArrayBuffer) opts.body = body;
  else if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, opts);
  } catch {
    throw new ApiError('Нет связи с сервером', 0, 'network');
  }
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json().catch(() => ({})) : await res.text();
  if (!res.ok) throw new ApiError((data && data.error) || 'Что-то пошло не так', res.status, data && data.code);
  return data;
}

export const get = (url) => api('GET', url);
export const post = (url, body) => api('POST', url, body ?? {});
export const put = (url, body) => api('PUT', url, body);
export const patch = (url, body) => api('PATCH', url, body);
export const del = (url) => api('DELETE', url);

export function uploadAsset(projectId, file) {
  return api('POST', `/api/projects/${projectId}/assets`, file, { headers: { 'content-type': file.type, 'x-filename': encodeURIComponent(file.name || 'photo') } });
}
