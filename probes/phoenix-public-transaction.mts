import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { PHOENIX_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';

// Read-only confirmation of a signature returned by the public fills API. No submission path.
const rpc = process.env.PHOENIX_PROBE_RPC_URL;
assert(rpc, 'Set PHOENIX_PROBE_RPC_URL explicitly. No automatic provider fallback.');
const fixture = z.object({ marketFillsHistory: z.object({ data: z.array(z.object({ transactionSignature: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{64,90}$/) })).nonempty() }) }).parse(JSON.parse(await readFile('probes/fixtures/phoenix-streams.json', 'utf8')));
const fill = fixture.marketFillsHistory.data[0];
assert(fill);
const signature = fill.transactionSignature;
const response = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTransaction', params: [signature, { encoding: 'json', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }] }) }).catch(() => { throw new Error('Read-only RPC request failed; endpoint redacted'); });
assert.equal(response.status, 200);
const result = z.object({ result: z.object({ slot: z.number().int(), blockTime: z.number().int().nullable(),
  version: z.union([z.number(),z.literal('legacy')]).optional(), meta: z.object({ err: z.null(), loadedAddresses: z.object({ writable: z.array(z.string()), readonly: z.array(z.string()) }).optional() }),
  transaction: z.object({ message: z.object({ accountKeys: z.array(z.string()) }) }),
}).nullable() }).parse(await response.json()).result;
assert(result, 'Public fill transaction was not available on configured RPC');
const accounts = [...result.transaction.message.accountKeys, ...(result.meta.loadedAddresses?.writable ?? []), ...(result.meta.loadedAddresses?.readonly ?? [])];
assert(accounts.includes(PHOENIX_PROGRAM_ADDRESS));
const output = { checkedAt: new Date().toISOString(), verification: 'LIVE_READ_ONLY_RPC_CONFIRMED', signature, httpStatus: response.status,
  found: true, slot: result.slot, blockTime: result.blockTime, transactionError: null, version: result.version, containsPhoenixProgram: true,
  scope: 'Public market fill, not an Eventual execution', externalTransactionsSubmitted: 0 };
await writeFile('probes/fixtures/phoenix-public-transaction.json', JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify(output, null, 2));
