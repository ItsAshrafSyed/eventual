import { createHash } from 'node:crypto';
import { address, getAddressEncoder } from '@solana/kit';
import type { createSolanaRpcFromTransport } from '@solana/kit';
import { z } from 'zod';

const loader = 'BPFLoaderUpgradeab1e11111111111111111111111';
export const lighthouseProgram = address('L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95');
export const verifiedPrograms = [
  { program: 'EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih', data: 'B5ayDaz9HegiNZqYeBtcFqfZBVSGwjB2CJgHshoSfMQg', slot: 476706611n, bytes: 3624048, hash: 'de072ffb995179fc20629f9eed1537ae43e02521edc0cba3d4c724d2409f4698' },
  { program: 'EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy', data: 'FMQDVS8VXVWiDDpLce8XBC7UyUqye4x6nFABARvoKkjS', slot: 395020704n, bytes: 91480, hash: 'cbf33bb02b0f6b30dcc8083e80ee7e3e9565647236b084074fc754aa6753ded0' },
  { program: 'RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj', data: 'Gv1WgG864CQqF5vedJVbpnhpRpRbTW1A7SyARzSw9B4Y', slot: 466314629n, bytes: 798520, hash: '20ce7b3580d8ead7000778c7f1622c9d1e4df0525e68b39bb34ff6822795dd84' },
  { program: lighthouseProgram, data: 'CJ5WEjifs4d77pEA9DpewppByFjHcAkNv3YYSuSoDk7c', slot: 294179293n, bytes: 424248, hash: 'a89179ae024ac36aa5fc308251caa84cd0a3390ae66d8523514004a86d5148bb' },
] as const;
const account = z.object({ owner: z.literal(loader), executable: z.boolean(), data: z.tuple([z.string().max(6_000_000), z.literal('base64')]) });
const response = z.object({ context: z.object({ slot: z.bigint().nonnegative() }), value: z.array(account.nullable()) });
export function createMainnetProgramVerifier(rpc: Pick<ReturnType<typeof createSolanaRpcFromTransport>, 'getMultipleAccounts'>) {
  let verified = false;
  return async () => {
    const full = !verified;
    const keys = verifiedPrograms.flatMap(pin => [address(pin.program), address(pin.data)]);
    const result = response.parse(await rpc.getMultipleAccounts(keys, { encoding: 'base64', commitment: 'finalized', ...(full ? {} : { dataSlice: { offset: 0, length: 45 } }) }).send({ abortSignal: AbortSignal.timeout(20000) }));
    if (result.value.length !== keys.length) throw new Error('Native program identity unavailable');
    for (const [i, pin] of verifiedPrograms.entries()) {
      const program = result.value[i * 2], data = result.value[i * 2 + 1];
      if (!program || !data || !program.executable || data.executable) throw new Error('Native program identity unavailable');
      const programBytes = Buffer.from(program.data[0], 'base64'), bytes = Buffer.from(data.data[0], 'base64');
      if (programBytes.length !== 36 || programBytes.readUInt32LE(0) !== 2 || !programBytes.subarray(4).equals(Buffer.from(getAddressEncoder().encode(address(pin.data)))) || bytes.length < 45 || bytes.readUInt32LE(0) !== 3 || bytes.readBigUInt64LE(4) !== pin.slot) throw new Error('Native program changed; execution requires revalidation');
      if (pin.program === lighthouseProgram && bytes[12] !== 0) throw new Error('Wallet assertion program must remain immutable');
      if (full && (bytes.length !== 45 + pin.bytes || createHash('sha256').update(bytes.subarray(45)).digest('hex') !== pin.hash)) throw new Error('Native program does not match verified artifacts');
    }
    verified = true;
  };
}
