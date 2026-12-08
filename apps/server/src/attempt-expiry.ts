import { z } from 'zod';
import { nativeMarketSchema } from './phoenix-events.ts';
import type { PhoenixOwnerReader } from './phoenix-owner-reader.ts';

const unsigned = z.string().regex(/^(0|[1-9]\d{0,19})$/);
export type TransactionExpiryProof = NonNullable<Awaited<ReturnType<PhoenixOwnerReader['ownerExpiredTransaction']>>> & { lowerBoundSlot: bigint };
export const expiryEvidenceSchema = z.object({
  source: z.literal('solana-rpc-finalized-absence'), genesisHash: z.literal('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'),
  transactionId: z.string(), account: z.string(), blockhash: z.string(), lastValidBlockHeight: unsigned,
  lowerBoundSlot: unsigned, slot: unsigned, blockHeight: unsigned, blockCount: z.number().int().min(152).max(256),
  evidenceHash: z.string().regex(/^[0-9a-f]{64}$/), messageDigest: z.string().regex(/^[0-9a-f]{64}$/),
  snapshotSlot: unsigned, positionLots: z.string().regex(/^-?(0|[1-9]\d{0,38})$/), ...nativeMarketSchema.shape,
}).strict();
