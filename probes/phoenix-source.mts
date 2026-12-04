import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

// Read-only. This probe never builds, signs, simulates, or submits a transaction.
const require = createRequire(import.meta.url);
const result: Record<string, unknown> = {
  probe: 'phoenix-public-metadata',
  checkedAt: new Date().toISOString(),
  runtime: process.version,
  verification: 'NOT_VERIFIED',
  delegation: 'NOT_VERIFIED',
  isolation: 'NOT_VERIFIED',
  transactionsSubmitted: 0,
};

let client: import('@ellipsis-labs/rise').PhoenixClient | undefined;
try {
  const manifest: unknown = require('@ellipsis-labs/rise/package.json');
  assert(manifest && typeof manifest === 'object' && 'version' in manifest);
  assert.equal(typeof manifest.version, 'string');
  result.sdkVersion = manifest.version;
  const { createPhoenixClient } = await import('@ellipsis-labs/rise');
  const apiUrl = new URL(process.env.PHOENIX_API_URL ?? 'https://perp-api.phoenix.trade');
  assert.equal(apiUrl.protocol, 'https:');
  assert(!apiUrl.username && !apiUrl.password && !apiUrl.search && !apiUrl.hash);
  client = createPhoenixClient({
    apiUrl: apiUrl.toString().replace(/\/$/, ''),
    ws: false,
    auth: false,
    timeout: 10_000,
    rateLimitRetry: false,
    exchangeMetadata: { stream: false, rpc: { enabled: false } },
  });
  const snapshot = await client.api.exchange().getSnapshot();
  assert(Array.isArray(snapshot.markets), 'SDK snapshot must contain markets');
  const markets = await client.api.exchange().getMarkets();
  assert(Array.isArray(markets), 'SDK exchange markets must be an array');
  const summarize = ({ symbol, assetId, marketStatus, marketPubkey, splinePubkey, tickSize, baseLotsDecimals, isolatedOnly }: Pick<(typeof snapshot.markets)[number], 'symbol' | 'assetId' | 'marketStatus' | 'marketPubkey' | 'splinePubkey' | 'tickSize' | 'baseLotsDecimals' | 'isolatedOnly'>) =>
    ({ symbol, assetId, marketStatus, marketPubkey, splinePubkey, tickSize, baseLotsDecimals, isolatedOnly });
  result.metadata = { version: snapshot.version, slot: snapshot.slot, slotIndex: snapshot.slotIndex, exchange: snapshot.exchange, markets: snapshot.markets.map(summarize) };
  result.markets = markets.map(summarize);
  result.fixtureNote = 'Sanitized structural subset. Descriptions, image URLs, and bulky risk matrices omitted.';
  result.metadataVerification = 'LIVE_READ_ONLY';
  result.verification = 'METADATA_ONLY';
} catch (error: unknown) {
  // Provider errors may contain credential-bearing RPC URLs. Keep only safe codes.
  result.blocker = 'Dependency, network, or SDK response validation failed. No capability is verified.';
  if (error && typeof error === 'object' && 'code' in error) {
    const code = String(error.code);
    if (/^[A-Z0-9_]{1,80}$/.test(code)) result.errorCode = code;
  }
  process.exitCode = 1;
} finally {
  client?.dispose();
  assert.equal(result.transactionsSubmitted, 0);
  assert.equal(result.delegation, 'NOT_VERIFIED');
  assert.equal(result.isolation, 'NOT_VERIFIED');
  console.log(JSON.stringify(result, (_, value: unknown) => typeof value === 'bigint' ? value.toString() : value, 2));
}
