import { z } from 'zod';
import type { PhoenixClient } from '@ellipsis-labs/rise';
import { ownerSchema } from './security.ts';

const signedLots = z.string().regex(/^-?\d{1,40}$/);
const unsignedLots = z.string().regex(/^\d{1,40}$/);
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const tokenAmount = z.object({ ui: z.string().regex(/^-?\d{1,40}(?:\.\d{1,6})?$/), decimals: z.literal(6) });
const positionSchema = z.object({
  symbol: z.string().min(1).max(80), positionSequenceNumber: unsignedLots,
  basePositionLots: signedLots, entryPriceTicks: unsignedLots,
  virtualQuotePositionLots: signedLots, unsettledFundingQuoteLots: signedLots,
  accumulatedFundingQuoteLots: signedLots,
});
const subaccountSchema = z.object({
  subaccountIndex: integer.max(100), sequence: integer, collateral: signedLots,
  positions: z.array(positionSchema).max(256).optional(),
  margin: z.object({
    effectiveCollateral: tokenAmount, initialMargin: tokenAmount,
    maintenanceMargin: tokenAmount,
  }).optional(),
  marginError: z.string().max(200).optional(),
});
const snapshotSchema = z.object({
  authority: ownerSchema, traderPdaIndex: integer.max(255), slot: integer.positive(), slotIndex: integer,
  snapshot: z.object({ subaccounts: z.array(subaccountSchema).max(101) }),
});

export async function fetchPhoenixTraderState(api: Pick<PhoenixClient['api'], 'fetch'>, owner: string, pdaIndex: number): Promise<unknown> {
  const response = await api.fetch('GET', `/v1/trader/state/${encodeURIComponent(ownerSchema.parse(owner))}`, {
    params: { traderPdaIndex: integer.max(255).parse(pdaIndex) }, auth: 'disabled', signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error('Phoenix trader snapshot unavailable');
  if (!response.body) throw new Error('Phoenix trader snapshot body missing');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 1024 * 1024) {
        await reader.cancel();
        throw new Error('Phoenix trader snapshot exceeds size limit');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

export function projectPhoenixTraderState(input: {
  response: unknown; owner: string; pdaIndex: number; subaccountIndex: number; receivedAt: number;
}) {
  const response = snapshotSchema.parse(input.response);
  if (response.authority !== ownerSchema.parse(input.owner) || response.traderPdaIndex !== input.pdaIndex) throw new Error('Trader snapshot identity mismatch');
  if (!Number.isSafeInteger(input.receivedAt) || input.receivedAt < 0) throw new Error('Invalid trader receipt time');
  const accounts = response.snapshot.subaccounts;
  if (new Set(accounts.map(account => account.subaccountIndex)).size !== accounts.length) throw new Error('Duplicate trader subaccount');
  const account = accounts.find(account => account.subaccountIndex === input.subaccountIndex);
  if (!account) throw new Error('Trader subaccount missing from snapshot');
  if (account.positions && new Set(account.positions.map(position => position.symbol)).size !== account.positions.length) throw new Error('Duplicate position symbol');
  return {
    source: 'phoenix-http' as const, finality: 'provider-reported' as const,
    slot: response.slot.toString(), slotIndex: response.slotIndex,
    providerAt: null, receivedAt: input.receivedAt,
    subaccountIndex: account.subaccountIndex, sequence: account.sequence,
    collateralQuoteLots: account.collateral, positions: account.positions ?? null,
    positionCoverage: account.positions ? 'available' as const : 'unavailable' as const,
    margin: account.marginError !== undefined ? null : account.margin ?? null,
    marginStatus: account.marginError !== undefined || !account.margin ? 'unavailable' as const : 'available' as const,
    executionEnabled: false as const,
  };
}
