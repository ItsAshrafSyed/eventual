import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { address, getCompiledTransactionMessageDecoder, getCompiledTransactionMessageEncoder } from '@solana/kit';
import { base58 } from '@scure/base';
import { expect, it } from 'vitest';
import { validateSignedOwnerTransaction } from './owner-operations.ts';
import { lighthouseProgram } from './mainnet-programs.ts';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/phantom-lighthouse-setup.json', import.meta.url), 'utf8'));
const decoder = getCompiledTransactionMessageDecoder();
const encoder = getCompiledTransactionMessageEncoder();
const keys = generateKeyPairSync('ed25519');
const owner = address(base58.encode(keys.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32)));
function messages() {
  const prepared = decoder.decode(Buffer.from(fixture.preparedMessage, 'base64'));
  const wallet = decoder.decode(Buffer.from(fixture.walletMessage, 'base64'));
  if (prepared.version !== 0 || wallet.version !== 0) throw new Error('Expected captured v0 messages');
  const replaceOwner = (message: typeof prepared) => ({ ...message, staticAccounts: [owner, ...message.staticAccounts.slice(1)] });
  return { prepared: replaceOwner(prepared), wallet: replaceOwner(wallet) };
}
type Message = ReturnType<typeof messages>['wallet'];
function validate(wallet: Message, prepared = messages().prepared, wrongSignature = false) {
  const expectedBytes = Buffer.from(encoder.encode(prepared));
  const message = Buffer.from(encoder.encode(wallet));
  const signature = sign(null, message, wrongSignature ? generateKeyPairSync('ed25519').privateKey : keys.privateKey);
  return validateSignedOwnerTransaction({ owner, unsignedTransaction: Buffer.concat([Buffer.from([1]), Buffer.alloc(64), expectedBytes]).toString('base64'), signedTransaction: Buffer.concat([Buffer.from([1]), signature, message]).toString('base64') });
}

it('accepts the captured Phantom assertions and fee-instruction relocation while retaining the actual signed identity', () => {
  const result = validate(messages().wallet);
  expect(result.signed.length).toBeLessThanOrEqual(1232);
  expect(result.transactionId).toBe(base58.encode(result.signed.subarray(1, 65)));
});

it('still requires the owner signature over the wallet-expanded message', () => {
  expect(() => validate(messages().wallet, undefined, true)).toThrow('Invalid owner signature');
});

function changeInstruction(message: Message, index: number, change: (ix: Message['instructions'][number]) => Message['instructions'][number]) {
  return { ...message, instructions: message.instructions.map((ix, i) => i === index ? change(ix) : ix) };
}
const changedData = (message: Message, index: number) => changeInstruction(message, index, ix => {
  const data = Buffer.from(ix.data ?? []);
  data[data.length - 1] = (data.at(-1) ?? 0) ^ 1;
  return { ...ix, data };
});

it.each([
  ['collateral amount', (m: Message) => changedData(m, 9)],
  ['native preference bits', (m: Message) => changedData(m, 8)],
  ['delegate account', (m: Message) => changeInstruction(m, 10, ix => ({ ...ix, accountIndices: [...(ix.accountIndices ?? []).slice(0, -1), 0] }))],
  ['compute limit', (m: Message) => changedData(m, 0)],
  ['priority price', (m: Message) => changedData(m, 1)],
  ['account privileges', (m: Message) => ({ ...m, header: { ...m.header, numReadonlyNonSignerAccounts: m.header.numReadonlyNonSignerAccounts - 1 } })],
  ['extra signer', (m: Message) => ({ ...m, header: { ...m.header, numSignerAccounts: 2 } })],
  ['blockhash', (m: Message) => ({ ...m, lifetimeToken: owner })],
  ['fee payer', (m: Message) => ({ ...m, staticAccounts: [...m.staticAccounts].reverse() })],
  ['extra program', (m: Message) => ({ ...m, staticAccounts: m.staticAccounts.map(key => key === lighthouseProgram ? address('SysvarRent111111111111111111111111111111111') : key) })],
  ['new guard target', (m: Message) => changeInstruction(m, 2, ix => ({ ...ix, accountIndices: [m.staticAccounts.indexOf(lighthouseProgram)] }))],
  ['additional guard account', (m: Message) => changeInstruction(m, 2, ix => ({ ...ix, accountIndices: [...(ix.accountIndices ?? []), 0] }))],
  ['Lighthouse memory write', (m: Message) => changeInstruction(m, 2, ix => ({ ...ix, data: Buffer.from([0, 4, 1, 0]) }))],
  ['unknown assertion', (m: Message) => changeInstruction(m, 2, ix => ({ ...ix, data: Buffer.from([6, 4, 1, 8, 0]) }))],
  ['overlong compact count', (m: Message) => changeInstruction(m, 2, ix => ({ ...ix, data: Buffer.from([6, 4, 129, 0, 0]) }))],
  ['empty guard', (m: Message) => changeInstruction(m, 2, ix => ({ ...ix, data: Buffer.from([6, 4, 0]) }))],
  ['trailing guard bytes', (m: Message) => changeInstruction(m, 2, ix => ({ ...ix, data: Buffer.concat([Buffer.from(ix.data ?? []), Buffer.from([0])]) }))],
  ['truncated guard', (m: Message) => changeInstruction(m, 2, ix => ({ ...ix, data: Buffer.from(ix.data ?? []).subarray(0, -1) }))],
  ['missing native instruction', (m: Message) => ({ ...m, instructions: m.instructions.filter((_ix, i) => i !== 9) })],
  ['duplicate native instruction', (m: Message) => ({ ...m, instructions: [...m.instructions, ...m.instructions.slice(9, 10)] })],
  ['reordered native instructions', (m: Message) => ({ ...m, instructions: [...m.instructions.slice(0, 6), ...m.instructions.slice(6, 11).reverse(), ...m.instructions.slice(11)] })],
  ['duplicated compute price', (m: Message) => ({ ...m, instructions: [...m.instructions, ...m.instructions.slice(1, 2)] })],
  ['repeated account key', (m: Message) => ({ ...m, staticAccounts: [...m.staticAccounts, owner], header: { ...m.header, numReadonlyNonSignerAccounts: m.header.numReadonlyNonSignerAccounts + 1 } })],
] satisfies [string, (message: Message) => Message][])('rejects a wallet change to %s', (_label, change) => {
  expect(() => validate(change(messages().wallet))).toThrow();
});

it('does not accept compute-only reordering as a general message mutation exception', () => {
  const m = messages().wallet;
  const wallet = { ...m, instructions: m.instructions.filter(ix => m.staticAccounts[ix.programAddressIndex] !== lighthouseProgram) };
  expect(() => validate(wallet)).toThrow('differs from prepared');
});

it('rejects signed trailing message bytes even if the decoder can read the preceding message', () => {
  const m = messages();
  const bytes = Buffer.concat([Buffer.from(encoder.encode(m.wallet)), Buffer.from([0])]);
  const signature = sign(null, bytes, keys.privateKey);
  expect(() => validateSignedOwnerTransaction({ owner, unsignedTransaction: Buffer.concat([Buffer.from([1]), Buffer.alloc(64), Buffer.from(encoder.encode(m.prepared))]).toString('base64'), signedTransaction: Buffer.concat([Buffer.from([1]), signature, bytes]).toString('base64') })).toThrow('differs from prepared');
});
