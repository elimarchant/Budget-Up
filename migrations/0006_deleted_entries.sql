-- Who deleted an entry, so a partner who still has it open can be told. Only the id is kept, not what was in it.
CREATE TABLE deleted_entries (
  id         TEXT PRIMARY KEY,
  ledger_id  TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
  deleted_by TEXT NOT NULL REFERENCES users(id),
  deleted_at TEXT NOT NULL
);
