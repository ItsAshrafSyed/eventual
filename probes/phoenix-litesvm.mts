import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { LiteSVM } from 'litesvm';
import { EMBER_PROGRAM_ADDRESS, PHOENIX_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';

// This only initializes a local VM and loads explicitly supplied programs. It has no RPC client.
const vm = new LiteSVM();
assert(vm.latestBlockhash());
const artifacts = [
  { program: PHOENIX_PROGRAM_ADDRESS, variable: 'RISE_SDK_LOCALNET_ETERNAL_SO' },
  { program: EMBER_PROGRAM_ADDRESS, variable: 'RISE_SDK_LOCALNET_EMBER_SO' },
];
const checks = [];
for (const artifact of artifacts) {
  const path = process.env[artifact.variable];
  if (!path) { checks.push({ ...artifact, status: 'BLOCKED', reason: 'Matching Phoenix localnet program artifact is not configured' }); continue; }
  try {
    const bytes = await readFile(path);
    assert.deepEqual([...bytes.subarray(0,4)], [0x7f,0x45,0x4c,0x46], 'Artifact must be ELF');
    vm.addProgramFromFile(artifact.program, path);
    checks.push({ ...artifact, status: 'LOADED_ONLY', sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length });
  } catch { checks.push({ ...artifact, status: 'BLOCKED', reason: 'Artifact could not be validated and loaded' }); }
}
const output = { probe: 'phoenix-litesvm-preflight', checkedAt: new Date().toISOString(), runtime: process.version, litesvmVersion: '1.4.1',
  vmInitialized: true, checks, delegation: 'NOT_VERIFIED', isolation: 'NOT_VERIFIED', transactionsSubmitted: 0, phoenixTransactionsSimulated: 0,
  blocker: checks.some(check => check.status === 'BLOCKED') ? 'Official SDK fixtures require Phoenix Eternal and Ember SBF artifacts. Use an explicitly configured artifact or the read-only program dump probe.' : null,
  nextProbe: 'run-phoenix-vm.mjs executes the separate capability suite. This file only checks native VM initialization and artifact loading.',
};
assert.equal(output.phoenixTransactionsSimulated, 0);
await writeFile('probes/fixtures/phoenix-litesvm.json', JSON.stringify(output, null, 2) + '\n');
console.log(JSON.stringify(output, null, 2));
process.exitCode = checks.some(check => check.status === 'BLOCKED') ? 1 : 0;
