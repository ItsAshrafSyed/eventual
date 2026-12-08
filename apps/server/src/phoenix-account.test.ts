import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { address, getAddressEncoder } from '@solana/kit';
import { inspectPhoenixAccount, resolveSolanaRpcUrl, PhoenixAccountReader } from './phoenix-account.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
afterEach(() => vi.unstubAllGlobals());

const raw = z.object({ completed: z.literal(true), records: z.array(z.object({ label: z.string(), after: z.unknown() })) }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-capabilities.json', import.meta.url), 'utf8')));
function snapshot(label: string) {
  return z.object({ childAccount: z.object({ dataBase64: z.string(), programOwner: z.string(), executable: z.boolean() }), childHeader: z.object({ authority: z.string(), positionAuthority: z.string(), key: z.string() }) }).parse(raw.records.find(record => record.label === label)?.after);
}
const delegated = snapshot('owner-native-delegate');
const expected = { owner: delegated.childHeader.authority, account: delegated.childHeader.key, delegate: delegated.childHeader.positionAuthority };
const pairRecords = z.object({ completed: z.literal(true), records: z.array(z.object({ label: z.string() }).passthrough()) }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-sync-safe-plans.json', import.meta.url), 'utf8')));
const nativeSnapshot = z.object({ dataBase64: z.string(), programOwner: z.string(), executable: z.boolean(), header: z.object({ key: z.string() }) });
function pairSnapshot(label = 'pair-after-setup') {
  return z.object({ owner: z.string(), delegate: z.string(), child: nativeSnapshot, parent: nativeSnapshot }).parse(pairRecords.records.find(record => record.label === label));
}
const safe = pairSnapshot();
const safeExpected = { owner: safe.owner, account: safe.child.header.key, delegate: safe.delegate };
function native(value: z.infer<typeof nativeSnapshot>) { return { bytes: Buffer.from(value.dataBase64, 'base64'), programOwner: value.programOwner, executable: value.executable }; }
function pairedInput(label = 'pair-after-setup') {
  const value = pairSnapshot(label);
  return { ...safeExpected, ...native(value.child), parent: native(value.parent), slot: 440208000n, receivedAt: 1800000000000 };
}
function input(label = 'owner-native-delegate') {
  const value = snapshot(label);
  return { ...expected, bytes: Buffer.from(value.childAccount.dataBase64, 'base64'), programOwner: value.childAccount.programOwner, executable: value.childAccount.executable, slot: 440208000n, receivedAt: 1800000000000 };
}

describe('Phoenix trader configuration from actual local VM account bytes', () => {
  it('keeps isolated reduction permissions separate from deposit, withdrawal and increase permissions', async () => {
    const pair = await derivePhoenixThesisAccounts({ owner: expected.owner, pdaIndex: 0, childIndex: 1 });
    expect(pair.childAccount).toBe(expected.account);
    const parent = native(safe.parent);
    // Model capability changes in the pinned SDK's native header layout.
    parent.bytes.set(getAddressEncoder().encode(pair.parentAccount), 24);
    parent.bytes.set(getAddressEncoder().encode(address(expected.owner)), 120);
    parent.bytes[154] = 0;
    for (const lostPermission of [1 << 3, 1 << 4, 1 << 5]) {
      const child = input();
      parent.bytes.writeUInt32LE(62 & ~lostPermission, 96);
      child.bytes.writeUInt32LE(62 & ~lostPermission, 96);
      expect(await inspectPhoenixAccount({ ...child, parent })).toMatchObject({ configurationVerified: true });
    }
    const child = input();
    child.bytes.writeUInt32LE(62 & ~(1 << 2), 96);
    expect(await inspectPhoenixAccount({ ...child, parent })).toMatchObject({ configurationVerified: false, checks: { dedicatedConfiguration: false } });
  });
  it('verifies both accounts from actual sync-preserving native snapshots', async () => {
    for (const label of ['pair-after-setup', 'pair-after-public-sync']) {
      expect(await inspectPhoenixAccount(pairedInput(label))).toMatchObject({ configurationVerified: true, executionEnabled: false,
        parentAccount: safe.parent.header.key, plannedDelegationScope: 'parent-and-child', pdaIndex: 1, subaccountIndex: 1,
        checks: { dedicatedConfiguration: true, delegateMatches: true, parentConfiguration: true, parentDelegateMatches: true } });
    }
  });
  it('requires paired evidence and detects either side being revoked', async () => {
    const { parent: _parent, ...childOnly } = pairedInput(); void _parent;
    expect(await inspectPhoenixAccount(childOnly)).toMatchObject({ configurationVerified: false, checks: { parentConfiguration: null, parentDelegateMatches: null } });
    expect(await inspectPhoenixAccount({ ...pairedInput(), parent: null })).toMatchObject({ configurationVerified: false, checks: { parentConfiguration: false } });
    for (const label of ['pair-after-revoke', 'pair-after-post-revoke-sync']) expect(await inspectPhoenixAccount(pairedInput(label))).toMatchObject({ configurationVerified: false, checks: { delegateMatches: false, parentDelegateMatches: false } });
    expect(await inspectPhoenixAccount({ ...pairedInput(), parent: pairedInput('pair-after-revoke').parent })).toMatchObject({ configurationVerified: false, checks: { delegateMatches: true, parentDelegateMatches: false } });
  });
  it('rejects a foreign parent and malformed parent account data', async () => {
    await expect(inspectPhoenixAccount({ ...pairedInput(), parent: native(pairSnapshot('separate-pair-after-setup').parent) })).rejects.toThrow('Parent');
    await expect(inspectPhoenixAccount({ ...pairedInput(), parent: { ...native(safe.parent), programOwner: safe.owner } })).rejects.toThrow('not a Phoenix');
    await expect(inspectPhoenixAccount({ ...pairedInput(), parent: { ...native(safe.parent), bytes: new Uint8Array(1) } })).rejects.toThrow('size');
  });
  it('requires owner-controlled parent evidence for a delegated shared-namespace child', async () => {
    expect(await inspectPhoenixAccount(input())).toMatchObject({ account: expected.account, owner: expected.owner, positionAuthority: expected.delegate, configurationVerified: false, executionEnabled: false, subaccountIndex: 1, checks: { identity: true, dedicatedConfiguration: true, collateralSweepDisabled: true, delegateSwapDisabled: true, delegateMatches: true } });
  });
  it('detects preference reset and owner revocation from real protocol snapshots', async () => {
    expect(await inspectPhoenixAccount(input('owner-sync-parent-capabilities'))).toMatchObject({ configurationVerified: false, checks: { collateralSweepDisabled: false } });
    expect(await inspectPhoenixAccount(input('owner-revoke-native-delegate'))).toMatchObject({ configurationVerified: false, checks: { delegateMatches: false } });
    expect(await inspectPhoenixAccount(input('owner-enable-sweep'))).toMatchObject({ configurationVerified: false, checks: { collateralSweepDisabled: false } });
  });
  it('rejects wrong program, executable, owner, embedded account and derived account identity', async () => {
    await expect(inspectPhoenixAccount({ ...input(), executable: true })).rejects.toThrow('not a Phoenix');
    await expect(inspectPhoenixAccount({ ...input(), programOwner: expected.owner })).rejects.toThrow('not a Phoenix');
    await expect(inspectPhoenixAccount({ ...input(), owner: expected.delegate })).rejects.toThrow('owner');
    await expect(inspectPhoenixAccount({ ...input(), account: expected.owner })).rejects.toThrow('identity');
    const mutated = input(); expect(mutated.bytes[155]).toBe(1); mutated.bytes[155] = 2;
    await expect(inspectPhoenixAccount(mutated)).rejects.toThrow('derived');
  });
  it('rejects corrupt discriminators, truncated maps and excessive capacity before SDK decoding', async () => {
    const invalid = input(); invalid.bytes[0] = (invalid.bytes[0] ?? 0) ^ 1;
    await expect(inspectPhoenixAccount(invalid)).rejects.toThrow();
    await expect(inspectPhoenixAccount({ ...input(), bytes: input().bytes.subarray(0, 100) })).rejects.toThrow('size');
    const capacity = input(); capacity.bytes.writeBigUInt64LE(100000000n, 232);
    await expect(inspectPhoenixAccount(capacity)).rejects.toThrow('entry map');
    const length = input(); length.bytes.writeBigUInt64LE(2n, 224);
    await expect(inspectPhoenixAccount(length)).rejects.toThrow('entry map');
  });
  it('does not attest delegation without an expected delegate or expose cold balances and positions', async () => {
    const { delegate: _delegate, ...withoutDelegate } = input(); void _delegate;
    const result = await inspectPhoenixAccount(withoutDelegate);
    expect(result.checks.delegateMatches).toBeNull();
    expect(result.configurationVerified).toBe(false);
    expect(result).not.toHaveProperty('positionLots');
    expect(result).not.toHaveProperty('margin');
    expect(result).not.toHaveProperty('isolationVerified');
  });
});

describe('server-only RPC configuration', () => {
  it('reads the pair in one finalized RPC view and requires a non-regressing context', async () => {
    const rpcValue = (value: z.infer<typeof nativeSnapshot>) => ({ owner: value.programOwner, executable: value.executable, data: [value.dataBase64, 'base64'] });
    let pair: unknown = { context: { slot: 440208001 }, value: [rpcValue(safe.parent), rpcValue(safe.child)] };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      return Response.json({ jsonrpc: '2.0', id: request.id, result: request.method === 'getAccountInfo'
        ? { context: { slot: 440208000 }, value: rpcValue(safe.child) } : pair });
    });
    vi.stubGlobal('fetch', fetcher);
    const reader = new PhoenixAccountReader('https://rpc.example/');
    expect(await reader.inspect(safeExpected)).toMatchObject({ configurationVerified: true, slot: '440208001' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const pairedRequest = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(pairedRequest).toMatchObject({ method: 'getMultipleAccounts', params: [[safe.parent.header.key, safe.child.header.key], { encoding: 'base64', minContextSlot: 440208000 }] });
    expect(pairedRequest.params[1].commitment ?? 'finalized').toBe('finalized');
    pair = { context: { slot: 440207999 }, value: [rpcValue(safe.parent), rpcValue(safe.child)] };
    await expect(reader.inspect(safeExpected)).rejects.toThrow('backwards');
    pair = { context: { slot: 440208001 }, value: [null, rpcValue(safe.child)] };
    expect(await reader.inspect(safeExpected)).toMatchObject({ configurationVerified: false, checks: { parentConfiguration: false } });
    pair = { context: { slot: 440208001 }, value: [rpcValue(safe.parent), null] };
    await expect(reader.inspect(safeExpected)).rejects.toThrow('no longer exists');
    pair = { context: { slot: 440208001 }, value: [rpcValue(safe.parent)] };
    await expect(reader.inspect(safeExpected)).rejects.toThrow();
  });
  it('reads through the actual Kit RPC method and verifies the runtime envelope', async () => {
    const rpcValue = { owner: input().programOwner, executable: false, data: [delegated.childAccount.dataBase64, 'base64'] };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => Response.json({ jsonrpc: '2.0', id: JSON.parse(String(init?.body)).id, result: { context: { slot: 440208000 }, value: JSON.parse(String(init?.body)).method === 'getMultipleAccounts' ? [null, rpcValue] : rpcValue } }));
    vi.stubGlobal('fetch', fetcher);
    const reader = new PhoenixAccountReader('https://rpc.example/');
    expect(await reader.inspect(expected)).toMatchObject({ configurationVerified: false, executionEnabled: false });
    const request = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(request).toMatchObject({ method: 'getAccountInfo', params: [expected.account, { encoding: 'base64' }] });
    expect(request.params[1].commitment ?? 'finalized').toBe('finalized');
    for (const value of [{ ...rpcValue, executable: undefined }, { ...rpcValue, data: [delegated.childAccount.dataBase64, 'base58'] }, { ...rpcValue, data: ['!!!!', 'base64'] }]) {
      fetcher.mockImplementation(async (_url, init) => Response.json({ jsonrpc: '2.0', id: JSON.parse(String(init?.body)).id, result: { context: { slot: 440208000 }, value } }));
      await expect(reader.inspect(expected)).rejects.toThrow();
    }
    fetcher.mockImplementation(async (_url, init) => Response.json({ jsonrpc: '2.0', id: JSON.parse(String(init?.body)).id, result: { context: {}, value: rpcValue } }));
    await expect(reader.inspect(expected)).rejects.toThrow();
  });
  it.each([
    { badMethod: 'getAccountInfo', jsonrpc: '1.0' },
    { badMethod: 'getAccountInfo', id: 'unrelated' },
    { badMethod: 'getMultipleAccounts', jsonrpc: '1.0' },
    { badMethod: 'getMultipleAccounts', id: 'unrelated' },
  ])('rejects synthetic paired inspection with an altered envelope: %j', async ({ badMethod, ...altered }) => {
    const rpcValue = (value: z.infer<typeof nativeSnapshot>) => ({ owner: value.programOwner, executable: value.executable, data: [value.dataBase64, 'base64'] });
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body));
      return Response.json({ jsonrpc: '2.0', id: request.id,
        ...(request.method === badMethod ? altered : {}),
        result: request.method === 'getAccountInfo'
          ? { context: { slot: 440208000 }, value: rpcValue(safe.child) }
          : { context: { slot: 440208001 }, value: [rpcValue(safe.parent), rpcValue(safe.child)] } });
    });
    vi.stubGlobal('fetch', fetcher);
    await expect(new PhoenixAccountReader('https://rpc.example/').inspect(safeExpected)).rejects.toThrow('Solana RPC');
    expect(fetcher).toHaveBeenCalledTimes(badMethod === 'getAccountInfo' ? 1 : 2);
  });
  it('validates each of two simultaneous inspection responses against its own request ID', async () => {
    const rpcValue = { owner: input().programOwner, executable: false, data: [delegated.childAccount.dataBase64, 'base64'] };
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => Response.json({ jsonrpc: '2.0', id: JSON.parse(String(init?.body)).id, result: { context: { slot: 440208000 }, value: JSON.parse(String(init?.body)).method === 'getMultipleAccounts' ? [null, rpcValue] : rpcValue } }));
    vi.stubGlobal('fetch', fetcher);
    const reader = new PhoenixAccountReader('https://rpc.example/');
    const results = await Promise.all([reader.inspect(expected), reader.inspect(expected)]);
    expect(results.every(value => value.executionEnabled === false)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });
  it('uses an explicit HTTPS RPC before a Helius key and has no automatic fallback', () => {
    expect(resolveSolanaRpcUrl({})).toBeNull();
    expect(resolveSolanaRpcUrl({ HELIUS_API_KEY: 'local-test-key' })).toBe('https://mainnet.helius-rpc.com/?api-key=local-test-key');
    expect(resolveSolanaRpcUrl({ SOLANA_RPC_URL: 'https://rpc.example/', HELIUS_API_KEY: 'local-test-key' })).toBe('https://rpc.example/');
    for (const url of ['http://rpc.example/', 'https://name:password@rpc.example/', 'invalid']) expect(() => resolveSolanaRpcUrl({ SOLANA_RPC_URL: url })).toThrow('SOLANA_RPC_URL');
  });
});

describe('namespace search over synthetic finalized RPC responses', () => {
  const occupied = { owner: safe.owner, executable: false, data: ['', 'base64'], lamports: 1, rentEpoch: 0, space: 0 };
  function rpc(handler: (count: number, requestIndex: number) => unknown, alteredEnvelope: (index: number) => object = () => ({})) {
    let index = 0;
    const requests: { method: string; params: [string[], Record<string, unknown>] }[] = [];
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const request = z.object({ id: z.string(), method: z.string(), params: z.tuple([z.array(z.string()), z.record(z.string(), z.unknown())]) }).parse(JSON.parse(String(init?.body)));
      requests.push(request);
      return Response.json({ jsonrpc: '2.0', id: request.id, ...alteredEnvelope(index), result: handler(request.params[0].length, index++) });
    });
    vi.stubGlobal('fetch', fetcher);
    return { reader: new PhoenixAccountReader('https://rpc.example/'), requests };
  }
  it('does not reuse mapped namespaces or either occupied half; checks up to 100 keys per read', async () => {
    const { reader, requests } = rpc((count, index) => ({ context: { slot: 500 + index }, value: Array.from({ length: count }, (_, offset) => index === 0 ? (offset % 2 === 0 ? occupied : null) : offset < 2 ? (offset === 1 ? occupied : null) : null) }));
    const excluded = new Set([1, 2]);
    const result = await reader.findUnusedNamespace(safe.owner, excluded);
    expect(result).toMatchObject({ owner: safe.owner, pdaIndex: 54, childIndex: 1, availabilitySlot: '501' });
    expect(requests).toHaveLength(2);
    expect(requests[0]?.params[0]).toHaveLength(100);
    expect(requests[1]?.params[0]).toHaveLength(96);
    for (const request of requests) {
      expect(request.method).toBe('getMultipleAccounts');
      expect(request.params[1]).toMatchObject({ encoding: 'base64', dataSlice: { offset: 0, length: 0 } });
      expect(request.params[1].commitment ?? 'finalized').toBe('finalized');
    }
    expect(requests[1]?.params[1].minContextSlot).toBe(500);
  });
  it.each(['exhausted', 'short', 'missing-slot', 'regression'])('fails closed on %s responses', async variant => {
    const { reader, requests } = rpc((count, index) => ({ context: variant === 'missing-slot' ? {} : { slot: variant === 'regression' ? 501 - index : 500 + index }, value: Array.from({ length: variant === 'short' ? count - 1 : count }, () => variant === 'regression' && index === 1 ? null : occupied) }));
    await expect(reader.findUnusedNamespace(safe.owner, new Set())).rejects.toThrow();
    expect(requests.length).toBeLessThanOrEqual(2);
  });
  it.each([
    { badIndex: 0, jsonrpc: '1.0' },
    { badIndex: 0, id: 'unrelated' },
    { badIndex: 1, jsonrpc: '1.0' },
    { badIndex: 1, id: 'unrelated' },
  ])('fails closed on synthetic namespace search with an altered envelope: %j', async ({ badIndex, ...altered }) => {
    const { reader, requests } = rpc((count, index) => ({ context: { slot: 500 + index }, value: Array.from({ length: count }, () => index === badIndex ? null : occupied) }), index => index === badIndex ? altered : {});
    await expect(reader.findUnusedNamespace(safe.owner, new Set())).rejects.toThrow('Solana RPC namespace read failed');
    expect(requests).toHaveLength(badIndex + 1);
  });
  it('does not issue an RPC read when all indices are reserved', async () => {
    const { reader, requests } = rpc(() => { throw new Error('unexpected'); });
    await expect(reader.findUnusedNamespace(safe.owner, new Set(Array.from({ length: 100 }, (_, index) => index + 1)))).rejects.toThrow('No unused');
    expect(requests).toHaveLength(0);
  });
});
