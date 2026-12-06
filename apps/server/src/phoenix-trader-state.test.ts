import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { createPhoenixClient } from '@ellipsis-labs/rise';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchPhoenixTraderState, projectPhoenixTraderState } from './phoenix-trader-state.ts';
afterEach(() => vi.unstubAllGlobals());

const fixture = z.object({ authority: z.string(), wireSnapshot: z.object({
  authority: z.string(), traderPdaIndex: z.number(), slot: z.number(), slotIndex: z.number(),
  snapshot: z.object({ subaccounts: z.array(z.object({ subaccountIndex: z.number(), sequence: z.number(), collateral: z.string(), positions: z.array(z.unknown()).optional(), margin: z.unknown().optional() })) }),
}) }).parse(JSON.parse(readFileSync(new URL('../../../probes/fixtures/phoenix-trader-state.json', import.meta.url), 'utf8')));
const input = { response: fixture.wireSnapshot, owner: fixture.authority, pdaIndex: 0, subaccountIndex: 0, receivedAt: 1800000000000 };
const account = fixture.wireSnapshot.snapshot.subaccounts[0];
if (!account) throw new Error('Missing public snapshot fixture');
const responseWith = (accounts: unknown[]) => ({ ...fixture.wireSnapshot, snapshot: { subaccounts: accounts } });

describe('read-only Phoenix trader snapshots', () => {
  it('uses the actual SDK transport while retaining missing-field detection', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(fixture.wireSnapshot)));
    vi.stubGlobal('fetch', fetch);
    const client = createPhoenixClient({ apiUrl: 'https://phoenix.example', auth: false, rateLimitRetry: false, exchangeMetadata: { stream: false, rpc: { enabled: false } } });
    try {
      expect(projectPhoenixTraderState({ ...input, response: await fetchPhoenixTraderState(client.api, input.owner, 0) }).collateralQuoteLots).toBe('18991581');
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch.mock.calls[0]?.[0]).toBe(`https://phoenix.example/v1/trader/state/${input.owner}?traderPdaIndex=0`);
      const missing = { subaccountIndex: account.subaccountIndex, sequence: account.sequence, collateral: account.collateral };
      fetch.mockResolvedValueOnce(new Response(JSON.stringify(responseWith([missing]))));
      const raw = await fetchPhoenixTraderState(client.api, input.owner, 0);
      expect(projectPhoenixTraderState({ ...input, response: raw })).toMatchObject({ positions: null, positionCoverage: 'unavailable' });
      fetch.mockResolvedValueOnce(new Response('{}', { status: 503 }));
      await expect(fetchPhoenixTraderState(client.api, input.owner, 0)).rejects.toThrow('unavailable');
      const cancel = vi.fn();
      fetch.mockResolvedValueOnce(new Response(new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); }, cancel,
      })));
      await expect(fetchPhoenixTraderState(client.api, input.owner, 0)).rejects.toThrow('size limit');
      expect(cancel).toHaveBeenCalledOnce();
    } finally { client.dispose(); }
  });
  it('projects actual public HTTP fields without claiming finalized positions', () => {
    expect(projectPhoenixTraderState(input)).toMatchObject({ source: 'phoenix-http', finality: 'provider-reported', providerAt: null,
      collateralQuoteLots: '18991581', positions: null, positionCoverage: 'unavailable', margin: { effectiveCollateral: { ui: '18.991581', decimals: 6 } }, executionEnabled: false });
    expect(projectPhoenixTraderState({ ...input, subaccountIndex: 1 }).collateralQuoteLots).toBe('0');
    expect(projectPhoenixTraderState({ ...input, response: responseWith([{ ...account, positions: [] }]) })).toMatchObject({ positions: [], positionCoverage: 'available' });
  });
  it('rejects wrong owners, PDAs, missing subaccounts and duplicate accounts', () => {
    expect(() => projectPhoenixTraderState({ ...input, owner: '11111111111111111111111111111111' })).toThrow();
    expect(() => projectPhoenixTraderState({ ...input, pdaIndex: 1 })).toThrow();
    expect(() => projectPhoenixTraderState({ ...input, subaccountIndex: 99 })).toThrow();
    expect(() => projectPhoenixTraderState({ ...input, response: responseWith([account, account]) })).toThrow();
  });
  it('keeps large signed native quantities exact in explicitly synthetic position cases', () => {
    const position = { symbol: 'SOL', positionSequenceNumber: '100', basePositionLots: '-9007199254740993', entryPriceTicks: '150000',
      virtualQuotePositionLots: '9007199254740994', unsettledFundingQuoteLots: '-1', accumulatedFundingQuoteLots: '2' };
    const result = projectPhoenixTraderState({ ...input, response: responseWith([{ ...account, positions: [position] }]) });
    expect(result.positions?.[0]).toEqual(position);
    expect(() => projectPhoenixTraderState({ ...input, response: responseWith([{ ...account, positions: [position, position] }]) })).toThrow();
    expect(() => projectPhoenixTraderState({ ...input, response: responseWith([{ ...account, positions: [{ ...position, basePositionLots: '1e5' }] }]) })).toThrow();
  });
  it('keeps missing or errored margin unknown and rejects malformed exact values', () => {
    const withoutMargin = { subaccountIndex: account.subaccountIndex, sequence: account.sequence, collateral: account.collateral, positions: account.positions };
    expect(projectPhoenixTraderState({ ...input, response: responseWith([withoutMargin]) })).toMatchObject({ margin: null, marginStatus: 'unavailable' });
    expect(projectPhoenixTraderState({ ...input, response: responseWith([{ ...account, marginError: '' }]) })).toMatchObject({ margin: null, marginStatus: 'unavailable' });
    expect(() => projectPhoenixTraderState({ ...input, response: responseWith([{ ...account, collateral: 'NaN' }]) })).toThrow();
    expect(() => projectPhoenixTraderState({ ...input, response: { ...fixture.wireSnapshot, slot: Number.MAX_SAFE_INTEGER + 1 } })).toThrow();
    expect(() => projectPhoenixTraderState({ ...input, receivedAt: NaN })).toThrow();
  });
});
