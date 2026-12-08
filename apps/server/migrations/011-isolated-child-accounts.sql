PRAGMA defer_foreign_keys = ON;
CREATE TABLE accounts_replacement (
  thesis_id TEXT PRIMARY KEY REFERENCES theses(id), owner TEXT NOT NULL, account TEXT NOT NULL UNIQUE,
  delegate_public_key TEXT NOT NULL UNIQUE, verified_at INTEGER,
  parent_account TEXT, funding_account TEXT,
  pda_index INTEGER CHECK(pda_index IS NULL OR (typeof(pda_index)='integer' AND pda_index BETWEEN 0 AND 100)),
  child_index INTEGER CHECK(child_index IS NULL OR (typeof(child_index)='integer' AND child_index BETWEEN 1 AND 100)),
  reserved_at INTEGER CHECK(reserved_at >= 0), availability_slot TEXT,
  owner_execution_paused INTEGER NOT NULL DEFAULT 0 CHECK(owner_execution_paused IN (0,1)), last_position_slot TEXT,
  CHECK ((parent_account IS NULL AND funding_account IS NULL AND pda_index IS NULL AND child_index IS NULL AND reserved_at IS NULL AND availability_slot IS NULL)
    OR (parent_account IS NOT NULL AND funding_account IS NOT NULL AND pda_index IS NOT NULL AND child_index IS NOT NULL AND reserved_at IS NOT NULL AND availability_slot IS NOT NULL
      AND ((pda_index=0 AND parent_account=funding_account AND account<>parent_account) OR (pda_index>0 AND child_index=1 AND parent_account<>funding_account AND account<>parent_account AND account<>funding_account))))
);
INSERT INTO accounts_replacement SELECT * FROM accounts;
DROP TABLE accounts;
ALTER TABLE accounts_replacement RENAME TO accounts;
CREATE UNIQUE INDEX accounts_parent ON accounts(parent_account) WHERE pda_index>0;
CREATE UNIQUE INDEX accounts_namespace ON accounts(owner,pda_index) WHERE pda_index>0;
CREATE UNIQUE INDEX accounts_isolated_child ON accounts(owner,pda_index,child_index) WHERE pda_index=0;
