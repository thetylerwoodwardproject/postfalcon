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

// A multipart POST with upload progress (fetch can't report it), for posts with media. Same
// CSRF / 401 / error handling as api().
export async function apiUpload<T = unknown>(path: string, body: FormData, onProgress?: (percent: number) => void): Promise<T> {
  const token = await getCsrfToken();
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    xhr.withCredentials = true;
    xhr.setRequestHeader('x-csrf-token', token);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && onProgress) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () => reject(new ApiError('Upload failed. Check your connection and try again.', 0));
    xhr.onload = () => {
      if (xhr.status === 401) {
        window.location.href = '/login';
        reject(new ApiError('Signed out', 401));
        return;
      }
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        // not JSON (a proxy's error page): fall through to the status message
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else {
        const error = typeof data.error === 'string' ? data.error : undefined;
        reject(new ApiError((data.message as string) || error || `Upload failed (${xhr.status})`, xhr.status, error));
      }
    };
    xhr.send(body);
  });
}
