import { address, blockhash, compileTransaction, createTransactionMessage, getBase64EncodedWireTransaction, pipe, setTransactionMessageFeePayer, setTransactionMessageLifetimeUsingBlockhash } from '@solana/kit';
import { base58 } from '@scure/base';
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createVerifiedSolanaRpc } from './phoenix-account.ts';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
function transport() {
  const starts: { url: string; method: string; at: number }[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url, options) => {
    const at = performance.now();
    const request = z.object({ id: z.string(), method: z.string() }).parse(JSON.parse(String(options?.body)));
    starts.push({ url: String(url), method: request.method, at });
    return Response.json({ jsonrpc: '2.0', id: request.id, result: request.method === 'sendTransaction' ? base58.encode(Buffer.alloc(64, 7)) : '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' });
  });
  vi.stubGlobal('fetch', fetcher);
  return { starts, fetcher };
}

it('paces read starts across independent clients sharing one endpoint', async () => {
  const { starts } = transport();
  const clients = Array.from({ length: 4 }, () => createVerifiedSolanaRpc('https://pacing.example/shared'));
  await Promise.all(clients.map(client => client.getGenesisHash().send()));
  expect(starts).toHaveLength(4);
  for (let i = 1; i < starts.length; i++) expect((starts[i]?.at ?? 0) - (starts[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(200);
});

it('does not fetch an aborted waiting read or reserve a second endpoint behind it', async () => {
  const { starts } = transport();
  const first = createVerifiedSolanaRpc('https://pacing.example/abort');
  await first.getGenesisHash().send();
  const controller = new AbortController();
  const queued = first.getGenesisHash().send({ abortSignal: controller.signal });
  await createVerifiedSolanaRpc('https://pacing.example/independent').getGenesisHash().send();
  expect(starts.map(row => row.url)).toEqual(['https://pacing.example/abort', 'https://pacing.example/independent']);
  controller.abort();
  await expect(queued).rejects.toThrow();
});

it('does not fetch a read whose signal was already aborted', async () => {
  const { fetcher } = transport();
  const controller = new AbortController(); controller.abort();
  await expect(createVerifiedSolanaRpc('https://pacing.example/already-aborted').getGenesisHash().send({ abortSignal: controller.signal })).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

it('does not delay or retry transaction submission behind pending reads', async () => {
  const { starts, fetcher } = transport();
  const client = createVerifiedSolanaRpc('https://pacing.example/submission');
  await client.getGenesisHash().send();
  const controller = new AbortController();
  const queued = client.getGenesisHash().send({ abortSignal: controller.signal });
  const payer = address('11111111111111111111111111111111');
  const wire = getBase64EncodedWireTransaction(compileTransaction(pipe(createTransactionMessage({ version: 0 }), m => setTransactionMessageFeePayer(payer, m), m => setTransactionMessageLifetimeUsingBlockhash({ blockhash: blockhash(payer), lastValidBlockHeight: 1n }, m))));
  await client.sendTransaction(wire, { encoding: 'base64', skipPreflight: false, maxRetries: 0n }).send();
  expect(starts.map(row => row.method)).toEqual(['getGenesisHash', 'sendTransaction']);
  controller.abort();
  await expect(queued).rejects.toThrow();
  fetcher.mockResolvedValueOnce(new Response('Rate limited', { status: 429 }));
  await expect(client.sendTransaction(wire, { encoding: 'base64', skipPreflight: false, maxRetries: 0n }).send()).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(3);
});
