import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { signature } from '@solana/kit';
import { z } from 'zod';
import { Store } from '../apps/server/src/store.ts';
import { CoinGeckoClient, CoinGeckoCollector, coinGeckoMappings } from '../apps/server/src/coingecko.ts';
import { createVerifiedSolanaRpc, resolveSolanaRpcUrl } from '../apps/server/src/phoenix-account.ts';
import { ResearchService } from '../apps/server/src/research.ts';

const fixture = z.object({ genesisHash: z.string(), entry: z.object({ transactionId: z.string(), finalizedSlot: z.string(), priceUsdMicros: z.string() }), exit: z.object({ transactionId: z.string(), finalizedSlot: z.string(), priceUsdMicros: z.string() }) }).parse(JSON.parse(readFileSync(new URL('./fixtures/mainnet-sol-round-trip.json', import.meta.url), 'utf8')));
const rpcUrl = resolveSolanaRpcUrl({ ...(process.env.HELIUS_API_KEY ? { HELIUS_API_KEY: process.env.HELIUS_API_KEY } : {}), ...(process.env.SOLANA_RPC_URL ? { SOLANA_RPC_URL: process.env.SOLANA_RPC_URL } : {}) });
assert.ok(rpcUrl, 'Configure the existing read-only RPC credential to verify historical chain time');
const rpc = createVerifiedSolanaRpc(rpcUrl), store = new Store({ path: ':memory:' });
const coingecko = new CoinGeckoCollector({ store, client: new CoinGeckoClient({ ...(process.env.COINGECKO_API_KEY ? { apiKey: process.env.COINGECKO_API_KEY } : {}) }) });
coingecko.setMarkets(coinGeckoMappings.map(m => ({ symbol: m.symbol, name: m.phoenixName, assetId: m.assetId, marketPubkey: m.marketPubkey })));
const service = new ResearchService({ request: async () => ({ ok: false, status: null, error: 'Prediction requests are not used in this benchmark' }) }, coingecko, () => [], Date.now, undefined, async slot => { const at = await rpc.getBlockTime(BigInt(slot)).send(); return at === null ? null : Number(at) * 1000; });
let stage = 'mainnet identity';
try {
  assert.equal(await rpc.getGenesisHash().send(), fixture.genesisHash);
  const results = [];
  for (const action of ['entry', 'exit'] as const) {
    stage = `${action} finalized status`;
    const fill = fixture[action], status = (await rpc.getSignatureStatuses([signature(fill.transactionId)], { searchTransactionHistory: true }).send()).value[0];
    assert.ok(status); assert.equal(status.confirmationStatus, 'finalized'); assert.equal(status.err, null); assert.equal(status.slot.toString(), fill.finalizedSlot);
    stage = `${action} reference comparison`;
    const benchmark = await service.benchmark('SOL', fill.finalizedSlot, fill.priceUsdMicros);
    assert.ok(benchmark.available);
    if (benchmark.available) { assert.ok(benchmark.referenceAt <= benchmark.chainAt); results.push({ action, transactionId: fill.transactionId, finalizedSlot: fill.finalizedSlot, benchmark }); }
  }
  const evidence = { verifiedAt: new Date().toISOString(), source: 'Previously verified December 8 bounded SOL round trip; finalized statuses and chain times rechecked read-only', transactionsSubmitted: 0, results };
  if (process.argv.includes('--record')) writeFileSync(new URL('./fixtures/coingecko-phase2-benchmark.json', import.meta.url), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence, null, 2));
} catch { console.error(`Read-only benchmark could not be verified during ${stage}. No transaction was submitted.`); process.exitCode = 1; }
finally { coingecko.stop(); store.close(); }
