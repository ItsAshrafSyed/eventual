import { createCipheriv, createDecipheriv, createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { base58 } from '@scure/base';
import { z } from 'zod';
import { authorizationSchema } from '../../../packages/core/src/index.ts';
import type { Authorization } from '../../../packages/core/src/index.ts';
import type { Store } from './store.ts';

export const ownerSchema = z.string().min(32).max(44).refine(value => { try { return base58.decode(value).length === 32; } catch { return false; } }, 'Invalid Solana owner');
const signatureSchema = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(100).refine(value => Buffer.from(value, 'base64').length === 64, 'Invalid signature');
const challengeRow = z.object({ id: z.string(), owner: ownerSchema, message: z.string(), origin: z.string().nullable(), expires_at: z.number(), used_at: z.number().nullable() });
export const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export function verifyOwnerSignature({ owner, message, signature }: { owner: string; message: string; signature: string }): boolean {
  const parsedOwner = ownerSchema.safeParse(owner);
  const parsedSignature = signatureSchema.safeParse(signature);
  if (!parsedOwner.success || !parsedSignature.success) return false;
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(base58.decode(parsedOwner.data))]), format: 'der', type: 'spki' });
  return verify(null, Buffer.from(message), key, Buffer.from(parsedSignature.data, 'base64'));
}

export function issueChallenge({ store, owner, origin, now = Date.now() }: { store: Store; owner: string; origin: string; now?: number }) {
  const parsed = ownerSchema.parse(owner);
  const recent = z.object({ count: z.number() }).parse(store.db.prepare('SELECT count(*) AS count FROM challenges WHERE owner=? AND expires_at>?').get(parsed, now + 4 * 60_000));
  const global = z.object({ count: z.number() }).parse(store.db.prepare('SELECT count(*) AS count FROM challenges WHERE expires_at>?').get(now + 4 * 60_000));
  if (recent.count >= 10 || global.count >= 1000) throw new Error('Challenge rate limit reached');
  const challengeId = randomUUID();
  const expiresAt = now + 5 * 60_000;
  const nonce = randomBytes(24).toString('hex');
  const message = `${new URL(origin).host} wants you to sign in to Eventual.\n\nOwner: ${parsed}\nURI: ${origin}\nVersion: 1\nNonce: ${nonce}\nIssued At: ${new Date(now).toISOString()}\nExpiration Time: ${new Date(expiresAt).toISOString()}\nChallenge ID: ${challengeId}\n\nThis signature authenticates your wallet. It does not authorize transactions.`;
  store.db.prepare('INSERT INTO challenges(id,owner,message,origin,expires_at) VALUES (?,?,?,?,?)').run(challengeId, parsed, message, origin, expiresAt);
  return { challengeId, message, expiresAt };
}

export function authenticate({ store, challengeId, signature, origin, now = Date.now() }: { store: Store; challengeId: string; signature: string; origin: string; now?: number }) {
  return store.transaction(() => {
    const row = challengeRow.optional().parse(store.db.prepare('SELECT * FROM challenges WHERE id=?').get(challengeId));
    if (!row || row.origin !== origin || row.used_at !== null || now >= row.expires_at || !verifyOwnerSignature({ owner: row.owner, message: row.message, signature })) throw new Error('Invalid or expired challenge');
    if (store.db.prepare('UPDATE challenges SET used_at=? WHERE id=? AND used_at IS NULL').run(now, challengeId).changes !== 1) throw new Error('Challenge already used');
    const token = randomBytes(32).toString('base64url');
    const expiresAt = now + 12 * 60 * 60_000;
    store.db.prepare('INSERT INTO sessions(token_hash,owner,expires_at) VALUES (?,?,?)').run(hash(token), row.owner, expiresAt);
    store.audit({ owner: row.owner, kind: 'WALLET_AUTHENTICATED', detail: { challengeId }, now });
    return { owner: row.owner, token, expiresAt };
  });
}

export function sessionOwner({ store, token, now = Date.now() }: { store: Store; token: string | undefined; now?: number }): string | null {
  if (!token || token.length > 100) return null;
  const row = z.object({ owner: z.string() }).optional().parse(store.db.prepare('SELECT owner FROM sessions WHERE token_hash=? AND expires_at>?').get(hash(token), now));
  return row?.owner ?? null;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = z.record(z.string(), z.unknown()).parse(value);
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}
export function policyAuthorization(document: Authorization) {
  const parsed = authorizationSchema.parse(document);
  const canonicalDocument = canonical(parsed);
  const digest = hash(canonicalDocument);
  const authorityWarning = parsed.version === 4
    ? 'Backend-enforced policy. Native Phoenix delegation covers this isolated child only. The shared parent remains owner-controlled. Native permissions allow transfers of child collateral to other accounts belonging to you. This signature does not initialize accounts, fund them, or grant delegation.'
    : parsed.version === 1
    ? 'Backend-enforced policy. Phoenix delegation may permit actions beyond this policy.'
    : 'Backend-enforced policy. Native Phoenix grants cover both parent and child. The parent can trade 32 positions; child exposure is not the full native authority. Delegation may permit actions beyond this policy. This signature does not initialize accounts, fund them, or grant delegation.';
  return { document: parsed, canonicalDocument, hash: digest, message: `Eventual execution policy v${parsed.version}\nSHA-256: ${digest}\n\n${canonicalDocument}\n\n${authorityWarning} Exits after expiry: ${parsed.policy.exitsAfterExpiry ? 'continue while delegated' : 'stop'}.` };
}

export function validDelegateMasterKey(masterKey: string): boolean {
  if (!/^(?:[A-Za-z0-9+/]{43}|[A-Za-z0-9_-]{43})=?$/.test(masterKey)) return false;
  const key = Buffer.from(masterKey, 'base64');
  try {
    return key.length === 32 && key.toString('base64').replace(/=$/, '') === masterKey.replace(/=$/, '').replace(/-/g, '+').replace(/_/g, '/');
  } finally { key.fill(0); }
}

export function encryptDelegate({ secret, masterKey, owner, thesisId, account }: { secret: Uint8Array; masterKey: string; owner: string; thesisId: string; account: string }): string {
  if (secret.length !== 32 && secret.length !== 64) throw new Error('Delegate secret must contain 32 or 64 bytes');
  if (!validDelegateMasterKey(masterKey)) throw new Error('Delegate master key must decode to 32 bytes');
  const key = Buffer.from(masterKey, 'base64');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  key.fill(0);
  cipher.setAAD(Buffer.from(JSON.stringify({ version: 1, owner, thesisId, account })));
  const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
  return JSON.stringify({ version: 1, nonce: nonce.toString('base64'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') });
}
export function decryptDelegate({ encrypted, masterKey, owner, thesisId, account }: { encrypted: string; masterKey: string; owner: string; thesisId: string; account: string }): Buffer {
  const envelope = z.object({ version: z.literal(1), nonce: z.string(), ciphertext: z.string(), tag: z.string() }).strict().parse(JSON.parse(encrypted));
  if (!validDelegateMasterKey(masterKey)) throw new Error('Delegate master key must decode to 32 bytes');
  const nonce = Buffer.from(envelope.nonce, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  if (nonce.length !== 12 || tag.length !== 16) throw new Error('Invalid encrypted delegate');
  const key = Buffer.from(masterKey, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  key.fill(0);
  decipher.setAAD(Buffer.from(JSON.stringify({ version: 1, owner, thesisId, account })));
  decipher.setAuthTag(tag);
  const plaintext = decipher.update(Buffer.from(envelope.ciphertext, 'base64'));
  try {
    const final = decipher.final();
    try { return Buffer.concat([plaintext, final]); } finally { final.fill(0); }
  } finally { plaintext.fill(0); }
}
