-- Finalized RPC and local-native VM slots are exact u64 decimal strings.
ALTER TABLE accounts ADD COLUMN last_position_slot TEXT;
