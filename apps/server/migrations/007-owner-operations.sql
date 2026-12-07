CREATE TABLE owner_operations (
  id TEXT PRIMARY KEY, thesis_id TEXT NOT NULL REFERENCES theses(id), owner TEXT NOT NULL,
  operation TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('PREPARED','SIGNED_REVIEW_ONLY','UNCERTAIN','CONFIRMED','FAILED','EXPIRED')),
  request TEXT NOT NULL, before_state TEXT NOT NULL, unsigned_transaction TEXT NOT NULL,
  blockhash TEXT NOT NULL, last_valid_block_height TEXT NOT NULL, fee_lamports TEXT NOT NULL,
  signed_bytes BLOB, transaction_id TEXT UNIQUE, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  CHECK ((signed_bytes IS NULL AND transaction_id IS NULL) OR (signed_bytes IS NOT NULL AND transaction_id IS NOT NULL))
);
CREATE UNIQUE INDEX owner_operations_unresolved_owner ON owner_operations(owner) WHERE status IN ('PREPARED','SIGNED_REVIEW_ONLY','UNCERTAIN');
CREATE INDEX owner_operations_thesis ON owner_operations(thesis_id, created_at);
ALTER TABLE accounts ADD COLUMN owner_execution_paused INTEGER NOT NULL DEFAULT 0 CHECK(owner_execution_paused IN (0,1));
