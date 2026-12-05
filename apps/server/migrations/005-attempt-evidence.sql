ALTER TABLE attempts ADD COLUMN action TEXT CHECK (action IN ('entry','exit'));
ALTER TABLE attempts ADD COLUMN expected_position_lots TEXT;
ALTER TABLE attempts ADD COLUMN proposed_base_lots TEXT;
ALTER TABLE attempts ADD COLUMN trigger_observations TEXT;
ALTER TABLE attempts ADD COLUMN receipt TEXT;
