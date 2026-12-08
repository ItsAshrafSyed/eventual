import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { getTransactionDecoder, getCompiledTransactionMessageDecoder } from '@solana/kit';
import { ACCOUNT_DISCRIMINANTS, HAWKEYE_PROGRAM_ADDRESS, decodeActiveTraderBuffer, decodeGlobalTraderIndex, NATIVE_SOL_ASSET_INDEX, PHOENIX_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import { PhoenixAccountReader, requireNativeExposureEvidence } from './phoenix-account.ts';
import { arenaAddresses } from './phoenix-snapshot.ts';

const pos = z.object({ baseLotPosition: z.string(), virtualQuoteLotPosition: z.string(), cumulativeFundingSnapshot: z.string(), accumulatedFundingForActivePosition: z.string(), positionSequenceNumber: z.number() });
const stage = z.object({ label: z.string(), accounts: z.record(z.string(), z.object({ owner: z.string(), executable: z.boolean(), gzipBase64: z.string() })), expected: z.record(z.string(), z.object({ source: z.enum(['hot', 'cold']), collateral: z.string(), position: pos.nullable() })) });
const fixture = z.object({ completed: z.literal(true), evidence: z.literal('LOCAL_LITESVM_ONLY'), externalTransactionsSubmitted: z.literal(0), checkedAt: z.iso.datetime(), sourceCommit: z.literal('84e95e5946aae60d4911ec509d43c1c27d5d3a62'), sourceArchiveSha256: z.literal('76606d47327a01302de7157ca15457d5e72649200d98a664eefb2376bfce6426'), binaries: z.tuple([z.object({ program: z.literal('eternal'), bytes: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/) }), z.object({ program: z.literal('ember'), bytes: z.number().int().positive(), sha256: z.string().regex(/^[a-f0-9]{64}$/) })]), owner: z.string(), delegate: z.string(), child: z.string(), parent: z.string(), addresses: z.object({ globalConfig: z.string(), perpAssetMap: z.string(), globalTraderIndex: z.tuple([z.string()]), activeTraderBuffer: z.tuple([z.string()]) }), stages: z.tuple([stage, stage]) }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-native-snapshot.json', import.meta.url), 'utf8')));
const { owner, delegate, child, parent, addresses } = fixture;
const identity = { owner, account: child, delegate };
const { globalConfig, perpAssetMap, globalTraderIndex: [gti], activeTraderBuffer: [atb] } = addresses;
type WireAccount = { owner: string; executable: boolean; bytes: Buffer };
function wireStage(index: 0 | 1) {
  return new Map<string, WireAccount>(Object.entries(fixture.stages[index].accounts).map(([key, value]) => [key, { owner: value.owner, executable: value.executable, bytes: gunzipSync(Buffer.from(value.gzipBase64, 'base64')) }]));
}
function account(accounts: Map<string, WireAccount>, key: string) {
  const value = accounts.get(key);
  if (!value) throw new Error('Missing local fixture data');
  return value;
}
const requestSchema = z.object({ id: z.string(), method: z.literal('getMultipleAccounts'), params: z.tuple([z.array(z.string()), z.record(z.string(), z.unknown())]) });
const marginRequestSchema = z.object({ id: z.string(), method: z.enum(['getLatestBlockhash', 'simulateTransaction']), params: z.array(z.unknown()) });
function mockRpc({ discovery = wireStage(0), final = wireStage(1), transform = (data: object) => data, marginReply }: { discovery?: Map<string, WireAccount>; final?: Map<string, WireAccount>; transform?: (data: object, index: number) => object | Response; marginReply?: (request: z.infer<typeof marginRequestSchema>) => Response } = {}) {
  const requests: z.infer<typeof requestSchema>[] = [];
  const marginRequests: { request: z.infer<typeof marginRequestSchema>; signal: AbortSignal | null | undefined }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    if (marginReply) {
      const marginRequest = marginRequestSchema.safeParse(JSON.parse(String(init?.body)));
      if (marginRequest.success) {
        marginRequests.push({ request: marginRequest.data, signal: init?.signal });
        return marginReply(marginRequest.data);
      }
    }
    const request = requestSchema.parse(JSON.parse(String(init?.body)));
    const index = requests.push(request) - 1;
    const selected = index === 0 ? discovery : final;
    const result = transform({ id: request.id, jsonrpc: '2.0', result: { context: { slot: 100 + index }, value: request.params[0].map(key => {
      const value = selected.get(key);
      return value ? { owner: value.owner, executable: value.executable, data: [value.bytes.toString('base64'), 'base64'] } : null;
    }) } }, index);
    return result instanceof Response ? result : Response.json(result);
  }));
  return { reader: new PhoenixAccountReader('https://rpc.example/'), requests, marginRequests };
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('native paired finalized snapshots from actual local VM bytes', () => {
  it.each([0, 1] as const)('matches SDK harness hot/cold authoritative state and native positions for stage %s', async index => {
    const { reader, requests } = mockRpc({ final: wireStage(index) });
    const result = await reader.snapshot(identity);
    expect(result).toMatchObject({ commitment: 'finalized', slot: '101', executionEnabled: false, configurationVerified: true });
    expect(requests.map(request => request.params[0])).toEqual([[globalConfig, gti, atb, child], [globalConfig, perpAssetMap, gti, atb, child, parent]]);
    expect(result.snapshot).toMatchObject({ exchange: { phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS, globalConfigurationAddress: globalConfig, perpAssetMap, globalTraderIndex: [gti], activeTraderBuffer: [atb] }, readAccounts: requests[1]?.params[0] });
    expect(requests[1]?.params[1]).toMatchObject({ encoding: 'base64', minContextSlot: 100 });
    for (const request of requests) expect(request.params[1].commitment ?? 'finalized').toBe('finalized');
    for (const actual of [result.snapshot.child, result.snapshot.parent]) {
      if (!actual) throw new Error('Missing paired trader');
      const expected = fixture.stages[index].expected[actual.account];
      if (!expected) throw new Error('Missing independent result');
      expect(actual.source).toBe(expected.source);
      expect(actual.quoteCollateralLots).toBe(expected.collateral);
      if (expected.position) {
        expect(actual.positions).toHaveLength(1);
        expect(actual.positions[0]).toMatchObject({ symbol: 'BTC', baseLots: expected.position.baseLotPosition, virtualQuoteLots: expected.position.virtualQuoteLotPosition, cumulativeFundingSnapshot: expected.position.cumulativeFundingSnapshot, accumulatedFundingForActivePosition: expected.position.accumulatedFundingForActivePosition, positionSequenceNumber: expected.position.positionSequenceNumber, restingOrders: { totalNonReduceOnlyBidBaseLots: 10 } });
        expect(actual.nativeMargin.kind).toBe('unavailable');
      } else {
        expect(actual.positions).toEqual([]);
        expect(actual.nativeMargin).toMatchObject({ kind: 'unavailable' });
      }
    }
    expect(() => JSON.stringify(result)).not.toThrow();
  });
  it('does not merge corrupted or empty stale cold positions into a hot trader', async () => {
    const hot = wireStage(1);
    const bytes = account(hot, child).bytes;
    bytes.writeBigInt64LE(0n, 88); // stale collateral
    bytes.writeBigUInt64LE(0n, 224); // stale positions
    bytes.fill(0, 240);
    const { reader } = mockRpc({ final: hot });
    expect((await reader.snapshot(identity)).snapshot.child).toMatchObject({ source: 'hot', quoteCollateralLots: '1999648250', positions: [{ baseLots: '100' }] });
  });
  it('preserves native spot/locked-deposit extensions and refuses quote-only margin for them', async () => {
    const final = wireStage(0);
    const bytes = account(final, parent).bytes;
    bytes.writeBigUInt64LE(2n, 224);
    bytes.writeUInt32LE(NATIVE_SOL_ASSET_INDEX, 240);
    bytes.writeBigUInt64LE(9_876_543_210_123_456_789n, 248);
    bytes.writeBigUInt64LE(11n, 256);
    bytes.writeUInt32LE(0xffff0001, 280);
    bytes.writeBigUInt64LE(100n, 288);
    bytes.writeBigUInt64LE(25n, 296);
    bytes.writeBigUInt64LE(1n, 304);
    const { reader } = mockRpc({ final });
    expect((await reader.snapshot(identity)).snapshot.parent).toMatchObject({
      source: 'cold', spotCollaterals: [{ assetIndex: NATIVE_SOL_ASSET_INDEX, balance: '9876543210123456789', maxPerTraderBalanceOverride: '11' }],
      lockedDeposit: { lockedQuoteLots: '100', consumedQuoteLots: '25', isIsolated: true }, nativeMargin: { kind: 'unavailable' },
    });
  });
  it.each(['id', 'version'] as const)('rejects mismatched %s in the final RPC envelope', async variant => {
    const { reader, requests } = mockRpc({ transform: (response, index) => index === 0 ? response : { ...response, ...(variant === 'id' ? { id: 'foreign' } : { jsonrpc: '1.0' }) } });
    await expect(reader.snapshot(identity)).rejects.toThrow('Solana RPC snapshot read failed');
    expect(requests).toHaveLength(2);
  });
  it.each([1, 2])('always reads registered arenas but exposes the active instruction prefix (active count %s)', async active => {
    const cold = wireStage(0);
    async function overflow(headerKey: string, seed: 'global_trader_index' | 'active_trader_buffer', kind: string) {
      account(cold, headerKey).bytes.writeUInt16LE(2, 52);
      account(cold, headerKey).bytes.writeUInt16LE(active, 54);
      const [, key] = await arenaAddresses(seed, 2);
      const discriminant = ACCOUNT_DISCRIMINANTS[kind];
      if (!key || !discriminant) throw new Error('Missing overflow identity');
      const header = Buffer.alloc(32); header.set(discriminant); header.writeUInt16LE(1, 8);
      cold.set(key, { owner: PHOENIX_PROGRAM_ADDRESS, executable: false, bytes: header });
      return key;
    }
    const gtiOverflow = await overflow(gti, 'global_trader_index', 'GLOBAL_TRADER_INDEX_ARENA_HEADER');
    const atbOverflow = await overflow(atb, 'active_trader_buffer', 'ACTIVE_TRADER_BUFFER_ARENA_HEADER');
    const { reader, requests } = mockRpc({ discovery: cold, final: cold });
    const { snapshot } = await reader.snapshot(identity);
    expect(snapshot.child.source).toBe('cold');
    expect(snapshot.exchange.globalTraderIndex).toEqual(active === 1 ? [gti] : [gti, gtiOverflow]);
    expect(snapshot.exchange.activeTraderBuffer).toEqual(active === 1 ? [atb] : [atb, atbOverflow]);
    expect(snapshot.readAccounts).toEqual([globalConfig, perpAssetMap, gti, gtiOverflow, atb, atbOverflow, child, parent]);
    expect(requests[1]?.params[0]).toEqual(snapshot.readAccounts);
  });
  it.each(['identity', 'missing', 'owner', 'traderSize', 'countChanged', 'oldSlot', 'shortPair', 'badHeader', 'hotBit', 'gtiBit', 'orphanNode', 'unknownHot', 'unknownCold', 'duplicateCold'] as const)('fails closed on malformed %s', async variant => {
    const discovery = wireStage(0);
    const final = wireStage(variant === 'unknownCold' || variant === 'duplicateCold' ? 0 : 1);
    const childBytes = account(final, child).bytes;
    const gtiBytes = account(final, gti).bytes;
    const atbBytes = account(final, atb).bytes;
    const entry = decodeGlobalTraderIndex([gtiBytes]).entries.find(item => item.trader === child);
    const position = decodeActiveTraderBuffer([atbBytes]).entries.find(item => item.id.traderId === entry?.nodeIndex);
    switch (variant) {
      case 'identity': childBytes.fill(0, 24, 56); break;
      case 'missing': final.delete(parent); break;
      case 'owner': account(final, atb).owner = owner; break;
      case 'traderSize': account(final, child).bytes = Buffer.alloc(65537); break;
      case 'countChanged': gtiBytes.writeUInt16LE(2, 52); break;
      case 'badHeader': account(discovery, gti).bytes.writeUInt8(0, 0); break;
      case 'hotBit': childBytes.writeUInt32LE(childBytes.readUInt32LE(96) & ~1, 96); break;
      case 'gtiBit': if (entry) gtiBytes.writeUInt32LE(0, 96 + (entry.nodeIndex - 1) * 64 + 56); break;
      case 'orphanNode': if (position) atbBytes.writeUInt32LE(0xffffffff, 96 + (position.nodeIndex - 1) * 88 + 16); break;
      case 'unknownHot': if (position) atbBytes.writeUInt32LE(0xff000001, 96 + (position.nodeIndex - 1) * 88 + 20); break;
      case 'unknownCold': childBytes.writeBigUInt64LE(1n, 224); childBytes.writeUInt32LE(0xff000001, 240); break;
      case 'duplicateCold': account(final, parent).bytes.writeBigUInt64LE(2n, 224); break;
    }
    const { reader } = mockRpc({ discovery, final, transform: (response, index) => {
      if (index === 1 && variant === 'oldSlot') return { ...response, result: { context: { slot: 99 }, value: [] } };
      if (index === 1 && variant === 'shortPair') return { ...response, result: { context: { slot: 101 }, value: [] } };
      return response;
    } });
    await expect(reader.snapshot(identity)).rejects.toThrow();
  });
  it('rejects a discovered count exceeding RPC atomic limit without chunking', async () => {
    const discovery = wireStage(0);
    account(discovery, gti).bytes.writeUInt16LE(100, 52);
    const { reader, requests } = mockRpc({ discovery });
    await expect(reader.snapshot(identity)).rejects.toThrow('Too many accounts');
    expect(requests).toHaveLength(1);
  });
  it('preserves a u64 final slot beyond the safe JavaScript integer range', async () => {
    const { reader } = mockRpc({ transform: (response, index) => index === 0 ? response : new Response(JSON.stringify(response).replace('"slot":101', '"slot":18446744073709551615')) });
    expect((await reader.snapshot(identity)).snapshot.slot).toBe('18446744073709551615');
  });
  it.each(['-0', '101.0', '101e0', '18446744073709549568.5'])('rejects noncanonical numeric slot %s before Kit can round it', async token => {
    const { reader } = mockRpc({ transform: (response, index) => index === 0 ? response : new Response(JSON.stringify(response).replace('"slot":101', `"slot":${token}`)) });
    await expect(reader.snapshot(identity)).rejects.toThrow('Solana RPC snapshot read failed');
  });
  it.each(['slotsUsed', 'tombstones', 'short', 'oversized', 'discriminant', 'owner', 'pointer'] as const)('rejects malformed asset map %s', async variant => {
    const final = wireStage(0);
    const map = account(final, perpAssetMap);
    switch (variant) {
      case 'slotsUsed': map.bytes.writeUInt32LE(1025, 32); break;
      case 'tombstones': map.bytes.writeUInt32LE(map.bytes.readUInt32LE(32) + 1, 36); break;
      case 'short': map.bytes = map.bytes.subarray(0, -1); break;
      case 'oversized': map.bytes = Buffer.concat([map.bytes, Buffer.alloc(1)]); break;
      case 'discriminant': map.bytes.writeUInt8(0, 0); break;
      case 'owner': map.owner = owner; break;
      case 'pointer': account(final, globalConfig).bytes.fill(0, 360, 392); break;
    }
    const { reader } = mockRpc({ final });
    await expect(reader.snapshot(identity)).rejects.toThrow();
  });
  it('rejects unsupported quote precision before computing any SDK margin', async () => {
    const final = wireStage(0);
    account(final, globalConfig).bytes.writeUInt8(9, 505);
    const { reader } = mockRpc({ final });
    await expect(reader.snapshot(identity)).rejects.toThrow('Unsupported Phoenix quote lot precision');
  });
  it('rejects a full response larger than the bounded stream budget', async () => {
    const next = vi.fn(() => new Uint8Array(16 * 1024 * 1024));
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(new ReadableStream({ pull(controller) {
      calls += 1; controller.enqueue(next()); if (calls === 4) controller.close();
    } }))));
    await expect(new PhoenixAccountReader('https://rpc.example/').snapshot(identity)).rejects.toThrow('Solana RPC snapshot read failed');
    expect(calls).toBeLessThanOrEqual(4);
  });
});

describe('production Hawkeye integration over replayed RPC responses', () => {
  const raw = z.object({ before: z.object({ returnData: z.string() }), after: z.object({ returnData: z.string() }), asset: z.object({ returnData: z.string() }) }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-hawkeye-vm.json', import.meta.url), 'utf8')));
  type Request = z.infer<typeof marginRequestSchema>;
  function simulation(request: Request) {
    const wire = z.string().parse(request.params[0]);
    const tx = getTransactionDecoder().decode(Buffer.from(wire, 'base64'));
    expect(Object.values(tx.signatures)).toEqual([null]);
    const msg = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
    if (msg.version !== 0) throw new Error('Expected v0 transaction');
    const view = msg.instructions[1];
    if (!view || !view.data) throw new Error('Missing Hawkeye view');
    expect(msg.instructions).toHaveLength(2);
    expect(msg.staticAccounts[view.programAddressIndex]).toBe(HAWKEYE_PROGRAM_ADDRESS);
    const keys = view.accountIndices?.map(index => msg.staticAccounts[index]) ?? [];
    expect(keys.slice(0, -1)).toEqual([PHOENIX_PROGRAM_ADDRESS, globalConfig, gti, atb, perpAssetMap]);
    return { account: keys.at(-1), assetView: view.data.length === 16 };
  }
  function response(request: Request, value: unknown, slot: number) {
    return Response.json({ jsonrpc: '2.0', id: request.id, result: { context: { slot }, value } });
  }
  const simulationValue = (encoded: string) => ({ err: null, returnData: { programId: HAWKEYE_PROGRAM_ADDRESS, data: [encoded, 'base64'] } });
  const latest = { blockhash: '11111111111111111111111111111111', lastValidBlockHeight: 1000 };
  it.each([1, 2])('retries %s lagging finalized asset-view responses without weakening its bank floor', async failures => {
    let assetReads = 0;
    const { reader, marginRequests } = mockRpc({ marginReply: request => {
      if (request.method === 'getLatestBlockhash') return response(request, latest, 102);
      const view = simulation(request);
      if (view.assetView && assetReads++ < failures) return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32016, message: 'Minimum context slot has not been reached', data: { contextSlot: 101 } } });
      return response(request, simulationValue(view.assetView ? raw.asset.returnData : raw.after.returnData), 104);
    } });
    const result = await reader.snapshot({ ...identity, assetId: 0 });
    expect(assetReads).toBe(failures + 1);
    expect(result.snapshot.child.nativeAssetMargins[0]).toMatchObject({ kind: 'available', slot: '104', assetId: 0 });
    const attempts = marginRequests.filter(({ request }) => request.method === 'simulateTransaction' && simulation(request).assetView);
    expect(new Set(attempts.map(({ request }) => request.params[0])).size).toBe(1);
    for (const { request, signal } of attempts) {
      expect(signal).toBe(marginRequests[0]?.signal);
      expect(z.object({ commitment: z.string().optional() }).parse(request.params[1]).commitment ?? 'finalized').toBe('finalized');
      expect(request.params[1]).toMatchObject({ minContextSlot: 102, sigVerify: false, replaceRecentBlockhash: true });
    }
  });
  it('caps lagging finalized view reads at three attempts and retains unavailable margin', async () => {
    let assetReads = 0;
    const { reader } = mockRpc({ marginReply: request => {
      if (request.method === 'getLatestBlockhash') return response(request, latest, 102);
      const view = simulation(request);
      if (view.assetView) {
        assetReads++;
        return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32016, message: 'Minimum context slot has not been reached', data: { contextSlot: 101 } } });
      }
      return response(request, simulationValue(raw.after.returnData), 104);
    } });
    const result = await reader.snapshot({ ...identity, assetId: 0 });
    expect(assetReads).toBe(3);
    expect(result.snapshot.child.nativeAssetMargins[0]).toMatchObject({ kind: 'unavailable' });
  });
  it.each(['HTTP 429', 'other RPC error', 'native failure', 'invalid return data'] as const)('does not retry %s as finalized bank lag', async variant => {
    let assetReads = 0;
    const { reader } = mockRpc({ marginReply: request => {
      if (request.method === 'getLatestBlockhash') return response(request, latest, 102);
      const view = simulation(request);
      if (view.assetView) {
        assetReads++;
        if (variant === 'HTTP 429') return new Response('Rate limited', { status: 429 });
        if (variant === 'other RPC error') return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32005, message: 'Node is unhealthy' } });
        if (variant === 'native failure') return response(request, { err: 'AccountNotFound' }, 104);
        return response(request, simulationValue('AA=='), 104);
      }
      return response(request, simulationValue(raw.after.returnData), 104);
    } });
    const result = await reader.snapshot({ ...identity, assetId: 0 });
    expect(assetReads).toBe(1);
    expect(result.snapshot.child.nativeAssetMargins[0]).toMatchObject({ kind: 'unavailable' });
  });
  it('aborts a lag backoff using the original shared snapshot deadline', async () => {
    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    let assetReads = 0;
    const { reader, marginRequests } = mockRpc({ marginReply: request => {
      if (request.method === 'getLatestBlockhash') return response(request, latest, 102);
      const view = simulation(request);
      if (view.assetView) {
        assetReads++;
        setTimeout(() => controller.abort(), 100);
        return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32016, message: 'Minimum context slot has not been reached', data: { contextSlot: 101 } } });
      }
      return response(request, simulationValue(raw.after.returnData), 104);
    } });
    const result = await reader.snapshot({ ...identity, assetId: 0 });
    expect(assetReads).toBe(1);
    expect(result.snapshot.child.nativeAssetMargins[0]).toMatchObject({ kind: 'unavailable' });
    for (const { signal } of marginRequests) expect(signal).toBe(controller.signal);
  });
  it('queries both portfolio scopes and the target asset using exact finalized floors and one deadline', async () => {
    const views: { account: string | undefined; assetView: boolean }[] = [];
    const { reader, marginRequests } = mockRpc({ marginReply: request => {
      if (request.method === 'getLatestBlockhash') return response(request, latest, 102);
      const view = simulation(request);
      views.push(view);
      return response(request, simulationValue(view.assetView ? raw.asset.returnData : raw.after.returnData), 104);
    } });
    const result = await reader.snapshot({ ...identity, assetId: 0 });
    expect(views).toEqual(expect.arrayContaining([{ account: child, assetView: false }, { account: parent, assetView: false }, { account: child, assetView: true }]));
    expect(marginRequests).toHaveLength(4);
    expect(marginRequests[0]?.request.params[0]).toMatchObject({ minContextSlot: 101 });
    for (const { request, signal } of marginRequests) {
      expect(signal).toBe(marginRequests[0]?.signal);
      const config = request.params[request.method === 'getLatestBlockhash' ? 0 : 1];
      expect(z.object({ commitment: z.string().optional() }).parse(config).commitment ?? 'finalized').toBe('finalized');
      if (request.method === 'simulateTransaction') expect(config).toMatchObject({ minContextSlot: 102, sigVerify: false, replaceRecentBlockhash: true, encoding: 'base64' });
    }
    expect(result.snapshot.slot).toBe('101');
    expect(result.snapshot.child.nativeMargin).toMatchObject({ kind: 'available', account: child, slot: '104', totals: { initialMarginQuoteLots: '50000000' } });
    expect(result.snapshot.parent?.nativeMargin).toMatchObject({ kind: 'available', account: parent, slot: '104' });
    expect(result.snapshot.child.nativeAssetMargins).toMatchObject([{ kind: 'available', account: child, assetId: 0, symbol: 'BTC', slot: '104', totals: { baseLots: '100' } }]);
    expect(result.snapshot.markets).toEqual(expect.arrayContaining([expect.objectContaining({ symbol: 'BTC', assetId: 0, tickSize: '100', baseLotsDecimals: 4, marketAccount: 'FQKqynzMoUZUzNMhbnaQ9tfAJ212FrRE7C95n9hsrp6D' })]));
    expect(() => requireNativeExposureEvidence({ observation: result, assetId: 0, symbol: 'BTC', now: Date.now(), verifiedCanonicalTokenMintKey: result.snapshot.canonicalTokenMintKey })).toThrow('observations disagree');
  });
  it.each(['blockhash regression', 'simulation regression', 'fractional slot', 'unsafe request slot', 'wrong program'] as const)('keeps native positions but makes margin unavailable on %s', async variant => {
    const { reader, marginRequests } = mockRpc({ marginReply: request => {
      if (request.method === 'getLatestBlockhash') {
        if (variant === 'unsafe request slot') return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { context: { slot: 102 }, value: latest } }).replace('"slot":102', '"slot":18446744073709551615'));
        return response(request, latest, variant === 'blockhash regression' ? 100 : 102);
      }
      const value = simulationValue(raw.after.returnData);
      if (variant === 'wrong program') value.returnData.programId = PHOENIX_PROGRAM_ADDRESS;
      if (variant === 'fractional slot') return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { context: { slot: 104 }, value } }).replace('"slot":104', '"slot":104.0'));
      return response(request, value, variant === 'simulation regression' ? 101 : 104);
    } });
    const result = await reader.snapshot(identity);
    expect(result.snapshot.child.positions).toMatchObject([{ baseLots: '100' }]);
    expect(result.snapshot.child.nativeMargin.kind).toBe('unavailable');
    expect(result.snapshot.parent?.nativeMargin.kind).toBe('unavailable');
    expect(result.snapshot.child.nativeAssetMargins[0]?.kind).toBe('unavailable');
    expect(marginRequests.length).toBeLessThanOrEqual(4);
  });
  it('gates exposure on paired fresh healthy quote-only evidence with the independently verified mint', async () => {
    const { reader } = mockRpc({ final: wireStage(0), marginReply: request => {
      if (request.method === 'getLatestBlockhash') return response(request, latest, 102);
      const { account: target, assetView } = simulation(request);
      const expected = fixture.stages[0].expected[target ?? ''];
      if (!expected) throw new Error('Missing account fixture');
      // Synthetic evidence isolates gate behavior; actual VM returns are covered by the decoder tests.
      const bytes = Buffer.from(assetView ? raw.asset.returnData : raw.before.returnData, 'base64');
      if (assetView) {
        bytes[14] = 0;
        bytes.fill(0, 24, 40); // flat position
      } else for (const offset of [16, 24, 32, 40]) bytes.writeBigInt64LE(BigInt(expected.collateral), offset);
      return response(request, simulationValue(bytes.toString('base64')), 104);
    } });
    const observation = await reader.snapshot({ ...identity, assetId: 0 });
    const input = { observation, assetId: 0, symbol: 'BTC', now: Date.now(), verifiedCanonicalTokenMintKey: observation.snapshot.canonicalTokenMintKey };
    expect(requireNativeExposureEvidence(input).market.symbol).toBe('BTC');
    for (const changed of [
      { ...input, now: input.now + 60_000 },
      { ...input, symbol: 'ETH' },
      { ...input, verifiedCanonicalTokenMintKey: owner },
      { ...input, observation: { ...observation, configurationVerified: false } },
    ]) expect(() => requireNativeExposureEvidence(changed)).toThrow();
    const snapshot = observation.snapshot;
    if (!snapshot.parent) throw new Error('Expected paired parent');
    const isolated = { ...input, observation: { ...observation, pdaIndex: 0 } };
    for (const state of [snapshot.child, snapshot.parent]) {
      const flags = state.stateFlags;
      for (const permission of [1 << 3, 1 << 4, 1 << 5]) {
        state.stateFlags = flags & ~permission;
        expect(() => requireNativeExposureEvidence(isolated)).toThrow('required to increase exposure');
      }
      state.stateFlags = flags;
    }
    expect(requireNativeExposureEvidence(isolated).market.symbol).toBe('BTC');
    const parentMargin = snapshot.parent.nativeMargin;
    if (parentMargin.kind !== 'available') throw new Error('Expected margin');
    for (const baseLots of ['1', '0']) {
      snapshot.parent.positions.push({ assetId: 0, symbol: 'BTC', baseLots, virtualQuoteLots: '0', cumulativeFundingSnapshot: '0', accumulatedFundingForActivePosition: '0', positionSequenceNumber: 1,
        restingOrders: baseLots === '0' ? { lowestAsk: 0, askOrdersHead: null, highestBid: 1, bidOrdersHead: 1, totalNonReduceOnlyAskBaseLots: 0, totalReduceOnlyAskBaseLots: 0, totalNonReduceOnlyBidBaseLots: 1, totalReduceOnlyBidBaseLots: 0 } : null });
      parentMargin.totals.positionCount = 1;
      expect(() => requireNativeExposureEvidence(input)).toThrow('Parent position or orders');
      snapshot.parent.positions.length = 0;
      parentMargin.totals.positionCount = 0;
    }
    parentMargin.totals.riskState.label = 'unhealthy';
    expect(() => requireNativeExposureEvidence(input)).toThrow('risk state');
    parentMargin.totals.riskState.label = 'healthy';
    snapshot.child.spotCollaterals.push({ assetIndex: NATIVE_SOL_ASSET_INDEX, balance: '1', maxPerTraderBalanceOverride: null });
    expect(() => requireNativeExposureEvidence(input)).toThrow('collateral');
  });
});
