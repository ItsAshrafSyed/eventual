import { getProgramDerivedAddress } from '@solana/kit';
import { ACCOUNT_DISCRIMINANTS, decodePerpAssetMap, NATIVE_SOL_ASSET_INDEX, PHOENIX_PROGRAM_ADDRESS } from '@ellipsis-labs/rise';
import type { ActiveTraderBuffer, GlobalTraderIndex, Trader, TraderPosition, ActiveTraderPosition } from '@ellipsis-labs/rise';

export async function arenaAddresses(seed: 'global_trader_index' | 'active_trader_buffer', count: number) {
  return Promise.all(Array.from({ length: count }, async (_, index) => {
    // Native Rust accounts::pda uses u16 LE, not the SDK's u8 helper.
    const encoded = Buffer.alloc(2); encoded.writeUInt16LE(index);
    return (await getProgramDerivedAddress({ programAddress: PHOENIX_PROGRAM_ADDRESS, seeds: [seed, encoded] }))[0];
  }));
}
export function arenaCount(bytes: Buffer, kind: 'GLOBAL_TRADER_INDEX_HEADER' | 'ACTIVE_TRADER_BUFFER_HEADER') {
  const discriminant = ACCOUNT_DISCRIMINANTS[kind];
  if (!discriminant || bytes.length < 96 || !Buffer.from(discriminant).equals(bytes.subarray(0, 8))) throw new Error('Invalid arena header');
  const count = bytes.readUInt16LE(52);
  if (!count || !bytes.readUInt16LE(54) || bytes.readUInt16LE(54) > count) throw new Error('Invalid arena count');
  return count;
}

export function verifyColdEntries(bytes: Buffer) {
  const seen = new Set<number>();
  // The pinned decoder ignores unknown extension keys; verify the native low 32 bits first.
  for (let offset = 240; offset < 240 + Number(bytes.readBigUInt64LE(224)) * 40; offset += 40) {
    const asset = bytes.readUInt32LE(offset);
    if (seen.has(asset) || !(asset < 0xff000000 || (asset >>> 16) === 0xfffe || asset === NATIVE_SOL_ASSET_INDEX || asset === 0xffff0001)) throw new Error('Unsupported or duplicate cold trader entry');
    seen.add(asset);
  }
}

function positionRow(assetId: number, position: TraderPosition, restingOrders: Omit<ActiveTraderPosition, 'position'> | null, symbols: ReadonlyMap<number, string>) {
  const symbol = symbols.get(assetId);
  if (!symbol) throw new Error('Unknown perp asset');
  return { assetId, symbol, baseLots: position.baseLotPosition.toString(), virtualQuoteLots: position.virtualQuoteLotPosition.toString(), cumulativeFundingSnapshot: position.cumulativeFundingSnapshot.toString(), accumulatedFundingForActivePosition: position.accumulatedFundingForActivePosition.toString(), positionSequenceNumber: position.positionSequenceNumber, restingOrders };
}
export function effectiveTraderSnapshot({ trader, bytes, gti, atb, symbols }: { trader: Trader; bytes: Buffer; gti: GlobalTraderIndex; atb: ActiveTraderBuffer; symbols: ReadonlyMap<number, string> }) {
  const entry = gti.entries.find(item => item.trader === trader.key);
  const hot = Boolean(trader.state.flags & 1);
  if (hot !== Boolean(entry) || (entry && !(entry.state.flags & 1))) throw new Error('Inconsistent hot trader membership');
  const state = entry?.state ?? trader.state;
  const positions: ReturnType<typeof positionRow>[] = [];
  const spot: Trader['spotCollaterals'] = [];
  let lock: Trader['lockedDeposit'] = null;
  if (entry) {
    for (const item of atb.entries.filter(item => item.id.traderId === entry.nodeIndex)) {
      switch (item.value.kind) {
        case 'position': {
          const { position, ...orders } = item.value.value;
          positions.push(positionRow(item.id.assetId, position, orders, symbols)); break;
        }
        case 'spotCollateral': spot.push(item.value.value); break;
        case 'lockedDeposit': lock = item.value.value; break;
        case 'unknown': throw new Error('Unsupported active trader entry');
      }
    }
  } else {
    verifyColdEntries(bytes);
    for (const item of trader.positions.entries) positions.push(positionRow(Number(item.key), item.value, null, symbols));
    spot.push(...trader.spotCollaterals);
    lock = trader.lockedDeposit;
  }
  if (lock && lock.consumedQuoteLots > lock.lockedQuoteLots) throw new Error('Invalid locked deposit');
  const quoteCollateralLots = state.quoteLotCollateral.toString();
  return {
    account: trader.key, subaccountIndex: trader.traderSubaccountIndex, source: hot ? 'hot' as const : 'cold' as const,
    quoteCollateralLots, stateFlags: state.flags, positions,
    spotCollaterals: spot.map(item => ({ ...item, balance: item.balance.toString(), maxPerTraderBalanceOverride: item.maxPerTraderBalanceOverride?.toString() ?? null })),
    lockedDeposit: lock ? { ...lock, lockedQuoteLots: lock.lockedQuoteLots.toString(), consumedQuoteLots: lock.consumedQuoteLots.toString() } : null,
    numMarketsWithSplines: trader.numMarketsWithSplines, occupiedConditionalOrderIndices: trader.occupiedConditionalOrderIndices,
  };
}

export function nativeMarkets(bytes: Buffer) {
  // Pinned Rust accounts::perp_asset_map: 48-byte header and 1024 1584-byte slots.
  const maximumSlots = 1024;
  const discriminant = ACCOUNT_DISCRIMINANTS.PERP_ASSET_MAP;
  if (!discriminant || bytes.length !== 48 + maximumSlots * 1584 || !Buffer.from(discriminant).equals(bytes.subarray(0, 8))) throw new Error('Invalid perp asset map layout');
  const slotsUsed = bytes.readUInt32LE(32);
  const tombstones = bytes.readUInt32LE(36);
  if (slotsUsed > maximumSlots || tombstones > slotsUsed) throw new Error('Invalid perp asset map bounds');
  const map = decodePerpAssetMap(bytes);
  const markets = new Map<number, { symbol: string; assetId: number; marketAccount: typeof map.metadata.entries[number]["value"]["staticMarketParams"]["marketAccount"]; tickSize: string; baseLotsDecimals: number }>();
  const accounts = new Set<string>();
  const symbols = new Set<string>();
  for (const { key, value } of map.metadata.entries) {
    const { assetId, marketAccount, tickSize, baseLotDecimals } = value.staticMarketParams;
    if (markets.has(assetId) || symbols.has(key) || accounts.has(marketAccount) || !key || tickSize <= 0n || !Number.isInteger(baseLotDecimals) || baseLotDecimals < -12 || baseLotDecimals > 18) throw new Error('Invalid perp asset map');
    accounts.add(marketAccount);
    symbols.add(key);
    markets.set(assetId, { symbol: key, assetId, marketAccount, tickSize: tickSize.toString(), baseLotsDecimals: baseLotDecimals });
  }
  return markets;
}
