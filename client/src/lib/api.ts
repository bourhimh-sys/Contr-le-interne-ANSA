export class ApiError extends Error {
  constructor(public status: number, message: string, public details?: any) { super(message); }
}

async function request<T>(method: string, url: string, body?: any): Promise<T> {
  const isForm = body instanceof FormData;
  const res = await fetch('/api' + url, {
    method,
    credentials: 'same-origin',
    headers: body && !isForm ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
  });
  if (res.status === 401 && !url.startsWith('/auth/')) {
    window.dispatchEvent(new Event('cdg:unauthorized'));
  }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('application/json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(res.status, data?.error || `Erreur ${res.status}`, data?.details);
  return data as T;
}

export const api = {
  get: <T = any>(url: string) => request<T>('GET', url),
  post: <T = any>(url: string, body?: any) => request<T>('POST', url, body ?? {}),
  put: <T = any>(url: string, body?: any) => request<T>('PUT', url, body ?? {}),
  del: <T = any>(url: string, body?: any) => request<T>('DELETE', url, body),
};

export function qs(params: Record<string, any>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export function errorText(e: any): string {
  if (e instanceof ApiError && Array.isArray(e.details)) return `${e.message} : ${e.details.map((d: any) => (d.champ ? `${d.champ} — ${d.message}` : d.message ?? d)).join(' ; ')}`;
  return e?.message ?? String(e);
}
