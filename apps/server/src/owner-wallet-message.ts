import { getCompiledTransactionMessageDecoder, getCompiledTransactionMessageEncoder } from '@solana/kit';
import { lighthouseProgram } from './mainnet-programs.ts';

const computeBudget = 'ComputeBudget111111111111111111111111111111';
type Decoder = ReturnType<typeof getCompiledTransactionMessageDecoder>;
type Message = Extract<ReturnType<Decoder['decode']>, { version: 0 }>;

function accountRoles(message: Message) {
  const { numSignerAccounts: signers, numReadonlySignerAccounts: readonlySigners, numReadonlyNonSignerAccounts: readonly } = message.header;
  if (signers !== 1 || readonlySigners !== 0 || readonly > message.staticAccounts.length - signers || new Set(message.staticAccounts).size !== message.staticAccounts.length) throw new Error('Unsupported owner account roles');
  return new Map(message.staticAccounts.map((key, index) => [key, index === 0 ? 'signer' : index < message.staticAccounts.length - readonly ? 'writable' : 'readonly']));
}

function instruction(message: Message, ix: Message['instructions'][number]) {
  const program = message.staticAccounts[ix.programAddressIndex];
  if (!program) throw new Error('Unknown instruction program');
  const accounts = Array.from(ix.accountIndices ?? [], index => {
    const key = message.staticAccounts[index];
    if (!key) throw new Error('Unknown instruction account');
    return key;
  });
  return { program, accounts, data: Buffer.from(ix.data ?? []) };
}

function isSupportedAssertion(data: Buffer) {
  // Only the observed read-only AssertAccountInfoMulti subset; never Lighthouse's write/close variants.
  const count = data[2];
  if (data[0] !== 6 || data[1] !== 4 || count === undefined || count < 1 || count > 3) return false;
  let offset = 3;
  for (let i = 0; i < count; i++) {
    const kind = data[offset++];
    if (kind === 0 || kind === 1) {
      offset += 8;
      const operator = data[offset++];
      if (operator !== 0 && !(kind === 0 && operator === 4)) return false;
    } else if (kind === 2) {
      offset += 32;
      if (data[offset++] !== 0) return false;
    } else if (kind === 3) {
      if (data[offset++] !== 0 || data[offset++] !== 0) return false;
    } else return false;
  }
  return offset === data.length;
}

export function ownerWalletMessageMatches(preparedBytes: Parameters<Decoder['decode']>[0], walletBytes: Parameters<Decoder['decode']>[0]) {
  if (Buffer.from(preparedBytes).equals(Buffer.from(walletBytes))) return true;
  try {
    const decoder = getCompiledTransactionMessageDecoder();
    const prepared = decoder.decode(preparedBytes), wallet = decoder.decode(walletBytes);
    const encoder = getCompiledTransactionMessageEncoder();
    if (!Buffer.from(encoder.encode(prepared)).equals(Buffer.from(preparedBytes)) || !Buffer.from(encoder.encode(wallet)).equals(Buffer.from(walletBytes))) return false;
    if (prepared.version !== 0 || wallet.version !== 0 || prepared.lifetimeToken !== wallet.lifetimeToken || prepared.addressTableLookups?.length || wallet.addressTableLookups?.length || prepared.staticAccounts[0] !== wallet.staticAccounts[0]) return false;
    const expectedRoles = accountRoles(prepared), actualRoles = accountRoles(wallet);
    if (expectedRoles.has(lighthouseProgram) || actualRoles.size !== expectedRoles.size + 1 || actualRoles.get(lighthouseProgram) !== 'readonly') return false;
    for (const [key, role] of expectedRoles) if (actualRoles.get(key) !== role) return false;
    const expected = prepared.instructions.map(ix => instruction(prepared, ix));
    const actual = wallet.instructions.map(ix => instruction(wallet, ix));
    const budgets = expected.filter(ix => ix.program === computeBudget);
    if (budgets.length !== 2 || budgets.some(ix => ix.accounts.length) || !budgets.some(ix => ix.data.length === 5 && ix.data[0] === 2) || !budgets.some(ix => ix.data.length === 9 && ix.data[0] === 3)) return false;
    if (actual.filter(ix => ix.program === computeBudget).length !== 2 || !actual.slice(0, 2).every(ix => ix.program === computeBudget && !ix.accounts.length && budgets.some(expected => expected.data.equals(ix.data)))) return false;
    if (actual[0]?.data[0] === actual[1]?.data[0]) return false;
    const guards = actual.filter(ix => ix.program === lighthouseProgram);
    if (!guards.length || guards.some(ix => ix.accounts.length !== 1 || !ix.accounts.every(key => expectedRoles.has(key)) || !isSupportedAssertion(ix.data))) return false;
    const native = expected.filter(ix => ix.program !== computeBudget);
    const returned = actual.filter(ix => ix.program !== computeBudget && ix.program !== lighthouseProgram);
    return native.length === returned.length && native.every((ix, index) => {
      const other = returned[index];
      return other && ix.program === other.program && ix.data.equals(other.data) && ix.accounts.length === other.accounts.length && ix.accounts.every((key, i) => key === other.accounts[i]);
    });
  } catch { return false; }
}
