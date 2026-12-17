-- Maaser settings per budget: on/off, and the percentage over time.
-- When off, maaser is hidden in the app and the email, but it is still worked out from the entries,
-- so turning it back on shows the right balance straight away.
ALTER TABLE ledgers ADD COLUMN maaser_enabled INTEGER NOT NULL DEFAULT 1;

-- The percentage that applies from `from_month` (YYYY-MM) until the next row. No rows = 10%.
-- '0000-01' means "from the very start".
CREATE TABLE maaser_rates (
  ledger_id  TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
  from_month TEXT NOT NULL,
  pct        INTEGER NOT NULL CHECK (pct BETWEEN 1 AND 100),
  PRIMARY KEY (ledger_id, from_month)
);
