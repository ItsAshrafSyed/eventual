import { solanaTransactionErrorSchema } from './solana-errors.ts';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { base58 } from '@scure/base';
import { address, blockhash, isSolanaError, signature } from '@solana/kit';
import { PHOENIX_PROGRAM_ADDRESS, getPhoenixGlobalConfigurationAddress, getPhoenixGlobalVaultAddress, decodeGlobalConfiguration, decodeGlobalTraderIndex, decodeActiveTraderBuffer, decodeMint, decodeTokenAccount, decodeWithdrawQueueHeader, getAssociatedTokenAccountAddress, getEmberStateAddress, getEmberVaultAddress, PHOENIX_LOG_AUTHORITY_ADDRESS, SPL_TOKEN_PROGRAM_ADDRESS, USDC_MINT_ADDRESS, EMBER_PROGRAM_ADDRESS, TokenAccountState, hasReferralActivationCapabilities } from '@ellipsis-labs/rise';
import type { OwnerOperationContext } from './phoenix-usdc-plan.ts';
import type { GlobalTraderIndexArenaAddress, ActiveTraderBufferArenaAddress } from '@ellipsis-labs/rise';
import { z } from 'zod';
import { ownerSchema } from './security.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
import { arenaAddresses, arenaCount, effectiveTraderSnapshot, nativeMarkets } from './phoenix-snapshot.ts';
import { base64Data, createVerifiedSolanaRpc, decodeNativeTrader, PHOENIX_TRADING_CAPABILITIES, inspectPhoenixAccount, nativeAccount, phoenixBytes, rpcContextSchema, rpcSnapshotSchema } from './phoenix-account.ts';

export class PhoenixOwnerReader {
  private readonly rpc: ReturnType<typeof createVerifiedSolanaRpc>;
  constructor(url: string) { this.rpc = createVerifiedSolanaRpc(url); }
  async ownerOperationContext(input: { owner: string; pdaIndex: number; childIndex?: number; delegatePublicKey: string }, minimumSlot?: bigint): Promise<OwnerOperationContext> {
    const abortSignal = AbortSignal.timeout(10000);
    if (await this.rpc.getGenesisHash().send({ abortSignal }) !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') throw new Error('Mainnet RPC required');
    const pair = await derivePhoenixThesisAccounts({ owner: input.owner, pdaIndex: input.pdaIndex, ...(input.childIndex === undefined ? {} : { childIndex: input.childIndex }) });
    const configKey = await getPhoenixGlobalConfigurationAddress(PHOENIX_PROGRAM_ADDRESS);
    const [gtiKey] = await arenaAddresses('global_trader_index', 1);
    const [atbKey] = await arenaAddresses('active_trader_buffer', 1);
    if (!gtiKey || !atbKey) throw new Error('Missing arena identities');
    const read = async (requestedKeys: string[], minimum?: bigint) => {
      const keys = [...new Set(requestedKeys)];
      if (keys.length > 100) throw new Error('Too many owner operation accounts');
      const result = rpcSnapshotSchema.parse(await this.rpc.getMultipleAccounts(keys.map(address), { commitment: 'finalized', encoding: 'base64', ...(minimum === undefined ? {} : { minContextSlot: minimum }) }).send({ abortSignal }));
      if (result.value.length !== keys.length || (minimum !== undefined && result.context.slot < minimum)) throw new Error('Invalid owner operation read context');
      const accounts = new Map(keys.map((key, i) => { const value = result.value[i]; return [key, value ? nativeAccount(value) : null] as const; }));
      const required = (key: string) => { const found = accounts.get(key); if (!found) throw new Error('Required owner operation account missing'); return found; };
      return { slot: result.context.slot, accounts, required };
    };
    const first = await read([configKey, gtiKey, atbKey], minimumSlot);
    const config = decodeGlobalConfiguration(phoenixBytes(first.required(configKey)));
    if (config.accountKey !== configKey || config.globalTraderIndexHeaderKey !== gtiKey || config.activeTraderBufferHeaderKey !== atbKey || config.quoteDecimals !== 6 || config.canonicalTokenMintKey !== 'PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A') throw new Error('Unverified mainnet Phoenix USDC accounting mint');
    const gtiCount = arenaCount(phoenixBytes(first.required(gtiKey)), 'GLOBAL_TRADER_INDEX_HEADER');
    const atbCount = arenaCount(phoenixBytes(first.required(atbKey)), 'ACTIVE_TRADER_BUFFER_HEADER');
    if (13 + gtiCount + atbCount > 100) throw new Error('Too many owner operation arenas');
    const [gtiKeys, atbKeys, emberState, emberVault, usdcTokenAccount, phoenixTokenAccount] = await Promise.all([
      arenaAddresses('global_trader_index', gtiCount),
      arenaAddresses('active_trader_buffer', atbCount),
      getEmberStateAddress(), getEmberVaultAddress(), getAssociatedTokenAccountAddress(pair.owner, USDC_MINT_ADDRESS), getAssociatedTokenAccountAddress(pair.owner, config.canonicalTokenMintKey),
    ]);
    const final = await read([configKey, config.perpAssetMapKey, ...gtiKeys, ...atbKeys, pair.fundingAccount, pair.parentAccount, pair.childAccount, USDC_MINT_ADDRESS, config.canonicalTokenMintKey, usdcTokenAccount, phoenixTokenAccount, emberState, emberVault, config.globalVaultKey, config.withdrawQueueKey], first.slot);
    const actualConfig = decodeGlobalConfiguration(phoenixBytes(final.required(configKey)));
    if (actualConfig.accountKey !== config.accountKey || actualConfig.canonicalTokenMintKey !== config.canonicalTokenMintKey || actualConfig.quoteDecimals !== config.quoteDecimals || actualConfig.globalVaultKey !== config.globalVaultKey || actualConfig.withdrawQueueKey !== config.withdrawQueueKey || actualConfig.perpAssetMapKey !== config.perpAssetMapKey || actualConfig.globalTraderIndexHeaderKey !== config.globalTraderIndexHeaderKey || actualConfig.activeTraderBufferHeaderKey !== config.activeTraderBufferHeaderKey) throw new Error('Phoenix configuration changed during read');
    if (arenaCount(phoenixBytes(final.required(gtiKey)), 'GLOBAL_TRADER_INDEX_HEADER') !== gtiKeys.length || arenaCount(phoenixBytes(final.required(atbKey)), 'ACTIVE_TRADER_BUFFER_HEADER') !== atbKeys.length) throw new Error('Arena discovery changed');
    const spl = (key: string, size: number) => { const raw = final.required(key); if (raw.programOwner !== SPL_TOKEN_PROGRAM_ADDRESS || raw.bytes.length !== size) throw new Error('Unexpected SPL token account'); return raw.bytes; };
    const usdcMint = decodeMint(spl(USDC_MINT_ADDRESS, 82));
    const receiptMint = decodeMint(spl(config.canonicalTokenMintKey, 82));
    if (!usdcMint.isInitialized || usdcMint.decimals !== 6 || !receiptMint.isInitialized || receiptMint.decimals !== 6 || receiptMint.mintAuthorityOption !== 1 || String(receiptMint.mintAuthority) !== emberState || final.required(emberState).programOwner !== EMBER_PROGRAM_ADDRESS) throw new Error('Unverified Ember mint authority or precision');
    const token = (key: string, mint: string, owner: string) => {
      if (!final.accounts.get(key)) return 0n;
      const value = decodeTokenAccount(spl(key, 165));
      if (value.mint !== mint || value.owner !== owner || value.state !== TokenAccountState.Initialized || value.isNativeOption !== 0) throw new Error('Token account identity or state mismatch');
      return value.amount;
    };
    const walletUsdc = token(usdcTokenAccount, USDC_MINT_ADDRESS, pair.owner);
    const walletReceipt = token(phoenixTokenAccount, config.canonicalTokenMintKey, pair.owner);
    const emberLiquidity = token(emberVault, USDC_MINT_ADDRESS, emberState);
    if (await getPhoenixGlobalVaultAddress(config.canonicalTokenMintKey, PHOENIX_PROGRAM_ADDRESS) !== config.globalVaultKey) throw new Error('Phoenix vault PDA does not match configuration');
    const vault = decodeTokenAccount(spl(config.globalVaultKey, 165));
    if (vault.mint !== config.canonicalTokenMintKey || String(vault.owner) !== config.globalVaultKey || vault.state !== TokenAccountState.Initialized || vault.isNativeOption !== 0) throw new Error('Invalid Phoenix global vault');
    const queue = decodeWithdrawQueueHeader(phoenixBytes(final.required(config.withdrawQueueKey)));
    const capacity = queue.totalQueuedAmount === 0n && queue.withdrawThrottle.remainingBudget > 0n
      ? [queue.withdrawThrottle.remainingBudget, vault.amount, emberLiquidity].reduce((a, b) => a < b ? a : b) : 0n;
    const gti = decodeGlobalTraderIndex(gtiKeys.map(key => phoenixBytes(final.required(key))));
    const atb = decodeActiveTraderBuffer(atbKeys.map(key => phoenixBytes(final.required(key))));
    const nodes = new Set(gti.entries.map(item => item.nodeIndex));
    if (atb.entries.some(item => item.id.traderId === null || !nodes.has(item.id.traderId))) throw new Error('Invalid active trader membership');
    const markets = nativeMarkets(phoenixBytes(final.required(config.perpAssetMapKey)));
    const symbols = new Map([...markets].map(([id, market]) => [id, market.symbol]));
    const trader = (key: string, pdaIndex: number, childIndex: number) => {
      const raw = final.accounts.get(key); if (!raw) return null;
      const decoded = decodeNativeTrader(raw);
      if (decoded.key !== key || decoded.authority !== pair.owner || decoded.traderPdaIndex !== pdaIndex || decoded.traderSubaccountIndex !== childIndex) throw new Error('Owner operation trader identity mismatch');
      return { decoded, effective: effectiveTraderSnapshot({ trader: decoded, bytes: phoenixBytes(raw), gti, atb, symbols }) };
    };
    const flat = (trader: ReturnType<typeof effectiveTraderSnapshot> | undefined) => Boolean(trader && !trader.positions.length && !trader.spotCollaterals.length && !trader.lockedDeposit && !trader.numMarketsWithSplines && !trader.occupiedConditionalOrderIndices.length);
    const withdrawalReady = (value: ReturnType<typeof trader>) => Boolean(value && final.slot >= value.decoded.lastDepositSlot + actualConfig.depositCooldownPeriodInSlots);
    const funding = trader(pair.fundingAccount, 0, 0);
    const parent = trader(pair.parentAccount, pair.pdaIndex, 0);
    const child = trader(pair.childAccount, pair.pdaIndex, pair.childIndex);
    const childRaw = final.accounts.get(pair.childAccount);
    const parentRaw = final.accounts.get(pair.parentAccount);
    const inspection = childRaw ? await inspectPhoenixAccount({ owner: pair.owner, account: pair.childAccount, delegate: input.delegatePublicKey, ...childRaw, parent: parentRaw ?? null, slot: final.slot, receivedAt: Date.now() }) : null;
    const exchange = { phoenixProgramAddress: PHOENIX_PROGRAM_ADDRESS, logAuthorityAddress: PHOENIX_LOG_AUTHORITY_ADDRESS, globalConfigurationAddress: configKey, canonicalMint: config.canonicalTokenMintKey, usdcMint: USDC_MINT_ADDRESS, globalVault: config.globalVaultKey, perpAssetMap: config.perpAssetMapKey, withdrawQueue: config.withdrawQueueKey, emberState, emberVault, globalTraderIndex: [config.globalTraderIndexHeaderKey, ...gtiKeys.slice(1, gti.header.numActiveArenas) as GlobalTraderIndexArenaAddress[]] as [typeof config.globalTraderIndexHeaderKey, ...GlobalTraderIndexArenaAddress[]], activeTraderBuffer: [config.activeTraderBufferHeaderKey, ...atbKeys.slice(1, atb.header.numActiveArenas) as ActiveTraderBufferArenaAddress[]] as [typeof config.activeTraderBufferHeaderKey, ...ActiveTraderBufferArenaAddress[]] };
    const delegateBalance = z.object({ context: rpcContextSchema, value: z.object({ owner: z.string(), executable: z.boolean(), lamports: z.bigint().nonnegative(), space: z.bigint().nonnegative(), data: z.tuple([z.string().max(128), z.literal('base64')]) }).nullable() }).parse(await this.rpc.getAccountInfo(address(input.delegatePublicKey), { encoding: 'base64', commitment: 'finalized', minContextSlot: final.slot, dataSlice: { offset: 0, length: 0 } }).send({ abortSignal }));
    if (delegateBalance.context.slot < final.slot) throw new Error('Delegate fee observation regressed');
    return { exchange, traderTokens: { usdcTokenAccount, phoenixTokenAccount }, state: {
      delegateLamports: (delegateBalance.value?.lamports ?? 0n).toString(), delegateBalanceSlot: delegateBalance.context.slot.toString(), delegateSystemAccount: delegateBalance.value === null || delegateBalance.value.owner === '11111111111111111111111111111111' && !delegateBalance.value.executable && delegateBalance.value.space === 0n,
      slot: final.slot.toString(), funding: funding?.effective.quoteCollateralLots ?? null, parent: parent?.effective.quoteCollateralLots ?? null, child: child?.effective.quoteCollateralLots ?? null,
      childAuthority: child?.decoded.positionAuthority ?? null, parentAuthority: parent?.decoded.positionAuthority ?? null,
      usdcAtoms: walletUsdc.toString(), receiptAtoms: walletReceipt.toString(), configuredPair: Boolean(inspection && inspection.checks.dedicatedConfiguration && inspection.checks.collateralSweepDisabled && inspection.checks.delegateSwapDisabled && inspection.checks.preferencesKnown && inspection.checks.parentConfiguration),
      fundingActivated: Boolean(funding && hasReferralActivationCapabilities(funding.effective.stateFlags) && (funding.effective.stateFlags & PHOENIX_TRADING_CAPABILITIES) === PHOENIX_TRADING_CAPABILITIES), fundingOwnerOnly: funding?.decoded.positionAuthority === pair.owner && !funding.decoded.traderPreferenceFlags.hasReservedBits, fundingFlat: flat(funding?.effective), pairFlat: flat(child?.effective) && flat(parent?.effective), withdrawalCapacity: capacity.toString(), withdrawalFeeAtoms: queue.withdrawalFee.toString(), queuedWithdrawalAtoms: queue.totalQueuedAmount.toString(), withdrawalRemainingBudgetAtoms: queue.withdrawThrottle.remainingBudget.toString(), fundingWithdrawalReady: withdrawalReady(funding), childWithdrawalReady: withdrawalReady(child), parentWithdrawalReady: withdrawalReady(parent),
    } };
  }
  async ownerBlockhash() {
    const result = z.object({ context: rpcContextSchema, value: z.object({ blockhash: ownerSchema, lastValidBlockHeight: z.bigint().nonnegative() }) }).parse(await this.rpc.getLatestBlockhash({ commitment: 'finalized' }).send({ abortSignal: AbortSignal.timeout(10000) }));
    return { blockhash: blockhash(result.value.blockhash), lastValidBlockHeight: result.value.lastValidBlockHeight, slot: result.context.slot };
  }
  async ownerSimulate({ transaction, message, minContextSlot, withdrawal }: { transaction: string; message: string; minContextSlot: bigint; withdrawal?: { queue: string; feeAtoms: string; owner: string; usdcTokenAccount: string; expectedUsdcAtoms: string } }) {
    const abortSignal = AbortSignal.timeout(10000);
    const response = z.object({ context: rpcContextSchema, value: z.object({ err: z.null(), accounts: z.unknown().optional() }) }).parse(await this.rpc.simulateTransaction(transaction as Parameters<typeof this.rpc.simulateTransaction>[0], { encoding: 'base64', commitment: 'finalized', sigVerify: false, minContextSlot, ...(withdrawal ? { accounts: { encoding: 'base64', addresses: [address(withdrawal.queue), address(withdrawal.usdcTokenAccount)] } } : {}) }).send({ abortSignal }));
    if (response.context.slot < minContextSlot) throw new Error('Simulation context regressed');
    if (withdrawal) {
      const accounts = rpcSnapshotSchema.parse({ context: response.context, value: response.value.accounts }).value;
      const [queueData, usdcData] = accounts;
      if (accounts.length !== 2 || !queueData || !usdcData) throw new Error('Missing simulated withdrawal accounts');
      const queue = decodeWithdrawQueueHeader(phoenixBytes(nativeAccount(queueData)));
      const raw = nativeAccount(usdcData);
      if (raw.programOwner !== SPL_TOKEN_PROGRAM_ADDRESS || raw.bytes.length !== 165) throw new Error('Invalid simulated USDC token account');
      const usdc = decodeTokenAccount(raw.bytes);
      if (queue.withdrawalFee.toString() !== withdrawal.feeAtoms || queue.totalQueuedAmount !== 0n || usdc.owner !== withdrawal.owner || usdc.mint !== USDC_MINT_ADDRESS || usdc.state !== TokenAccountState.Initialized || usdc.amount.toString() !== withdrawal.expectedUsdcAtoms) throw new Error('Withdrawal simulation did not match exact reviewed fee and USDC credit');
    }
    const fee = z.object({ context: rpcContextSchema, value: z.bigint().nonnegative() }).parse(await this.rpc.getFeeForMessage(message as Parameters<typeof this.rpc.getFeeForMessage>[0], { commitment: 'finalized', minContextSlot }).send({ abortSignal }));
    if (fee.context.slot < minContextSlot) throw new Error('Fee context regressed');
    return fee.value.toString();
  }
  async ownerReceipt(transactionId: string) {
    return z.object({ slot: z.bigint().nonnegative(), transaction: z.tuple([base64Data(1644), z.literal('base64')]), meta: z.object({ err: solanaTransactionErrorSchema }) }).nullable().parse(await this.rpc.getTransaction(signature(transactionId), { commitment: 'finalized', encoding: 'base64', maxSupportedTransactionVersion: 0 }).send({ abortSignal: AbortSignal.timeout(10000) }));
  }
  async ownerFinalizedBlock() {
    const result = z.object({ absoluteSlot: z.bigint().nonnegative(), blockHeight: z.bigint().nonnegative() }).parse(await this.rpc.getEpochInfo({ commitment: 'finalized' }).send({ abortSignal: AbortSignal.timeout(10000) }));
    return { slot: result.absoluteSlot, blockHeight: result.blockHeight };
  }
  async ownerBlockhashSlot(input: { anchorSlot: bigint; blockhash: string; lastValidBlockHeight: bigint }): Promise<bigint | null> {
    const uint = z.bigint().nonnegative().max(0xffffffffffffffffn);
    const block = z.object({ blockHeight: uint, blockhash: ownerSchema }).nullable();
    const abortSignal = AbortSignal.timeout(10000);
    try {
      z.object({ anchorSlot: uint, blockhash: ownerSchema, lastValidBlockHeight: uint.min(150n) }).parse(input);
      const read = async (slot: bigint) => block.parse(await this.rpc.getBlock(slot, { commitment: 'finalized', transactionDetails: 'none', rewards: false, maxSupportedTransactionVersion: 0 }).send({ abortSignal }));
      const first = await read(input.anchorSlot);
      if (!first) return null;
      const target = input.lastValidBlockHeight - 150n;
      if (first.blockHeight === target) return first.blockhash === input.blockhash ? input.anchorSlot : null;
      const distance = target - first.blockHeight;
      if (distance < 0n || distance >= 256n) return null;
      const slots = z.array(uint).min(1).max(256).parse(await this.rpc.getBlocksWithLimit(input.anchorSlot, 256, { commitment: 'finalized' }).send({ abortSignal }));
      if (slots[0] !== input.anchorSlot || slots.some((slot, index) => index > 0 && slot <= (slots[index - 1] ?? slot))) return null;
      const slot = slots[Number(distance)];
      if (slot === undefined) return null;
      const candidate = await read(slot);
      return candidate?.blockHeight === target && candidate.blockhash === input.blockhash ? slot : null;
    } catch { return null; }
  }
  async ownerExpiredTransaction(input: { lowerBoundSlot: bigint; lastValidBlockHeight: bigint; blockhash: string; transactionId: string }): Promise<{ slot: bigint; blockHeight: bigint; blockCount: number; evidenceHash: string } | null> {
    const abortSignal = AbortSignal.timeout(45000);
    const uint = z.bigint().nonnegative().max(0xffffffffffffffffn);
    const signatureSchema = z.string().max(88).refine(value => { try { return base58.decode(value).length === 64; } catch { return false; } });
    const blockSchema = z.object({ blockHeight: uint, blockhash: ownerSchema, parentSlot: uint, previousBlockhash: ownerSchema, signatures: z.array(signatureSchema).max(100000) });
    let stage = 'input';
    let blockCount = 0;
    const inconclusive = (reason: string, error?: unknown): null => {
      const code = isSolanaError(error) && [-32600, -32601, -32602, -32603, -32001, -32004, -32005, -32007, -32009, -32011, -32014, -32016, -32021].includes(error.context.__code) ? error.context.__code : null;
      console.warn(JSON.stringify({ event: 'owner_expiry_inconclusive', stage, reason, blocksRead: blockCount, ...(code === null ? {} : { errorCode: code }) }));
      return null;
    };
    const failed = (error: unknown) => inconclusive(abortSignal.aborted ? 'deadline' : error instanceof z.ZodError ? 'invalid_response' : isSolanaError(error) ? 'rpc_error' : 'transport_or_runtime_error', error);
    try {
      z.object({ lowerBoundSlot: uint, lastValidBlockHeight: uint, blockhash: ownerSchema, transactionId: signatureSchema }).parse(input);
      stage = 'genesis';
      if (await this.rpc.getGenesisHash().send({ abortSignal }) !== '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d') return inconclusive('wrong_genesis');
      stage = 'list';
      const slots = z.array(uint).min(1).max(256).parse(await this.rpc.getBlocksWithLimit(input.lowerBoundSlot, 256, { commitment: 'finalized' }).send({ abortSignal }));
      if (slots[0] !== input.lowerBoundSlot || slots.some((slot, index) => index > 0 && slot <= (slots[index - 1] ?? slot))) return inconclusive('list_bounds');
      const evidence = createHash('sha256').update(JSON.stringify({ genesisHash: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', ...input, lowerBoundSlot: input.lowerBoundSlot.toString(), lastValidBlockHeight: input.lastValidBlockHeight.toString() }));
      let previous: { slot: bigint; blockHeight: bigint; blockhash: string } | null = null;
      let sawBlockhash = false;
      let nextBatchAt = 0;
      stage = 'blocks';
      for (let offset = 0; offset < slots.length; offset += 2) {
        abortSignal.throwIfAborted();
        const delay = nextBatchAt - performance.now();
        if (delay > 0) await wait(Math.ceil(delay), undefined, { signal: abortSignal });
        nextBatchAt = performance.now() + 500;
        const batch = await Promise.allSettled(slots.slice(offset, offset + 2).map(async slot => ({ slot, block: blockSchema.parse(await this.rpc.getBlock(slot, { commitment: 'finalized', transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: 0 }).send({ abortSignal })) })));
        const rejected = batch.find(result => result.status === 'rejected');
        if (rejected?.status === 'rejected') return failed(rejected.reason);
        for (const result of batch) {
          if (result.status !== 'fulfilled') return inconclusive('invalid_batch');
          const { slot, block } = result.value;
          if (block.parentSlot >= slot) return inconclusive('invalid_parent');
          if (block.previousBlockhash === '11111111111111111111111111111111') return inconclusive('pruned_parent');
          if (new Set(block.signatures).size !== block.signatures.length) return inconclusive('duplicate_signatures');
          if (block.signatures.includes(input.transactionId)) return inconclusive('signature_found');
          if (previous && (block.parentSlot !== previous.slot || block.previousBlockhash !== previous.blockhash || block.blockHeight !== previous.blockHeight + 1n)) return inconclusive('chain_gap');
          if (block.blockhash === input.blockhash) {
            // Fail closed if Solana's 150-block processing age changes: https://solana.com/developers/cookbook/transactions/confirmation.
            if (block.blockHeight + 150n !== input.lastValidBlockHeight) return inconclusive('expiry_mismatch');
            sawBlockhash = true;
          }
          evidence.update(JSON.stringify({ slot: slot.toString(), blockHeight: block.blockHeight.toString(), blockhash: block.blockhash, parentSlot: block.parentSlot.toString(), previousBlockhash: block.previousBlockhash, signatures: block.signatures }));
          blockCount++;
          if (block.blockHeight > input.lastValidBlockHeight) return sawBlockhash ? { slot, blockHeight: block.blockHeight, blockCount, evidenceHash: evidence.digest('hex') } : inconclusive('blockhash_missing');
          previous = { slot, blockHeight: block.blockHeight, blockhash: block.blockhash };
        }
      }
      stage = 'coverage';
      return inconclusive('incomplete_coverage');
    } catch (error) { return failed(error); }
  }
}
