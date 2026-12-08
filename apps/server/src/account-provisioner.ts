import { randomBytes } from 'node:crypto';
import { createKeyPairFromPrivateKeyBytes, getAddressFromPublicKey } from '@solana/kit';
import { z } from 'zod';
import { accountReservationSchema } from '../../../packages/core/src/index.ts';
import type { AccountReservation } from '../../../packages/core/src/index.ts';
import { decryptDelegate, encryptDelegate, hash, validDelegateMasterKey } from './security.ts';
import { derivePhoenixThesisAccounts } from './phoenix-thesis-accounts.ts';
import type { PhoenixAccountReader } from './phoenix-account.ts';
import type { Store } from './store.ts';

export class AccountProvisioner {
  private readonly pending = new Set<string>();
  private readonly store: Store;
  private readonly reader: Pick<PhoenixAccountReader, 'findUnusedNamespace'> & Partial<Pick<PhoenixAccountReader, 'findUnusedChild'>>;
  private readonly masterKey: string;

  readonly localNativeSimulation: boolean;
  constructor({ store, reader, masterKey, localNativeSimulation = false }: { store: Store; reader: Pick<PhoenixAccountReader, 'findUnusedNamespace'> & Partial<Pick<PhoenixAccountReader, 'findUnusedChild'>>; masterKey: string; localNativeSimulation?: boolean }) {
    if (localNativeSimulation && store.mode !== 'simulation') throw new Error('Local native reservation requires simulation storage');
    this.localNativeSimulation = localNativeSimulation;
    if (!validDelegateMasterKey(masterKey)) throw new Error('Invalid delegate master key configuration');
    this.store = store;
    this.reader = reader;
    this.masterKey = masterKey;
  }

  private eligible({ owner, thesisId }: { owner: string; thesisId: string }) {
    if (this.store.mode !== 'live' && !this.localNativeSimulation) throw new Error('Live account reservation is unavailable in simulation');
    const thesis = this.store.listTheses(owner).find(item => item.id === thesisId);
    if (!thesis || !['DRAFT', 'PAUSED'].includes(thesis.state) || thesis.actualPositionLots !== '0' || thesis.entryFilled
      || this.store.db.prepare("SELECT id FROM attempts WHERE thesis_id=? AND status IN ('PREPARED','SUBMITTED','UNCERTAIN','RECONCILING')").get(thesisId)) {
      throw new Error('Thesis is not eligible for account reservation');
    }
  }

  async validateExisting(input: { owner: string; thesisId: string }): Promise<{ account: AccountReservation; credentialFingerprint: string }> {
    this.eligible(input);
    const account = this.store.getAccountReservation(input);
    if (!account) throw new Error('Missing paired account reservation');
    const row = z.object({ ciphertext: z.string() }).parse(this.store.db.prepare('SELECT ciphertext FROM credentials WHERE thesis_id=?').get(input.thesisId));
    const derived = await derivePhoenixThesisAccounts({ owner: input.owner, pdaIndex: account.pdaIndex, childIndex: account.childIndex });
    if (derived.childAccount !== account.account || derived.parentAccount !== account.parentAccount || derived.fundingAccount !== account.fundingAccount) throw new Error('Stored reservation identity mismatch');
    const seed = decryptDelegate({ encrypted: row.ciphertext, masterKey: this.masterKey, ...account });
    try {
      if (seed.length !== 32 || await getAddressFromPublicKey((await createKeyPairFromPrivateKeyBytes(seed)).publicKey) !== account.delegatePublicKey) throw new Error('Stored delegate identity mismatch');
    } finally { seed.fill(0); }
    return { account, credentialFingerprint: hash(row.ciphertext) };
  }

  async reserve(input: { owner: string; thesisId: string; now: number }): Promise<AccountReservation> {
    this.eligible(input);
    const { owner, thesisId, now } = input;
    if (this.pending.has(owner)) throw new Error('Account reservation already in progress');
    this.pending.add(owner);
    try {
      const existing = this.store.getAccountReservation(input);
      if (existing) {
        const validated = await this.validateExisting(input);
        return this.store.transaction(() => {
          this.eligible(input);
          if (!this.store.matchesValidatedReservation(validated)) throw new Error('Reservation changed during validation');
          return validated.account;
        });
      }
      if (this.store.db.prepare('SELECT thesis_id FROM accounts WHERE thesis_id=?').get(thesisId)) throw new Error('Legacy account requires manual reconciliation');
      const mappings = z.array(z.object({ account: z.string(), parent_account: z.string().nullable(), pda_index: z.number().nullable(), child_index: z.number().nullable() })).parse(
        this.store.db.prepare('SELECT account,parent_account,pda_index,child_index FROM accounts WHERE owner=?').all(owner));
      const excluded = new Set(mappings.flatMap(mapping => mapping.pda_index === null ? [] : [mapping.pda_index]));
      const legacyAccounts = new Set(mappings.filter(mapping => mapping.pda_index === null).map(mapping => mapping.account));
      if (legacyAccounts.size) {
        const namespaces = await Promise.all(Array.from({ length: 100 }, (_, index) => derivePhoenixThesisAccounts({ owner, pdaIndex: index + 1 })));
        for (const pair of namespaces) if (legacyAccounts.has(pair.parentAccount) || legacyAccounts.has(pair.childAccount)) excluded.add(pair.pdaIndex);
      }
      const sharedParent = this.store.mode === 'live';
      if (sharedParent && !this.reader.findUnusedChild) throw new Error('Mainnet isolated child discovery is unavailable');
      const excludedChildren = new Set(mappings.flatMap(item => item.pda_index === 0 && item.child_index !== null ? [item.child_index] : []));
      if (sharedParent && legacyAccounts.size) for (let childIndex = 1; childIndex <= 100; childIndex++) { const candidate = await derivePhoenixThesisAccounts({ owner, pdaIndex: 0, childIndex }); if (legacyAccounts.has(candidate.childAccount)) excludedChildren.add(childIndex); }
      const pair = sharedParent && this.reader.findUnusedChild ? await this.reader.findUnusedChild(owner, excludedChildren) : await this.reader.findUnusedNamespace(owner, excluded);
      const derived = await derivePhoenixThesisAccounts({ owner, pdaIndex: pair.pdaIndex, childIndex: pair.childIndex });
      if ((!sharedParent && excluded.has(pair.pdaIndex)) || (sharedParent && pair.pdaIndex !== 0) || pair.owner !== owner || pair.childIndex !== derived.childIndex || pair.childAccount !== derived.childAccount || pair.parentAccount !== derived.parentAccount || pair.fundingAccount !== derived.fundingAccount) throw new Error('Namespace identity mismatch');
      const seed = randomBytes(32);
      try {
        const delegatePublicKey = await getAddressFromPublicKey((await createKeyPairFromPrivateKeyBytes(seed)).publicKey);
        const account = accountReservationSchema.parse({ owner, thesisId, account: pair.childAccount, parentAccount: pair.parentAccount,
          fundingAccount: pair.fundingAccount, pdaIndex: pair.pdaIndex, childIndex: pair.childIndex, delegatePublicKey,
          reservedAt: pair.receivedAt, availabilitySlot: pair.availabilitySlot, setupStatus: 'reserved', executionEnabled: false });
        const encrypted = encryptDelegate({ secret: seed, masterKey: this.masterKey, ...account });
        return this.store.transaction(() => {
          this.eligible(input);
          if (this.store.db.prepare('SELECT thesis_id FROM accounts WHERE thesis_id=? OR (owner=? AND pda_index=? AND child_index=?) OR account=? OR (pda_index>0 AND parent_account=?)').get(thesisId, owner, pair.pdaIndex, account.childIndex, account.account, account.parentAccount)) throw new Error('Account namespace already reserved');
          this.store.db.prepare('INSERT INTO accounts(thesis_id,owner,account,delegate_public_key,parent_account,funding_account,pda_index,child_index,reserved_at,availability_slot) VALUES (?,?,?,?,?,?,?,?,?,?)').run(thesisId, owner, account.account, delegatePublicKey, account.parentAccount, account.fundingAccount, account.pdaIndex, account.childIndex, account.reservedAt, account.availabilitySlot);
          this.store.db.prepare('INSERT INTO credentials(thesis_id,ciphertext) VALUES (?,?)').run(thesisId, encrypted);
          this.store.audit({ owner, thesisId, kind: 'ACCOUNT_RESERVED', detail: account, now });
          return account;
        });
      } finally { seed.fill(0); }
    } finally { this.pending.delete(owner); }
  }
}
