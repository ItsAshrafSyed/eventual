import { randomBytes } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { ownerSchema } from './security.ts';

export type HostedDemoInstance = { fetch(request: Request): Response | Promise<Response>; close(): Promise<void> };
type Session = {
  lastSeenAt: number;
  owner: string | null;
  inFlight: number;
  state: { kind: 'starting' } | { kind: 'ready'; demo: HostedDemoInstance } | { kind: 'failed' };
  pending: Promise<void>;
  closing: Promise<void> | null;
};

export function createHostedDemo({ origin, create, maxSessions = 1, idleMs = 15 * 60_000, now = Date.now }: {
  origin: string;
  create(): Promise<HostedDemoInstance>;
  maxSessions?: number;
  idleMs?: number;
  now?: () => number;
}) {
  if (new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin) throw new Error('Hosted demo requires an exact HTTPS origin');
  if (!Number.isSafeInteger(maxSessions) || maxSessions < 1 || maxSessions > 2 || idleMs < 1000) throw new Error('Invalid hosted demo limits');
  const sessions = new Map<string, Session>();
  const app = new Hono();
  const pendingStatus = () => ({ mode: 'simulation', localNativeSimulation: true, hostedNativeSimulation: true, simulationSessionReady: false, executionEnabled: false, rpcConfigured: false, ownerOperationsConfigured: false, ownerSubmissionEnabled: false, accountReservationConfigured: false, checks: [], collectors: { jupiter: { status: 'connecting', error: null, lastSuccessAt: null }, phoenix: { status: 'connecting', error: null, lastSuccessAt: null } }, resetNotice: 'Temporary native simulation. Resets after inactivity or server restart.' });
  async function dispose(id: string, session: Session) {
    session.closing ??= (async () => {
      await session.pending;
      if (session.state.kind === 'ready') await session.state.demo.close();
      sessions.delete(id);
    })();
    await session.closing;
  }
  async function sweep() {
    for (const [id, session] of sessions) if (!session.inFlight && now() - session.lastSeenAt >= idleMs) await dispose(id, session);
  }
  const timer = setInterval(() => { void sweep(); }, 30_000);
  timer.unref();
  app.use('*', bodyLimit({ maxSize: 64 * 1024, onError: c => c.json({ error: 'Request body exceeds 64KB' }, 413) }));
  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method) && c.req.header('origin') !== origin) return c.json({ error: 'Origin does not match this simulation' }, 403);
    await next();
  });
  app.get('/health', c => c.json({ mode: 'simulation', healthy: true }));
  app.all('/api/*', async c => {
    await sweep();
    let id = getCookie(c, 'eventual_demo_session');
    let session = id ? sessions.get(id) : undefined;
    if (!session && c.req.method === 'GET' && c.req.path === '/api/status') {
      if (sessions.size >= maxSessions) {
        c.header('Retry-After', '30');
        return c.json({ error: 'The native demo is in use. Try again after the current session ends.' }, 503);
      }
      id = randomBytes(32).toString('hex');
      session = { lastSeenAt: now(), owner: null, inFlight: 0, state: { kind: 'starting' }, pending: Promise.resolve(), closing: null };
      const created = session;
      sessions.set(id, created);
      created.pending = create().then(demo => { created.state = { kind: 'ready', demo }; }).catch(() => { created.state = { kind: 'failed' }; });
      setCookie(c, 'eventual_demo_session', id, { httpOnly: true, secure: true, sameSite: 'Strict', path: '/', maxAge: 3600 });
    }
    if (!session) {
      if (c.req.method === 'GET' && c.req.path === '/api/auth/session') return c.json({ owner: null });
      if (c.req.method === 'GET' && ['/api/markets', '/api/phoenix/markets'].includes(c.req.path)) return c.json({ markets: [], error: null });
      return c.json({ error: 'This temporary demo session expired. Reload to start again.' }, 409);
    }
    if (session.closing) return c.json({ error: 'This temporary simulation is closing. Reload to start again.' }, 409);
    if (c.req.method === 'POST' && c.req.path === '/api/demo/reset') {
      if (!id || session.inFlight) return c.json({ error: 'Wait for the current simulation request to finish, then reset.' }, 409);
      await dispose(id, session);
      for (const name of ['eventual_demo_session', 'eventual_session']) deleteCookie(c, name, { path: '/', secure: true, sameSite: 'Strict' });
      return c.json({ reset: true, mode: 'simulation' });
    }
    if (session.state.kind === 'failed') return c.json({ error: 'Native simulation could not start. No transaction was submitted.' }, 503);
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) session.lastSeenAt = now();
    if (session.state.kind === 'starting') {
      if (c.req.method === 'GET' && c.req.path === '/api/status') return c.json(pendingStatus(), 202);
      if (c.req.method === 'GET' && c.req.path === '/api/auth/session') return c.json({ owner: null });
      if (c.req.method === 'GET' && ['/api/markets', '/api/phoenix/markets'].includes(c.req.path)) return c.json({ markets: [], error: null });
      return c.json({ error: 'Preparing the native simulation. Try again shortly.' }, 503);
    }
    session.inFlight++;
    try {
      if (c.req.method === 'POST' && c.req.path === '/api/auth/challenge') {
        const body: unknown = await c.req.raw.clone().json().catch(() => null);
        const parsed = ownerSchema.safeParse(body && typeof body === 'object' && 'owner' in body ? body.owner : null);
        if (!parsed.success) return c.json({ error: 'Invalid simulation owner' }, 400);
        if (session.owner && session.owner !== parsed.data) return c.json({ error: 'This temporary simulation belongs to another wallet. Start a new session to switch.' }, 409);
        session.owner = parsed.data;
      }
      const response = await session.state.demo.fetch(c.req.raw);
      if (c.req.path === '/api/status' && response.ok) {
        const body: unknown = await response.json();
        if (!body || typeof body !== 'object') throw new Error('Invalid native status');
        return c.json({ ...body, hostedNativeSimulation: true, simulationSessionReady: true, resetNotice: 'Temporary native simulation. Resets after inactivity or server restart.' });
      }
      return response;
    } finally { session.inFlight--; }
  });
  return { app, close: async () => { clearInterval(timer); for (const [id, session] of sessions) await dispose(id, session); } };
}
