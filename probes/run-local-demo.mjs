import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const appRoot = process.env.EVENTUAL_APP_ROOT ?? root;
const isolatedSmoke = process.argv.includes('--isolated-smoke');
const smoke = process.argv.includes('--smoke') || isolatedSmoke;
const hostedSmoke = process.argv.includes('--hosted-smoke');
const hosted = hostedSmoke || process.argv.includes('--hosted');
const digest = data => createHash('sha256').update(data).digest('hex');
const dir = '/tmp/eventual-phoenix-programs';
const programs = [
  { name: 'phoenix_eternal', id: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', path: process.env.RISE_SDK_LOCALNET_ETERNAL_SO ?? `${dir}/phoenix_eternal.so`, env: 'RISE_SDK_LOCALNET_ETERNAL_SO' },
  { name: 'phoenix_ember_program', id: 'EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy', path: process.env.RISE_SDK_LOCALNET_EMBER_SO ?? `${dir}/phoenix_ember_program.so`, env: 'RISE_SDK_LOCALNET_EMBER_SO' },
  { name: 'phoenix_hawkeye', id: 'RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj', path: process.env.RISE_SDK_LOCALNET_HAWKEYE_SO ?? `${dir}/phoenix_hawkeye.so`, env: 'RISE_SDK_LOCALNET_HAWKEYE_SO' },
];
const oldPrograms = JSON.parse(await readFile(join(root, 'probes/fixtures/phoenix-programs.json'), 'utf8'));
const hawkeyeProgram = JSON.parse(await readFile(join(root, 'probes/fixtures/phoenix-hawkeye-program.json'), 'utf8'));
assert(hawkeyeProgram.completed && hawkeyeProgram.commitment === 'finalized' && hawkeyeProgram.transactionsSubmitted === 0);
await Promise.all(programs.map(async program => {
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
const source = await mkdtemp(join(tmpdir(), 'eventual-local-demo-rise-'));
function run(command, args, options = {}) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', detached: process.platform !== 'win32', ...options });
    let stopping = false;
    const stop = () => {
      stopping = true;
      if (child.pid) { try { process.kill(process.platform === 'win32' ? child.pid : -child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; } }
    };
    process.once('SIGINT', stop); process.once('SIGTERM', stop);
    child.on('error', reject);
    child.on('exit', code => {
      process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
      if (stopping) process.exit(0);
      if (code === 0) resolveRun(); else reject(new Error(`Local demo command exited ${code}`));
    });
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
const serverRoot = join(appRoot, 'apps/server/src');
const coreRoot = join(appRoot, 'packages/core/src');
const runtimeTemplate = await readFile(join(root, 'probes/local-demo-runtime.ts.template'), 'utf8');
const substitute = template => template.replaceAll('__EVENTUAL_SERVER_ROOT__', serverRoot).replaceAll('__EVENTUAL_CORE_ROOT__', coreRoot);
await writeFile(join(source, 'ts/tests/eventual-local-demo-runtime.ts'), substitute(runtimeTemplate));
const entry = hosted ? join(serverRoot, 'hosted-demo-entry.ts') : process.env.EVENTUAL_DEMO_ENTRY ?? join(serverRoot, 'local-demo.ts');
const start = hosted ? 'startHostedDemo' : 'startLocalDemo';
const test = hostedSmoke
  ? substitute(await readFile(join(root, 'probes/hosted-demo-smoke.test.ts.template'), 'utf8'))
  : smoke
  ? substitute(await readFile(join(root, 'probes/local-demo-smoke.test.ts.template'), 'utf8'))
  : `import { test } from 'vitest';\nimport { createLocalDemoRuntime } from './eventual-local-demo-runtime.ts';\nimport { ${start} } from ${JSON.stringify(entry)};\ntest('Native demo server', async () => { await ${start}(createLocalDemoRuntime); }, ${hosted ? 0 : 43_200_000});\n`;
await writeFile(join(source, 'ts/tests/eventual-local-demo.test.ts'), test);
await run(process.execPath, [join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'), 'run', '--root', join(source, 'ts'), '--config', join(source, 'ts/vitest.config.ts'), 'tests/eventual-local-demo.test.ts', '--reporter=verbose'], {
  cwd: appRoot,
  env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    API_PORT: process.env.API_PORT ?? '8787', APP_ORIGIN: process.env.APP_ORIGIN ?? 'http://localhost:3000',
    ...(isolatedSmoke ? { EVENTUAL_NATIVE_LAYOUT: 'isolated-child' } : {}),
    ...(hosted ? { EVENTUAL_DEMO_MAX_SESSIONS: process.env.EVENTUAL_DEMO_MAX_SESSIONS ?? '1' } : {}),
    EVENTUAL_LOCAL_DEMO_DB: join(source, 'demo.sqlite'), EVENTUAL_LOCAL_DEMO_RUNTIME: source,
    ...Object.fromEntries(programs.map(program => [program.env, program.path])), RISE_SDK_LOCALNET_REQUIRE_PROGRAMS: '1' },
});
