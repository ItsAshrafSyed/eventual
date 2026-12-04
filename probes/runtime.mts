import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { z } from 'zod';

// GETs only. Every request, including detail lookups, shares this serial budget.
const directory = resolve('probes/fixtures');
await mkdir(directory, { recursive: true });
const marketSchema = z.object({
  marketId: z.string(), title: z.string(), status: z.string(), result: z.string().nullable(),
  resolveAt: z.string().nullable(), closeTime: z.number(),
  pricing: z.object({ buyYesPriceUsd: z.number().int(), sellYesPriceUsd: z.number().int(),
    buyNoPriceUsd: z.number().int(), sellNoPriceUsd: z.number().int() }).nullable(),
});
const eventSchema = z.object({ eventId: z.string(), metadata: z.object({ title: z.string() }), markets: z.array(marketSchema) });
const listSchema = z.object({ data: z.array(eventSchema) });
const bookSchema = z.object({ yes: z.array(z.tuple([z.number(), z.number()])), no: z.array(z.tuple([z.number(), z.number()])),
  yes_dollars: z.array(z.tuple([z.string(), z.number()])), no_dollars: z.array(z.tuple([z.string(), z.number()])) });
type Result = { name: string; url: string; status: number | 'BLOCKED'; receivedAt: string; headers?: Record<string,string>; body?: unknown; reason?: string };
const results: Result[] = [];
let nextRequestAt = 0;
async function get(name: string, path: string): Promise<unknown> {
  const wait = nextRequestAt - Date.now();
  if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  nextRequestAt = Date.now() + 2_200;
  const url = `https://api.jup.ag/prediction/v1/${path}`;
  try {
    const response = await fetch(url, { headers: process.env.JUPITER_API_KEY ? { 'x-api-key': process.env.JUPITER_API_KEY } : {}, signal: AbortSignal.timeout(15_000) });
    const body: unknown = await response.json();
    const result: Result = { name, url, receivedAt: new Date().toISOString(), status: response.status,
      headers: Object.fromEntries([...response.headers].filter(([key]) => /^(date|retry-after|x-ratelimit-|content-type)/.test(key))) };
    results.push(result);
    if (!response.ok) { result.reason = 'Provider rejected read-only request'; return undefined; }
    if (name.endsWith('discovery') || name.endsWith('search')) {
      const parsed = listSchema.parse(body);
      result.body = { eventCount: parsed.data.length, events: parsed.data.slice(0,3).map(event => ({ ...event, marketCount: event.markets.length, markets: event.markets.slice(0,3) })) };
      return parsed;
    }
    if (name.includes('event-detail')) { const event = eventSchema.parse(body); result.body = { ...event, marketCount: event.markets.length, markets: event.markets.slice(0,3) }; return event; }
    if (name === 'jupiter-market') { result.body = marketSchema.parse(body); return result.body; }
    if (name === 'jupiter-orderbook') {
      const book = bookSchema.parse(body);
      result.body = Object.fromEntries(Object.entries(book).map(([key, levels]) => [key, { levelCount: levels.length, lowest: levels.slice(0,3), highest: levels.slice(-3) }]));
      return book;
    }
    result.body = z.object({ trading_active: z.boolean() }).parse(body);
    return result.body;
  } catch (error) {
    // Never serialize fetch causes, which can contain credential-bearing URLs.
    results.push({ name, url, receivedAt: new Date().toISOString(), status: 'BLOCKED', reason: error instanceof z.ZodError ? 'Response did not satisfy documented schema' : 'Network or JSON decoding failed' });
    return undefined;
  }
}
const discovery = listSchema.safeParse(await get('jupiter-discovery', 'events?filter=trending&includeMarkets=true&start=0&end=1'));
if (discovery.success) {
  const market = discovery.data.data.flatMap(event => event.markets).find(market => market.status === 'open' && market.pricing !== null);
  if (market) {
    await get('jupiter-market', `markets/${encodeURIComponent(market.marketId)}`);
    await get('jupiter-orderbook', `orderbook/${encodeURIComponent(market.marketId)}`);
  }
}
const search = listSchema.safeParse(await get('jupiter-search', 'events/search?query=bitcoin&limit=1'));
if (search.success && search.data.data[0]) await get('jupiter-event-detail', `events/${encodeURIComponent(search.data.data[0].eventId)}`);
if (process.env.JUPITER_PROBE_EVENT_ID) await get('jupiter-additional-event-detail', `events/${encodeURIComponent(process.env.JUPITER_PROBE_EVENT_ID)}`);
await get('jupiter-status', 'trading-status');
if (process.env.SOLANA_RPC_URL) {
  try {
    const response = await fetch(process.env.SOLANA_RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getVersion' }), signal: AbortSignal.timeout(15_000) });
    const body = z.object({ result: z.object({ 'solana-core': z.string(), 'feature-set': z.number().optional() }) }).parse(await response.json());
    results.push({ name: 'solana-rpc-version', url: '[configured RPC, redacted]', receivedAt: new Date().toISOString(), status: response.status, body });
  } catch { results.push({ name: 'solana-rpc-version', url: '[redacted]', receivedAt: new Date().toISOString(), status: 'BLOCKED', reason: 'RPC response unavailable or invalid' }); }
} else results.push({ name: 'solana-rpc-version', url: '[not configured]', receivedAt: new Date().toISOString(), status: 'BLOCKED', reason: 'SOLANA_RPC_URL not configured' });
const output = { runtime: process.version, platform: process.platform, arch: process.arch, checkedAt: new Date().toISOString(),
  region: 'Actual process issued these requests; geographical egress country is not verified', apiKeyConfigured: Boolean(process.env.JUPITER_API_KEY),
  intervalMs: 2_200, transactionsSubmitted: 0, providerTimestamp: 'No quote timestamp returned; HTTP Date is not a quote timestamp', results };
assert.equal(output.transactionsSubmitted, 0);
await writeFile(resolve(directory, 'runtime-network.json'), JSON.stringify(output, null, 2) + '\n');
for (const result of results.filter(result => result.name.startsWith('jupiter-'))) {
  await writeFile(resolve(directory, `${result.name}.json`), JSON.stringify(result, null, 2) + '\n');
}
console.log(JSON.stringify(results.map(({ name, status, reason }) => ({ name, status, reason })), null, 2));
if (results.some(result => result.status === 'BLOCKED' || result.status >= 400)) process.exitCode = 1;
