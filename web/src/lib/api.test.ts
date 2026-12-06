import { describe, it, expect, vi, afterEach } from 'vitest';
import { api } from '@/lib/api';

afterEach(() => vi.unstubAllGlobals());

function respond(status: number, body?: unknown) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('api()', () => {
  it('sends the CSRF token on writes, not on reads', async () => {
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => (url === '/api/csrf-token' ? respond(200, { csrfToken: 'tok' }) : respond(200, { ok: 1 })));
    vi.stubGlobal('fetch', fetchMock);

    await api('/api/thing');
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get('x-csrf-token')).toBeNull();

    await api('/api/thing', { method: 'POST', json: { a: 1 } });
    const post = fetchMock.mock.calls.find(([u, o]) => u === '/api/thing' && o?.method === 'POST')!;
    const headers = new Headers(post[1]?.headers);
    expect(headers.get('x-csrf-token')).toBe('tok');
    expect(headers.get('content-type')).toBe('application/json');
    expect(post[1]?.body).toBe('{"a":1}');
  });

  it('returns null for 204 and throws the server message on errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => respond(204)));
    expect(await api('/api/x')).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => respond(409, { error: 'post_not_editable', message: 'Already posted' })));
    await expect(api('/api/x')).rejects.toMatchObject({ message: 'Already posted', status: 409, code: 'post_not_editable' });

    vi.stubGlobal('fetch', vi.fn(async () => respond(400, { error: 'validation_failed', details: { fieldErrors: { url: ['Invalid url'] } } })));
    await expect(api('/api/x')).rejects.toThrow('url: Invalid url');
  });
});
