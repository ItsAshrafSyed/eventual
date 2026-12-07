import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const archive = '/tmp/eventual-rise-probe-source.tar.gz';
const sourceCommit = '84e95e5946aae60d4911ec509d43c1c27d5d3a62';
const sourceArchiveSha256 = createHash('sha256').update(await readFile(archive)).digest('hex');
const source = await mkdtemp(join(tmpdir(), 'eventual-snapshot-'));
assert.equal(sourceArchiveSha256, '76606d47327a01302de7157ca15457d5e72649200d98a664eefb2376bfce6426');
const eternal = process.env.RISE_SDK_LOCALNET_ETERNAL_SO;
const ember = process.env.RISE_SDK_LOCALNET_EMBER_SO;
assert(eternal && ember, 'Run the local program dump probe first and provide both binary paths');
const binaries = await Promise.all([['eternal', eternal], ['ember', ember]].map(async ([program, path]) => {
  const bytes = await readFile(path);
  return { program, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}));
assert.equal(spawnSync('tar', ['-xzf', archive, '-C', source, '--strip-components=1']).status, 0);
const sdkRoot = dirname(require.resolve('@ellipsis-labs/rise/package.json'));
assert((await readFile(join(sdkRoot, 'test-fixtures/default-localnet.json'))).equals(await readFile(join(source, 'ts/test-fixtures/default-localnet.json'))));
const deps = join(source, 'ts/node_modules');
await mkdir(deps);
for (const from of [join(root, 'node_modules'), dirname(dirname(sdkRoot))]) {
  for (const entry of await readdir(from)) {
    if (entry.startsWith('.')) continue;
    const link = async (relative) => { try { await symlink(join(from, relative), join(deps, relative)); } catch (error) { if (error.code !== 'EEXIST') throw error; } };
    if (entry.startsWith('@')) {
      await mkdir(join(deps, entry), { recursive: true });
      for (const name of await readdir(join(from, entry))) await link(join(entry, name));
    } else await link(entry);
  }
}
const template = await readFile(join(root, 'probes/phoenix-snapshot.test.ts.template'), 'utf8');
await writeFile(join(source, 'ts/tests/eventual-snapshot.test.ts'), template.replace("'__EVENTUAL_OWNER_PLANNER__'", JSON.stringify(join(root, 'apps/server/src/phoenix-owner-plan.ts'))));
const resultPath = join(source, 'result.json');
const run = spawnSync(process.execPath, [join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs'), 'run', '--root', join(source, 'ts'), '--config', join(source, 'ts/vitest.config.ts'), 'tests/eventual-snapshot.test.ts'], {
  cwd: root, stdio: 'inherit', env: { ...process.env, RISE_SDK_LOCALNET_REQUIRE_PROGRAMS: '1', EVENTUAL_SNAPSHOT_RESULT: resultPath },
});
assert.equal(run.status, 0);
const result = JSON.parse(await readFile(resultPath, 'utf8'));
assert.equal(result.completed, true);
assert.equal(result.evidence, 'LOCAL_LITESVM_ONLY');
const output = join(root, 'probes/fixtures/phoenix-native-snapshot.json');
const temporary = `${output}.${basename(source)}.tmp`;
await writeFile(temporary, JSON.stringify({ checkedAt: new Date().toISOString(), sourceCommit, sourceArchiveSha256, binaries, ...result }, null, 2) + '\n');
await rename(temporary, output);
