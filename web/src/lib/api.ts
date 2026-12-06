// The one fetch wrapper for the React app, doing what public/common.js's apiJson() does for
// the server-rendered pages: attach the CSRF token to anything that isn't a GET, send a 401 to
// /login, and turn a 204 into null.

let csrfToken: string | null = null;

export async function getCsrfToken(): Promise<string> {
  if (!csrfToken) {
    const res = await fetch('/api/csrf-token', { credentials: 'same-origin' });
    const data = await res.json();
    csrfToken = data.csrfToken as string;
  }
  return csrfToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Options = Omit<RequestInit, 'body'> & { json?: unknown; body?: BodyInit };

export async function api<T = unknown>(path: string, { json, headers, ...options }: Options = {}): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const h = new Headers(headers);
  if (json !== undefined) h.set('Content-Type', 'application/json');
  if (method !== 'GET' && method !== 'HEAD') h.set('x-csrf-token', await getCsrfToken());

  const res = await fetch(path, {
    ...options,
    method,
    headers: h,
    credentials: 'same-origin',
    body: json !== undefined ? JSON.stringify(json) : options.body,
  });

  if (res.status === 401) {
    window.location.href = '/login';
    throw new ApiError('Signed out', 401);
  }
  if (res.status === 204) return null as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // The routes answer { error, message } or a zod { error, details }.
    const fieldErrors = data.details?.fieldErrors as Record<string, string[]> | undefined;
    const firstField = fieldErrors && Object.entries(fieldErrors).find(([, msgs]) => msgs?.length);
    const message =
      data.message ||
      (firstField ? `${firstField[0]}: ${firstField[1][0]}` : null) ||
      (typeof data.error === 'string' ? data.error : null) ||
      `Request failed (${res.status})`;
    throw new ApiError(message, res.status, typeof data.error === 'string' ? data.error : undefined);
  }
  return data as T;
}

export function errorMessage(err: unknown) {
  return err instanceof Error ? err.message : String(err);
}
