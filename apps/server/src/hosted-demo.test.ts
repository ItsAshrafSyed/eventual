import { Hono } from 'hono';
import { afterEach, expect, it } from 'vitest';
import { createHostedDemo } from './hosted-demo.ts';

const origin = 'https://demo.example.com';
const owner = '11111111111111111111111111111111';
const other = 'So11111111111111111111111111111111111111112';
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

function setup(options: { maxSessions?: number; idleMs?: number; now?: () => number } = {}) {
  let created = 0, closed = 0;
  const hosted = createHostedDemo({ origin, ...options, create: async () => {
    created++;
    let phase = 'exit';
    const app = new Hono();
    app.get('/api/status', c => c.json({ mode: 'simulation', executionEnabled: true }));
    app.get('/api/markets', c => c.json({ phase }));
    app.post('/api/demo/fire', async c => { phase = (await c.req.json()).phase; return c.json({ phase }); });
    app.post('/api/auth/challenge', c => c.json({ accepted: true }));
    return { fetch: (request: Request) => app.fetch(request), close: async () => { closed++; } };
  } });
  cleanup.push(hosted.close);
  const request = (path: string, cookie?: string, body?: unknown, requestOrigin = origin) => hosted.app.request(path, { method: body === undefined ? 'GET' : 'POST', headers: { origin: requestOrigin, ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const session = async () => { const response = await request('/api/status'); const cookie = response.headers.get('set-cookie')?.split(';')[0]; if (!cookie) throw new Error('Session cookie missing'); await Promise.resolve(); return cookie; };
  return { hosted, request, session, created: () => created, closed: () => closed };
}

it('keeps healthchecks and parallel bootstrap reads from allocating native sessions', async () => {
  const test = setup();
  expect((await test.request('/health')).status).toBe(200);
  expect(await (await test.request('/api/auth/session')).json()).toEqual({ owner: null });
  expect(test.created()).toBe(0);
  const initial = await test.request('/api/status');
  expect(initial.headers.get('set-cookie')).toContain('HttpOnly');
  expect(initial.headers.get('set-cookie')).toContain('Secure');
  expect(initial.headers.get('set-cookie')).toContain('SameSite=Strict');
  expect(test.created()).toBe(1);
  expect((await test.request('/api/status')).status).toBe(503);
});

it('isolates one visitor’s controls from every other simulation context', async () => {
  const test = setup({ maxSessions: 2 });
  const a = await test.session(), b = await test.session();
  await test.request('/api/demo/fire', a, { phase: 'entry' });
  expect(await (await test.request('/api/markets', a)).json()).toEqual({ phase: 'entry' });
  expect(await (await test.request('/api/markets', b)).json()).toEqual({ phase: 'exit' });
  expect(test.created()).toBe(2);
});

it('binds a session to one owner and rejects cross-origin mutations', async () => {
  const test = setup();
  const cookie = await test.session();
  expect((await test.request('/api/auth/challenge', cookie, { owner })).status).toBe(200);
  expect((await test.request('/api/auth/challenge', cookie, { owner: other })).status).toBe(409);
  expect((await test.request('/api/demo/fire', cookie, { phase: 'entry' }, 'https://untrusted.example')).status).toBe(403);
  expect(await (await test.request('/api/markets', cookie)).json()).toEqual({ phase: 'exit' });
});

it('disposes expired contexts before reusing bounded capacity', async () => {
  let now = 1000;
  const test = setup({ idleMs: 1000, now: () => now });
  const old = await test.session();
  now += 600;
  expect((await test.request('/api/markets', old)).status).toBe(200);
  now += 401;
  expect((await test.request('/api/status')).status).toBe(202);
  expect(test.closed()).toBe(1);
  expect((await test.request('/api/demo/fire', old, { phase: 'entry' })).status).toBe(409);
  expect(test.created()).toBe(2);
});

it('refuses non-HTTPS and ambiguous hosted origins', () => {
  for (const value of ['http://demo.example.com', 'https://demo.example.com/', 'https://user:pass@demo.example.com']) expect(() => createHostedDemo({ origin: value, create: async () => { throw new Error('Never called'); } })).toThrow();
});

it('resets only its own disposable session and frees capacity for a new wallet', async () => {
  const test = setup({ maxSessions: 2 });
  const a = await test.session(), b = await test.session();
  await test.request('/api/auth/challenge', a, { owner });
  expect((await test.request('/api/demo/reset', a, {}, 'https://untrusted.example')).status).toBe(403);
  const reset = await test.request('/api/demo/reset', a, {});
  expect(reset.status).toBe(200);
  expect(reset.headers.getSetCookie().some(value => value.startsWith('eventual_demo_session=') && value.includes('Max-Age=0'))).toBe(true);
  expect(reset.headers.getSetCookie().some(value => value.startsWith('eventual_session=') && value.includes('Max-Age=0'))).toBe(true);
  expect((await test.request('/api/demo/fire', a, { phase: 'entry' })).status).toBe(409);
  expect(await (await test.request('/api/markets', b)).json()).toEqual({ phase: 'exit' });
  const replacement = await test.session();
  expect((await test.request('/api/auth/challenge', replacement, { owner: other })).status).toBe(200);
  expect(test.closed()).toBe(1);
});

it('allows a failed initialization to reset instead of occupying capacity until expiry', async () => {
  const hosted = createHostedDemo({ origin, create: async () => { throw new Error('Unavailable native runtime'); } });
  cleanup.push(hosted.close);
  const initial = await hosted.app.request('/api/status');
  const cookie = initial.headers.getSetCookie()[0]?.split(';')[0];
  if (!cookie) throw new Error('Missing simulation cookie');
  await Promise.resolve();
  const reset = await hosted.app.request('/api/demo/reset', { method: 'POST', headers: { origin, cookie } });
  expect(reset.status).toBe(200);
  expect((await hosted.app.request('/api/status')).status).toBe(202);
});

it('keeps a session open while a challenge body is still arriving', async () => {
  const test = setup();
  const cookie = await test.session();
  let finishBody = () => {};
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    finishBody = () => { controller.enqueue(new TextEncoder().encode(JSON.stringify({ owner }))); controller.close(); };
  } });
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST', headers: { origin, cookie, 'content-type': 'application/json', 'content-length': String(JSON.stringify({ owner }).length) }, body, duplex: 'half',
  };
  const challenge = test.hosted.app.fetch(new Request('https://demo.example.com/api/auth/challenge', init));
  await new Promise(resolve => setImmediate(resolve));
  const reset = await test.request('/api/demo/reset', cookie, {});
  finishBody();
  expect((await challenge).status).toBe(200);
  expect(reset.status).toBe(409);
  expect(test.closed()).toBe(0);
  expect((await test.request('/api/demo/reset', cookie, {})).status).toBe(200);
  expect(test.closed()).toBe(1);
});
