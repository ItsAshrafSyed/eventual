DROP INDEX owner_operations_unresolved_owner;
CREATE UNIQUE INDEX owner_operations_unresolved_owner ON owner_operations(owner) WHERE operation <> 'revoke' AND status IN ('PREPARED','SIGNED_REVIEW_ONLY','UNCERTAIN');
CREATE UNIQUE INDEX owner_operations_unresolved_revoke ON owner_operations(thesis_id) WHERE operation = 'revoke' AND status IN ('PREPARED','SIGNED_REVIEW_ONLY','UNCERTAIN');
