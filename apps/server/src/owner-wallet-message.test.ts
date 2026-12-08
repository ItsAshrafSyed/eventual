import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { address, getCompiledTransactionMessageDecoder, getCompiledTransactionMessageEncoder } from '@solana/kit';
import { base58 } from '@scure/base';
import { expect, it } from 'vitest';
import { validateSignedOwnerTransaction } from './owner-operations.ts';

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
