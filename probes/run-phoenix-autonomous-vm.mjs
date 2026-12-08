import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const authority = process.argv.includes('--isolated-authority');
const isolated = process.argv.includes('--isolated-child') || authority;
const fixtureName = authority ? 'phoenix-isolated-child-authority-vm' : `phoenix-${isolated ? 'isolated-child-' : ''}autonomous-vm`;
const templateName = authority ? 'phoenix-isolated-child.test.ts.template' : 'phoenix-autonomous.test.ts.template';
const fixture = join(root, `probes/fixtures/${fixtureName}.json`);
const provenance = join(root, `probes/fixtures/${fixtureName}-provenance.json`);
const digest = data => createHash('sha256').update(data).digest('hex');
const commit = '84e95e5946aae60d4911ec509d43c1c27d5d3a62';
const dir = '/tmp/eventual-phoenix-programs';
const programs = [
  { name: 'phoenix_eternal', id: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', path: process.env.RISE_SDK_LOCALNET_ETERNAL_SO ?? `${dir}/phoenix_eternal.so`, env: 'RISE_SDK_LOCALNET_ETERNAL_SO' },
  { name: 'phoenix_ember_program', id: 'EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy', path: process.env.RISE_SDK_LOCALNET_EMBER_SO ?? `${dir}/phoenix_ember_program.so`, env: 'RISE_SDK_LOCALNET_EMBER_SO' },
  { name: 'phoenix_hawkeye', id: 'RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj', path: process.env.RISE_SDK_LOCALNET_HAWKEYE_SO ?? `${dir}/phoenix_hawkeye.so`, env: 'RISE_SDK_LOCALNET_HAWKEYE_SO' },
];
const save = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n');
const oldPrograms = JSON.parse(await readFile(join(root, 'probes/fixtures/phoenix-programs.json'), 'utf8'));
const hawkeyeProgram = JSON.parse(await readFile(join(root, 'probes/fixtures/phoenix-hawkeye-program.json'), 'utf8'));
assert(hawkeyeProgram.completed && hawkeyeProgram.commitment === 'finalized' && hawkeyeProgram.transactionsSubmitted === 0);
const binaries = await Promise.all(programs.map(async program => {
  const evidence = program.name === 'phoenix_hawkeye' ? hawkeyeProgram : oldPrograms.results.find(result => result.name === program.name);
  assert(evidence?.programId === program.id, 'Missing expected program evidence');
  const bytes = await readFile(program.path);
  assert.equal(bytes.length, evidence.bytes, `${program.name} size changed`);
  assert.equal(digest(bytes), evidence.sha256, `${program.name} hash changed`);
  return { name: program.name, programId: program.id, bytes: bytes.length, sha256: digest(bytes), deployedSlot: evidence.deployedSlot };
}));
const archivePath = '/tmp/eventual-rise-probe-source.tar.gz';
const archive = await readFile(archivePath);
assert.equal(digest(archive), '76606d47327a01302de7157ca15457d5e72649200d98a664eefb2376bfce6426', 'Pinned source archive hash differs');
const source = await mkdtemp(join(tmpdir(), 'eventual-autonomous-rise-'));
const resultPath = join(source, 'result.json');
function run(command, args, options = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', ...options });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolveRun() : reject(new Error(`Local autonomous probe command exited ${code}`)));
  });
}
await run('tar', ['-xzf', archivePath, '-C', source, '--strip-components=1']);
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
const template = await readFile(join(root, `probes/${templateName}`), 'utf8');
await writeFile(join(source, 'ts/tests/eventual-autonomous.test.ts'), template.replaceAll('__EVENTUAL_SERVER_ROOT__', join(root, 'apps/server/src')).replaceAll('__EVENTUAL_CORE_ROOT__', join(root, 'packages/core/src')));
await run(process.execPath, [join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'), 'run', '--root', join(source, 'ts'), '--config', join(source, 'ts/vitest.config.ts'), 'tests/eventual-autonomous.test.ts', '--reporter=verbose'], {
  cwd: root,
  env: { ...(isolated ? { EVENTUAL_NATIVE_LAYOUT: 'isolated-child' } : {}), PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, ...Object.fromEntries(programs.map(program => [program.env, program.path])), RISE_SDK_LOCALNET_REQUIRE_PROGRAMS: '1', EVENTUAL_AUTONOMOUS_RESULT: resultPath },
});
const resultBytes = await readFile(resultPath);
const output = JSON.parse(resultBytes.toString('utf8'));
assert(output.completed && output.externalTransactionsSubmitted === 0, 'Native VM probe did not complete');
if (authority) {
  assert.equal(output.verification, 'LOCAL_NATIVE_CHILD_ONLY_LAYOUT');
  assert(output.records.length >= 23 && output.records.some(record => record.label === 'revoked-delegate-entry-rejected' && !record.accepted), 'Child-only authority proof missing');
} else {
  assert.equal(output.verification, 'LOCAL_NATIVE_AUTONOMOUS_SIMULATION');
  assert.equal(output.counts.delegateSubmissions, 4);
  assert.equal(output.counts.rules, 4);
  assert(output.counts.fills >= 4 && output.stages.finalPosition === '0' && Object.values(output.checks).every(Boolean), 'Native autonomous execution proof missing');
  assert(output.marginViews.some(view => BigInt(view.positionLots) !== 0n && BigInt(view.initialMarginQuoteLots) > 0n), 'Native nonflat margin proof missing');
}
const temporaryFixture = `${fixture}.${process.pid}.tmp`;
const temporaryProvenance = `${provenance}.${process.pid}.tmp`;
await writeFile(temporaryFixture, resultBytes);
await save(temporaryProvenance, { completed: true, checkedAt: new Date().toISOString(), verification: output.verification, externalTransactionsSubmitted: 0, commit, sourceArchiveSha256: digest(archive), installedFixtureSha256: digest(installedFixture), testSha256: digest(await readFile(join(root, `probes/${templateName}`))), resultSha256: digest(resultBytes), runtime: process.version, binaries });
await rename(temporaryFixture, fixture);
await rename(temporaryProvenance, provenance);
