import * as decoder from './phoenix-events.ts';
import { createSolanaRpcFromTransport } from '@solana/kit';
import { describe, expect, it, vi } from 'vitest';
import { createMainnetExecutionPort, ExecutionWorker, projectedNativeExposure } from './execution-worker.ts';
import { Store } from './store.ts';

const masterKey = Buffer.alloc(32,1).toString('base64');
describe('production execution remains disabled', () => {
  it('cannot submit or arm, even with a valid key and RPC transport', async () => {
    let calls=0;
    const rpc=createSolanaRpcFromTransport(async () => { calls++; throw new Error('Unexpected RPC call'); });
    const port=createMainnetExecutionPort(rpc,async()=> { throw new Error('Unexpected account read'); });
    await expect(port.sendExact(Buffer.alloc(1))).rejects.toThrow('Mainnet execution is disabled');
    const store=new Store({path:':memory:',mode:'live'});
    try {
      const worker=new ExecutionWorker(store,port,masterKey);
      await expect(worker.arm('irrelevant')).rejects.toThrow('Live arming is disabled');
      expect(calls).toBe(0);
    } finally {store.close();}
  });
});

it('values projected exposure at the higher native mark even when collector and order prices are lower', () => {
  expect(projectedNativeExposure({market:{tickSize:'100',baseLotsDecimals:4}, nativeMarkTicks:'200000',collectorPriceUsdMicros:'100000000000',limitPriceUsdMicros:'101000000000',positionLots:'20',proposedLots:'29'})).toEqual({current:400000000n,proposed:580000000n});
  expect(projectedNativeExposure({market:{tickSize:'1',baseLotsDecimals:-2}, nativeMarkTicks:'1',collectorPriceUsdMicros:'1000001',limitPriceUsdMicros:'1000000',positionLots:'-2',proposedLots:'-3'})).toEqual({current:200000200n,proposed:300000300n});
});

import { address, createKeyPairFromPrivateKeyBytes, getAddressFromPublicKey, signBytes } from '@solana/kit';
import { base58 } from '@scure/base';
import { getPhoenixSplineCollectionAddress, PHOENIX_PROGRAM_ADDRESS, PHOENIX_LOG_AUTHORITY_ADDRESS, PHOENIX_GLOBAL_CONFIGURATION_ADDRESS } from '@ellipsis-labs/rise';
import type { ResolvedPlaceOrderContext } from '@ellipsis-labs/rise';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
import { encryptDelegate, policyAuthorization } from './security.ts';
import type { ExecutionEvidence, NativeExecutionPort } from './execution-worker.ts';
import { authorizationSchema } from '../../../packages/core/src/index.ts';
import type { ThesisDefinition, ThesisState } from '../../../packages/core/src/index.ts';

async function monitorFixture(mode: Store['mode'], state: ThesisState = 'POSITION_OPEN', legacy = false) {
  const store = new Store({path:':memory:',mode});
  const ownerKey = await createKeyPairFromPrivateKeyBytes(Buffer.alloc(32,17));
  const owner = await getAddressFromPublicKey(ownerKey.publicKey);
  const sampleAddress = (n:number) => address(base58.encode(new Uint8Array(32).fill(n)));
  const delegate = await getAddressFromPublicKey((await createKeyPairFromPrivateKeyBytes(Buffer.alloc(32,18))).publicKey), pair = await derivePhoenixThesisAccounts({owner,pdaIndex:mode === 'live' && !legacy ? 0 : 1,childIndex:1});
  const market = sampleAddress(19) as ResolvedPlaceOrderContext['market']['marketAddress'];
  const definition: ThesisDefinition = {name:'Position monitor',market:'BTC',direction:'long',collateralUsdMicros:'1000000000',notionalUsdMicros:'100000000',leverageBps:10000,indexVersions:[],entry:{operator:'AND',conditions:[{kind:'mark',key:'BTC',measure:'level',operator:'gte',threshold:'1000'}]},exit:{operator:'AND',conditions:[{kind:'mark',key:'BTC',measure:'level',operator:'lte',threshold:'1'}]}};
  const now=1_900_000_000_000;
  const thesis=store.saveThesis({owner,definition,now});
  const position=state==='ARMED'?'0':'10';
  store.db.prepare('UPDATE theses SET state=?,actual_position_lots=?,entry_filled=? WHERE id=?').run(state,position,state==='ARMED'?0:1,thesis.id);
  store.db.prepare('INSERT INTO accounts(thesis_id,owner,account,delegate_public_key,parent_account,funding_account,pda_index,child_index,reserved_at,availability_slot) VALUES(?,?,?,?,?,?,?,?,?,?)').run(thesis.id,owner,pair.childAccount,delegate,pair.parentAccount,pair.fundingAccount,pair.pdaIndex,1,now,'1');
  const expiresAt=now+60000;
  const review=policyAuthorization(authorizationSchema.parse({version:pair.pdaIndex === 0 ? 4 : 3,owner,account:pair.childAccount,thesisId:thesis.id,policyVersion:1,thesis:definition,nativeScope:{kind:pair.pdaIndex === 0 ? 'phoenix-isolated-child' : 'phoenix-thesis-pair',parentAccount:pair.parentAccount,fundingAccount:pair.fundingAccount,pdaIndex:pair.pdaIndex,childIndex:1,delegatePublicKey:delegate},nonce:'position-monitor-test',expiresAt,policy:{market:'BTC',direction:'long',totalNotionalUsdMicros:'100000000',perOrderNotionalUsdMicros:'100000000',maxLeverageBps:10000,marginUsdMicros:'1000000000',slippageBps:50,minEntryPriceUsdMicros:'1',maxEntryPriceUsdMicros:'10000000000',expiresAt,minTradeIntervalMs:0,exitsAfterExpiry:true}}));
  store.db.prepare('INSERT INTO policies(thesis_id,version,document,hash,signature,created_at) VALUES(?,?,?,?,?,?)').run(thesis.id,1,review.canonicalDocument,review.hash,Buffer.from(await signBytes(ownerKey.privateKey,Buffer.from(review.message))).toString('base64'),now);
  store.addObservation({source:'phoenix',key:'BTC',value:'100',receivedAt:now,providerAt:null,valid:true});
  // These validated addresses model the native reader boundary; no transaction is submitted in these unit cases.
  const context={exchange:{phoenixProgramAddress:PHOENIX_PROGRAM_ADDRESS,globalConfigurationAddress:PHOENIX_GLOBAL_CONFIGURATION_ADDRESS,logAuthorityAddress:PHOENIX_LOG_AUTHORITY_ADDRESS,perpAssetMap:sampleAddress(20),globalTraderIndex:[sampleAddress(21)],activeTraderBuffer:[sampleAddress(22)]},market:{marketAddress:market,splineCollection:await getPhoenixSplineCollectionAddress(market,PHOENIX_PROGRAM_ADDRESS)},trader:{authority:owner,positionAuthority:delegate,traderAccount:pair.childAccount}} as unknown as ResolvedPlaceOrderContext;
  const evidence:ExecutionEvidence={owner,account:pair.childAccount,parentAccount:pair.parentAccount,delegate,configurationVerified:true,slot:10n,receivedAt:now,market:{symbol:'BTC',assetId:0,tickSize:'100',baseLotsDecimals:4},context,actualPositionLots:position,unsupportedExposure:false,unsupportedCollateral:false,margin:{kind:'unavailable',reason:'Not needed for position monitor'},nativeMark:{kind:'unavailable',reason:'Not needed for position monitor'}};
  const f={evidence,reads:0,signingCalls:0};
  const unexpected=async()=>{f.signingCalls++;throw new Error('Unexpected order or receipt call');};
  const port:NativeExecutionPort={scope:mode==='live'?'read-only':'local-native-simulation',inspect:async()=>{f.reads++;return f.evidence;},latestBlockhash:unexpected,simulateExact:unexpected,sendExact:unexpected,finalizedTransaction:unexpected};
  return {store,owner,ownerKey,thesis,port,worker:new ExecutionWorker(store,port,mode==='live'?undefined:masterKey,()=>now),f,now,position:()=>store.listTheses(owner)[0],check:()=>store.db.prepare('SELECT verified_at,last_position_slot FROM accounts WHERE thesis_id=?').get(thesis.id),noOrders:()=>{expect(f.signingCalls).toBe(0);expect(store.db.prepare('SELECT count(*) AS count FROM attempts').get()).toEqual({count:0});expect(store.db.prepare('SELECT count(*) AS count FROM fills').get()).toEqual({count:0});}};
}

describe('continuous native position monitoring without a firing rule',()=>{
  it('observes an idle local open position once and detects an external close at the same VM slot without fabricating completion',async()=>{
    const t=await monitorFixture('simulation');
    try{
      expect(await t.worker.tick(t.thesis.id)).toEqual({kind:'idle'});
      expect(t.f.reads).toBe(1);expect(t.check()).toEqual({verified_at:t.now,last_position_slot:'10'});
      t.f.evidence={...t.f.evidence,actualPositionLots:'0'};
      expect(await t.worker.tick(t.thesis.id)).toMatchObject({kind:'blocked',reason:'Native position is flat outside Eventual; close or liquidation unverified'});
      expect(t.position()).toMatchObject({state:'REQUIRES_ATTENTION',actualPositionLots:'0',entryFilled:true});
      expect(t.store.history(t.owner)).toContainEqual(expect.objectContaining({kind:'NATIVE_POSITION_ATTENTION',detail:expect.objectContaining({previousPositionLots:'10',actualPositionLots:'0',source:'local-native-simulation'})}));
      t.noOrders();
    }finally{t.store.close();}
  });
  it('monitors configured production read-only accounts without a signing key and flags an external reversal',async()=>{
    const t=await monitorFixture('live');
    try{
      expect(await t.worker.tick(t.thesis.id)).toEqual({kind:'idle'});
      expect(t.check()).toEqual({verified_at:t.now,last_position_slot:'10'});
      t.f.evidence={...t.f.evidence,slot:11n,actualPositionLots:'-5'};
      expect(await t.worker.tick(t.thesis.id)).toMatchObject({kind:'blocked',reason:'Native position direction reversed outside Eventual; cause unverified'});
      expect(t.position()).toMatchObject({state:'REQUIRES_ATTENTION',actualPositionLots:'-5'});
      expect(t.check()).toEqual({verified_at:t.now,last_position_slot:'11'});
      // Continued monitoring sees manual flat, not a confirmed Eventual exit.
      t.f.evidence={...t.f.evidence,slot:12n,actualPositionLots:'0'};
      await t.worker.tick(t.thesis.id);
      expect(t.position()).toMatchObject({state:'REQUIRES_ATTENTION',actualPositionLots:'0'});
      t.noOrders();
    }finally{t.store.close();}
  });
  it('detects native revocation while armed and never auto-rearms after authority returns',async()=>{
    const t=await monitorFixture('live','ARMED');
    try{
      const valid=t.f.evidence;
      t.f.evidence={...valid,delegate:t.owner,configurationVerified:false};
      expect(await t.worker.tick(t.thesis.id)).toMatchObject({kind:'blocked',reason:'Native delegation or configuration not verified'});
      expect(t.position()).toMatchObject({state:'BLOCKED',actualPositionLots:'0',entryFilled:false});
      expect(t.store.history(t.owner)).toContainEqual(expect.objectContaining({kind:'NATIVE_AUTHORITY_ATTENTION',detail:expect.objectContaining({configurationVerified:false,observedDelegate:t.owner})}));
      t.f.evidence={...valid,slot:11n};
      expect(await t.worker.tick(t.thesis.id)).toEqual({kind:'idle'});
      expect(t.position()?.state).toBe('BLOCKED');t.noOrders();
    }finally{t.store.close();}
  });
  it('records an external entry as attention rather than claiming an entry fill',async()=>{
    const t=await monitorFixture('simulation','ARMED');
    try{
      t.f.evidence={...t.f.evidence,actualPositionLots:'4'};
      expect(await t.worker.tick(t.thesis.id)).toMatchObject({kind:'blocked',reason:'Native position opened outside Eventual; no confirmed entry'});
      expect(t.position()).toMatchObject({state:'REQUIRES_ATTENTION',actualPositionLots:'4',entryFilled:false});
      t.noOrders();
    }finally{t.store.close();}
  });
  it('does not overwrite evidence or position with a regressed or stale finalized bank',async()=>{
    const t=await monitorFixture('live');
    try{
      await t.worker.tick(t.thesis.id);
      t.f.evidence={...t.f.evidence,slot:9n,actualPositionLots:'0'};
      expect(await t.worker.tick(t.thesis.id)).toMatchObject({kind:'blocked',reason:'Native position observation went backwards'});
      t.f.evidence={...t.f.evidence,slot:11n,receivedAt:t.now-10001};
      expect(await t.worker.tick(t.thesis.id)).toMatchObject({kind:'blocked',reason:'Native position snapshot is stale'});
      expect(t.check()).toEqual({verified_at:t.now,last_position_slot:'10'});
      expect(t.position()).toMatchObject({state:'POSITION_OPEN',actualPositionLots:'10'});
      t.noOrders();
    }finally{t.store.close();}
  });
});

it('restores native position metadata when downstream reconciliation fails',async()=>{const t=await monitorFixture('live');const e=t.f.evidence;const market=JSON.stringify(e.market); const {store,thesis}=t; try {store.db.prepare("INSERT INTO attempts(id,thesis_id,account,policy_version,rule_id,status,signed_bytes,transaction_id,blockhash,last_valid_block_height,created_at,updated_at,action,expected_position_lots,proposed_base_lots,native_market) VALUES(?,?,?,1,'exit','SUBMITTED',?,?,?,'100',0,0,'exit','10','-10',?)").run('id',thesis.id,e.account,Buffer.from([0]),'testsignature','hash',market);const entry=t.position();const before=t.check();vi.spyOn(decoder,'decodeFinalizedOrder').mockReturnValue({kind:'failure',eventCount:0,slot:e.slot,transactionId:'testsignature',messageDigest:'0'.repeat(64),error:'AccountNotFound'});const worker=new ExecutionWorker(store,{scope:'read-only',inspect:async()=>({...e,actualPositionLots:'0'}),finalizedTransaction:async()=>({}),latestBlockhash:()=>{throw 0},simulateExact:()=>{throw 0},sendExact:()=>{throw 0}},undefined,()=>t.now);const outcome=await worker.tick(thesis.id);expect(outcome.kind).toBe('blocked');expect(t.position()?.actualPositionLots).toBe(entry?.actualPositionLots);expect(t.check()).toEqual(before);}finally{vi.restoreAllMocks();store.close();}});

it('continues native position monitoring while paused without executing rules',async()=>{
 const t=await monitorFixture('live','PAUSED');try{
  expect(await t.worker.tick(t.thesis.id)).toEqual({kind:'idle'});
  expect(t.check()).toEqual({verified_at:t.now,last_position_slot:'10'});
  t.f.evidence={...t.f.evidence,slot:11n,actualPositionLots:'4'};
  await t.worker.tick(t.thesis.id);
  expect(t.position()).toMatchObject({state:'REQUIRES_ATTENTION',actualPositionLots:'4'});
  t.noOrders();
 }finally{t.store.close();}
});


it.each(['ready','paused','stale'] as const)('rechecks %s evidence after transport verification on an advancing finalized bank', async scenario => {
  const t = await monitorFixture('live', 'ARMED');
  try {
    const reservation = t.store.getAccountReservation({ owner: t.owner, thesisId: t.thesis.id });
    if (!reservation) throw new Error('Missing reservation');
    t.store.db.prepare('INSERT INTO credentials(thesis_id,ciphertext) VALUES(?,?)').run(t.thesis.id, encryptDelegate({ ...reservation, secret: Buffer.alloc(32,18), masterKey }));
    t.store.addObservation({source:'phoenix',key:'BTC',value:'1000000000',receivedAt:t.now,providerAt:null,valid:true});
    const initial = { ...t.f.evidence, delegateFeeLamports: '1000000', margin: { kind: 'available' as const, slot: 10n, receivedAt: t.now, effectiveCollateralQuoteLots: '1000000000', healthy: true }, nativeMark: { kind: 'available' as const, priceTicks: '1', slot: 10n, receivedAt: t.now } };
    let reads = 0, broadcasts = 0, currentNow = t.now;
    const send = vi.fn(async (_bytes: Uint8Array, beforeSend?: () => void) => {
      if (scenario === 'paused') t.store.db.prepare('UPDATE accounts SET owner_execution_paused=1 WHERE thesis_id=?').run(t.thesis.id);
      if (scenario === 'stale') currentNow += 10001;
      beforeSend?.();
      broadcasts++;
      const row = t.store.db.prepare('SELECT transaction_id,status,signed_bytes FROM attempts').get();
      expect(row?.status).toBe('PREPARED'); expect(row?.signed_bytes).toBeInstanceOf(Uint8Array);
      return String(row?.transaction_id);
    });
    const port: NativeExecutionPort = { ...t.port, scope: 'mainnet',
      inspect: async () => ++reads === 1 ? initial : { ...initial, slot: 12n, margin: { ...initial.margin, slot: 12n }, nativeMark: { ...initial.nativeMark, slot: 12n } },
      latestBlockhash: async () => ({ blockhash: (await import('@solana/kit')).blockhash(t.owner), lastValidBlockHeight: 200n }),
      simulateExact: async () => ({ accepted: true, slot: 11n }), sendExact: send,
    };
    const worker = new ExecutionWorker(t.store, port, masterKey, () => currentNow);
    if (scenario !== 'ready') {
      expect(await worker.tick(t.thesis.id)).toMatchObject({kind:'blocked'});
      expect(broadcasts).toBe(0);
      expect(t.store.db.prepare('SELECT count(*) AS count FROM attempts').get()).toEqual({count:0});
      return;
    }
    expect(await worker.tick(t.thesis.id)).toMatchObject({kind:'submitted'});
    expect(send).toHaveBeenCalledOnce();
    expect(t.store.db.prepare('SELECT status FROM attempts').get()).toEqual({status:'SUBMITTED'});
    expect(await worker.tick(t.thesis.id)).toMatchObject({kind:'blocked'});
    expect(send).toHaveBeenCalledOnce();
  } finally { t.store.close(); }
});

it('continues authorized legacy mainnet exits and a reconciled partial exit while rejecting new legacy increases', async () => {
  const t = await monitorFixture('live', 'POSITION_OPEN', true);
  try {
    const mapping = t.store.getAccountReservation({ owner: t.owner, thesisId: t.thesis.id })!;
    const original = authorizationSchema.parse(JSON.parse(String(t.store.db.prepare('SELECT document FROM policies').get()?.document)));
    const definition = { ...original.thesis, exit: { operator: 'AND' as const, conditions: [{ kind: 'mark' as const, key: 'BTC', measure: 'level' as const, operator: 'lte' as const, threshold: '10000000000' }] } };
    const review = policyAuthorization({ ...original, thesis: definition });
    t.store.db.prepare('UPDATE theses SET definition=? WHERE id=?').run(JSON.stringify(definition), t.thesis.id);
    t.store.db.prepare('UPDATE policies SET document=?,hash=?,signature=?').run(review.canonicalDocument, review.hash, Buffer.from(await signBytes(t.ownerKey.privateKey, Buffer.from(review.message))).toString('base64'));
    t.store.db.prepare('INSERT INTO credentials VALUES(?,?)').run(t.thesis.id, encryptDelegate({ ...mapping, secret: Buffer.alloc(32,18), masterKey }));
    t.store.addObservation({ source: 'phoenix', key: 'BTC', value: '1000000000', providerAt: null, receivedAt: t.now, valid: true });
    let position = '10';
    const send = vi.fn(async (_bytes: Uint8Array, beforeSend?: () => void) => { beforeSend?.(); return String(t.store.db.prepare('SELECT transaction_id FROM attempts ORDER BY rowid DESC LIMIT 1').get()?.transaction_id); });
    const port: NativeExecutionPort = { ...t.port, scope: 'mainnet', inspect: async () => ({ ...t.f.evidence, actualPositionLots: position }), latestBlockhash: async () => ({ blockhash: (await import('@solana/kit')).blockhash(t.owner), lastValidBlockHeight: 200n }), simulateExact: async () => ({ accepted: true, slot: 10n }), sendExact: send };
    const worker = new ExecutionWorker(t.store, port, masterKey, () => t.now);
    expect(await worker.tick(t.thesis.id)).toMatchObject({ kind: 'submitted' });
    expect(t.store.db.prepare('SELECT proposed_base_lots,rule_id FROM attempts').get()).toEqual({ proposed_base_lots: '-10', rule_id: 'exit' });
    // This unit fixture represents a finalized partial receipt; native fill decoding has separate VM coverage.
    t.store.db.prepare("UPDATE attempts SET status='CONFIRMED',receipt=?,receipt_evidence='{}'").run(JSON.stringify({ kind: 'finalized-success', account: { positionLots: '5' }, fills: [{ signedBaseLots: '-5' }] }));
    t.store.db.prepare("UPDATE theses SET state='POSITION_OPEN',actual_position_lots='5'").run(); position = '5';
    expect(await worker.tick(t.thesis.id)).toMatchObject({ kind: 'submitted' });
    expect(t.store.db.prepare("SELECT proposed_base_lots FROM attempts WHERE rule_id='exit:2'").get()).toEqual({ proposed_base_lots: '-5' });
    expect(send).toHaveBeenCalledTimes(2);
  } finally { t.store.close(); }
  const entering = await monitorFixture('live', 'ARMED', true);
  try {
    entering.store.addObservation({ source: 'phoenix', key: 'BTC', value: '1000000000', providerAt: null, receivedAt: entering.now, valid: true });
    const worker = new ExecutionWorker(entering.store, { ...entering.port, scope: 'mainnet' }, masterKey, () => entering.now);
    expect(await worker.tick(entering.thesis.id)).toMatchObject({ kind: 'blocked', reason: 'Create a new thesis using supported mainnet isolated accounts' });
    entering.noOrders();
  } finally { entering.store.close(); }
});
