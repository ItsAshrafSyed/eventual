-- The existing action column describes exposure direction; rule_id identifies the signed action.
ALTER TABLE attempts ADD COLUMN native_market TEXT;
ALTER TABLE attempts ADD COLUMN receipt_evidence TEXT;
ALTER TABLE attempts ADD COLUMN trigger_evaluation TEXT;
