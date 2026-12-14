import { clearGoogleAccessToken, getGoogleAccessToken } from './googleAuth.ts';

let inMemoryToken: string | null = null;

export function setInMemoryAuthToken(token: string | null) {
  inMemoryToken = token;
}

export function getInMemoryAuthToken(): string | null {
  return inMemoryToken;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T = unknown>(
  path: string,
  options: RequestInit & { json?: unknown } = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  headers.set('X-Requested-With', 'SIPUS-Client');
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  const googleToken = getGoogleAccessToken();
  if (googleToken) {
    headers.set('X-Google-Access-Token', googleToken);
  }
  let body = options.body;
  if (options.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(options.json);
  }

  const normalizedPath = path.startsWith('/api') ? path : `/api${path}`;
  const res = await fetch(normalizedPath, {
    ...options,
    headers,
    body,
    credentials: 'include',
  });

  if (res.status === 401 && normalizedPath.startsWith('/api/sheets')) {
    clearGoogleAccessToken();
  }

  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text || 'Respons server tidak valid.' };
  }

  if (!res.ok) {
    const errMsg =
      (data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : null) || `Permintaan gagal (HTTP ${res.status})`;
    throw new ApiError(errMsg, res.status);
  }

  const method = (options.method || 'GET').toUpperCase();
  if (
    typeof window !== 'undefined' &&
    ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) &&
    !normalizedPath.startsWith('/api/auth') &&
    !normalizedPath.startsWith('/api/sheets') &&
    !normalizedPath.startsWith('/api/users') &&
    normalizedPath !== '/api/reports/audit-export'
  ) {
    window.dispatchEvent(new CustomEvent('sipus:mutation-completed', { detail: data }));
  }

  return data as T;
}
