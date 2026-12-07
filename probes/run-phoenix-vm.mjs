import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile, copyFile, open } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

// Isolated local VM. Source is pinned; no RPC or external transaction submission occurs here.
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const commit = '84e95e5946aae60d4911ec509d43c1c27d5d3a62';
const pairedOnly = process.argv.slice(2).includes('--paired-authority');
const swapOnly = process.argv.slice(2).includes('--swap-authority');
const isolated = pairedOnly || swapOnly;
const source = isolated ? await mkdtemp('/tmp/eventual-rise-paired-') : '/tmp/eventual-rise-source';
const artifacts = [process.env.RISE_SDK_LOCALNET_ETERNAL_SO, process.env.RISE_SDK_LOCALNET_EMBER_SO];
assert(artifacts.every(Boolean), 'Set both RISE_SDK_LOCALNET_ETERNAL_SO and RISE_SDK_LOCALNET_EMBER_SO. Run the read-only program dump probe first.');
function run(command, args, options = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolveRun() : reject(new Error(`Local probe command exited ${code}`)));
  });
}
const archivePath = '/tmp/eventual-rise-probe-source.tar.gz';
let archive;
try { archive = await readFile(archivePath); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  const response = await fetch(`https://codeload.github.com/Ellipsis-Labs/rise-public/tar.gz/${commit}`, { signal: AbortSignal.timeout(30_000) });
  assert(response.ok, 'Pinned source download failed');
  archive = Buffer.from(await response.arrayBuffer());
}
assert(archive.length < 20_000_000);
assert.equal(createHash('sha256').update(archive).digest('hex'), '76606d47327a01302de7157ca15457d5e72649200d98a664eefb2376bfce6426', 'Pinned source archive hash differs');
if (!isolated) await writeFile(archivePath, archive);
await mkdir(source, { recursive: true });
const extractionArchive = isolated ? join(source, 'source.tar.gz') : archivePath;
if (isolated) await writeFile(extractionArchive, archive);
await run('tar', ['-xzf', extractionArchive, '-C', source, '--strip-components=1']);
const sdkRoot = dirname(require.resolve('@ellipsis-labs/rise/package.json'));
const installedFixture = await readFile(join(sdkRoot, 'test-fixtures/default-localnet.json'));
assert(installedFixture.equals(await readFile(join(source, 'ts/test-fixtures/default-localnet.json'))), 'Installed SDK fixture differs from pinned source');
const dependencies = join(source, 'ts/node_modules');
await mkdir(dependencies, { recursive: true });
for (const from of [join(root, 'node_modules'), dirname(dirname(sdkRoot))]) {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const target = join(dependencies, entry.name);
    if (entry.name.startsWith('@')) {
      await mkdir(target, { recursive: true });
      for (const name of await readdir(join(from, entry.name))) {
        try { await symlink(join(from, entry.name, name), join(target, name)); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
    } else {
      try { await symlink(join(from, entry.name), target); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
  }
}
const binaries = await Promise.all(artifacts.map(async path => {
  const bytes = await readFile(path);
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}));
assert.equal(binaries[0].sha256, 'de072ffb995179fc20629f9eed1537ae43e02521edc0cba3d4c724d2409f4698');
assert.equal(binaries[1].sha256, 'cbf33bb02b0f6b30dcc8083e80ee7e3e9565647236b084074fc754aa6753ded0');
if (swapOnly) {
  const template = await readFile(join(root, 'probes/phoenix-swap-authority.test.ts.template'), 'utf8');
  await writeFile(join(source, 'ts/tests/eventual-swap-authority.test.ts'), template.replace("'__EVENTUAL_OWNER_PLANNER__'", JSON.stringify(join(root, 'apps/server/src/phoenix-owner-plan.ts'))));
  const resultPath = join(source, 'swap-authority.json');
  await run(process.execPath, [join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'), 'run', '--root', join(source, 'ts'), '--config', join(source, 'ts/vitest.config.ts'), 'tests/eventual-swap-authority.test.ts', '--reporter=verbose'], {
    cwd: root, env: { ...process.env, RISE_SDK_LOCALNET_REQUIRE_PROGRAMS: '1', EVENTUAL_SWAP_AUTHORITY_RESULT: resultPath },
  });
  const result = JSON.parse(await readFile(resultPath, 'utf8'));
  assert.equal(result.completed, true);
  await writeFile(join(root, 'probes/fixtures/phoenix-swap-authority.json'), JSON.stringify({ provenance: { commit, sdkVersion: JSON.parse(await readFile(join(sdkRoot, 'package.json'), 'utf8')).version, sourceArchiveSha256: createHash('sha256').update(archive).digest('hex'), installedFixtureSha256: createHash('sha256').update(installedFixture).digest('hex'), templateSha256: createHash('sha256').update(template).digest('hex'), binaries, runtime: process.version }, ...result }, null, 2) + '\n');
  process.exit(0);
}
if (pairedOnly) {
  const template = await readFile(join(root, 'probes/phoenix-paired-authority.test.ts.template'), 'utf8');
  await writeFile(join(source, 'ts/tests/eventual-paired-authority.test.ts'), template.replace("'__EVENTUAL_OWNER_PLANNER__'", JSON.stringify(join(root, 'apps/server/src/phoenix-owner-plan.ts'))));
  await run(process.execPath, [join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'), 'run', '--root', join(source, 'ts'), '--config', join(source, 'ts/vitest.config.ts'),
    'tests/eventual-paired-authority.test.ts', '--reporter=verbose'], {
    cwd: root, env: { ...process.env, RISE_SDK_LOCALNET_REQUIRE_PROGRAMS: '1', EVENTUAL_PAIRED_AUTHORITY_RESULT: resolve(root, 'probes/fixtures/phoenix-paired-authority.json'),
      EVENTUAL_PAIRED_AUTHORITY_PROVENANCE: JSON.stringify({ commit, sourceArchiveSha256: createHash('sha256').update(archive).digest('hex'),
        installedFixtureSha256: createHash('sha256').update(installedFixture).digest('hex'), binaries, runtime: process.version }) },
  });
  process.exit(0);
}
await copyFile(join(root, 'probes/phoenix-capabilities.test.ts.template'), join(source, 'ts/tests/eventual-capabilities.test.ts'));
const ownerTemplate = await readFile(join(root, 'probes/phoenix-owner-plans.test.ts.template'), 'utf8');
await writeFile(join(source, 'ts/tests/eventual-owner-plans.test.ts'), ownerTemplate.replace("'__EVENTUAL_OWNER_PLANNER__'", JSON.stringify(join(root, 'apps/server/src/phoenix-owner-plan.ts'))));
await writeFile(join(root, 'probes/fixtures/phoenix-vm-provenance.json'), JSON.stringify({ checkedAt: new Date().toISOString(), commit,
  sourceArchiveSha256: createHash('sha256').update(archive).digest('hex'), installedFixtureSha256: createHash('sha256').update(installedFixture).digest('hex'),
  eventDecoderLockSha256: createHash('sha256').update(await readFile(join(root, 'probes/phoenix-events.Cargo.lock'))).digest('hex'),
  eventDecoderCrate: 'phoenix-rise-events@0.15.0',
  binaries, runtime: process.version, sourcePath: source }, null, 2) + '\n');
await run(process.execPath, [join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'), 'run', '--root', join(source, 'ts'), '--config', join(source, 'ts/vitest.config.ts'),
  'tests/eventual-capabilities.test.ts', 'tests/eventual-owner-plans.test.ts', '--reporter=verbose'], {
  cwd: root, env: { ...process.env, RISE_SDK_LOCALNET_REQUIRE_PROGRAMS: '1', EVENTUAL_PROBE_RESULT: resolve(root, 'probes/fixtures/phoenix-capabilities.json'), EVENTUAL_OWNER_PLAN_RESULT: resolve(root, 'probes/fixtures/phoenix-sync-safe-plans.json') },
});
// Official Rust event decoder is a probe tool only. The application remains Node.js.
const decoder = '/tmp/eventual-phoenix-event-decoder';
await mkdir(join(decoder, 'src'), { recursive: true });
await writeFile(join(decoder, 'Cargo.toml'), `[package]\nname="eventual-phoenix-event-probe"\nversion="0.1.0"\nedition="2024"\n[dependencies]\nphoenix-rise-events={path="${source}/rust/events",features=["serde"]}\nserde={version="=1.0.228",features=["derive"]}\nserde_json="=1.0.145"\nbase64="=0.22.1"\n`);
await copyFile(join(root, 'probes/decode-phoenix-events.rs'), join(decoder, 'src/main.rs'));
await copyFile(join(root, 'probes/phoenix-events.Cargo.lock'), join(decoder, 'Cargo.lock'));
const eventFile = await open(join(root, 'probes/fixtures/phoenix-local-events.json'), 'w');
try {
  await run('cargo', ['run', '--locked', '--manifest-path', join(decoder, 'Cargo.toml'), '--', join(root, 'probes/fixtures/phoenix-capabilities.json')], {
    env: { ...process.env, CARGO_HOME: '/tmp/eventual-cargo-home' }, stdio: ['ignore', eventFile.fd, 'inherit'],
  });
} finally { await eventFile.close(); }
const events = JSON.parse(await readFile(join(root, 'probes/fixtures/phoenix-local-events.json'), 'utf8'));
for (const label of ['delegate-short-entry-quote-cap', 'delegate-long-entry-quote-cap']) {
  const summaries = events.filter(item => item.label === label && item.event.TradeSummary).map(item => item.event.TradeSummary);
  assert.equal(summaries.length, 1, `Expected one decoded TradeSummary for ${label}`);
  const summary = summaries[0];
  assert(BigInt(summary.base_lots_filled) > 0n && BigInt(summary.base_lots_filled) < 100n, `${label} must partially fill`);
  assert(BigInt(summary.quote_lots_filled) > 0n && BigInt(summary.quote_lots_filled) <= 25_000_000n, `${label} gross quote fill exceeded cap`);
}
