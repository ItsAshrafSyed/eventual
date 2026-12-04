import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { address, getBase58Decoder } from '@solana/kit';
import { PHOENIX_PROGRAM_ADDRESS, EMBER_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';
import { z } from 'zod';

// Read-only RPC program fetch. Never imports a signer or builds a transaction.
const rpcInput = z.url().safeParse(process.env.PHOENIX_PROBE_RPC_URL);
assert(rpcInput.success, 'Set PHOENIX_PROBE_RPC_URL explicitly to an HTTPS RPC. No automatic RPC fallback.');
const rpcUrl = rpcInput.data;
assert.equal(new URL(rpcUrl).protocol, 'https:');
const loader = 'BPFLoaderUpgradeab1e11111111111111111111111';
const accountSchema = z.object({ result: z.object({ context: z.object({ slot: z.number().int() }), value: z.object({ owner: z.string(), executable: z.boolean(), data: z.tuple([z.string(), z.literal('base64')]) }).nullable() }) });
async function getAccount(pubkey: string) {
  const response = await fetch(rpcUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAccountInfo', params: [address(pubkey), { encoding: 'base64', commitment: 'confirmed' }] }) }).catch(() => { throw new Error('Read-only RPC request failed; endpoint redacted'); });
  assert.equal(response.status, 200, 'RPC HTTP request failed');
  const data = accountSchema.parse(await response.json());
  assert(data.result.value, 'Program account missing');
  assert.equal(data.result.value.owner, loader);
  return { ...data.result.value, bytes: Buffer.from(data.result.value.data[0], 'base64'), rpcSlot: data.result.context.slot };
}
const directory = '/tmp/eventual-phoenix-programs';
await mkdir(directory, { recursive: true });
const results = [];
for (const [name, programId] of [['phoenix_eternal', PHOENIX_PROGRAM_ADDRESS], ['phoenix_ember_program', EMBER_PROGRAM_ADDRESS]] as const) {
  const program = await getAccount(programId);
  assert(program.executable);
  assert.equal(program.bytes.length, 36);
  assert.equal(program.bytes.readUInt32LE(0), 2, 'Expected upgradeable Program loader state');
  const programDataAddress = getBase58Decoder().decode(program.bytes.subarray(4,36));
  const programData = await getAccount(programDataAddress);
  assert(!programData.executable);
  assert.equal(programData.bytes.readUInt32LE(0), 3, 'Expected ProgramData loader state');
  const binary = programData.bytes.subarray(45);
  assert.deepEqual([...binary.subarray(0,4)], [0x7f,0x45,0x4c,0x46], 'Expected SBF ELF at loader metadata offset45');
  assert(binary.length < 10_000_000, 'Unexpected program size');
  await writeFile(`${directory}/${name}.so`, binary);
  results.push({ name, programId, programDataAddress, readSlot: programData.rpcSlot, deployedSlot: programData.bytes.readBigUInt64LE(4).toString(),
    bytes: binary.length, sha256: createHash('sha256').update(binary).digest('hex'), output: `${directory}/${name}.so` });
}
const output = { probe: 'phoenix-public-program-dump', checkedAt: new Date().toISOString(), verification: 'LIVE_READ_ONLY_ARTIFACT_FETCH',
  rpc: '[explicit configured RPC, redacted]', transactionsSubmitted: 0, note: 'Production artifacts. Compatibility with upstream localnet setup is not established.', results };
await writeFile('probes/fixtures/phoenix-programs.json', JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify(output, null, 2));
