import { z } from 'zod';
import { authorizationSchema } from '../../../packages/core/src/index.ts';
import { policyAuthorization, verifyOwnerSignature } from './security.ts';
import type { Store } from './store.ts';

export function executionPolicy(store: Store, thesisId: string, expectedVersion?: number) {
  const mapping = z.object({ owner: z.string(), account: z.string(), delegate_public_key: z.string() }).parse(store.db.prepare('SELECT owner,account,delegate_public_key FROM accounts WHERE thesis_id=?').get(thesisId));
  const thesis = store.listTheses(mapping.owner).find(item => item.id === thesisId);
  if (!thesis) throw new Error('Thesis missing');
  const row = z.object({ version: z.number(), document: z.string(), hash: z.string(), signature: z.string() }).parse(store.db.prepare('SELECT * FROM policies WHERE thesis_id=? ORDER BY version DESC LIMIT 1').get(thesisId));
  if (expectedVersion !== undefined && row.version !== expectedVersion) throw new Error('Policy version superseded');
  const document = authorizationSchema.parse(JSON.parse(row.document));
  if (document.version === 1 && store.mode === 'live') throw new Error('Historical policy cannot prepare a live attempt');
  if (document.version !== 1 && !store.matchesAccountScope(document)) throw new Error('Policy native scope differs from reservation');
  const authorization = policyAuthorization(document);
  if (document.policyVersion !== row.version || document.owner !== mapping.owner || document.account !== mapping.account || document.thesisId !== thesisId || row.hash !== authorization.hash || !verifyOwnerSignature({ owner: mapping.owner, message: authorization.message, signature: row.signature })) throw new Error('Policy authorization mismatch');
  if (JSON.stringify(document.thesis) !== JSON.stringify(thesis.definition)) throw new Error('Thesis differs from signed policy');
  return { mapping, thesis, document };
}

export function assertOwnerExecutionAllowed(store: Store, thesisId: string, owner: string) {
  const account = z.object({ owner_execution_paused: z.literal(0) }).safeParse(store.db.prepare('SELECT owner_execution_paused FROM accounts WHERE thesis_id=? AND owner=?').get(thesisId, owner));
  if (!account.success) throw new Error('Owner paused execution');
  if (store.db.prepare("SELECT id FROM owner_operations WHERE owner=? AND status IN ('PREPARED','SIGNED_REVIEW_ONLY','UNCERTAIN')").get(owner)) throw new Error('Unresolved owner operation blocks execution');
}
