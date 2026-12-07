ALTER TABLE accounts ADD COLUMN parent_account TEXT;
ALTER TABLE accounts ADD COLUMN funding_account TEXT;
ALTER TABLE accounts ADD COLUMN pda_index INTEGER CHECK (pda_index IS NULL OR (typeof(pda_index) = 'integer' AND pda_index BETWEEN 1 AND 100));
ALTER TABLE accounts ADD COLUMN child_index INTEGER CHECK (child_index = 1);
ALTER TABLE accounts ADD COLUMN reserved_at INTEGER CHECK (reserved_at >= 0);
ALTER TABLE accounts ADD COLUMN availability_slot TEXT CHECK (
  (parent_account IS NULL AND funding_account IS NULL AND pda_index IS NULL AND child_index IS NULL AND reserved_at IS NULL AND availability_slot IS NULL)
  OR
  (parent_account IS NOT NULL AND funding_account IS NOT NULL AND pda_index IS NOT NULL AND child_index IS NOT NULL AND reserved_at IS NOT NULL AND availability_slot IS NOT NULL)
);
CREATE UNIQUE INDEX accounts_parent ON accounts(parent_account) WHERE parent_account IS NOT NULL;
CREATE UNIQUE INDEX accounts_namespace ON accounts(owner,pda_index) WHERE pda_index IS NOT NULL;
