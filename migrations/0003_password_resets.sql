-- Forgot-password one-time codes (OTP). One active code per user; only a hash of the code is stored.
CREATE TABLE password_resets (
  user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash    TEXT NOT NULL,
  expires_at   INTEGER NOT NULL,   -- epoch ms
  attempts     INTEGER NOT NULL DEFAULT 0,
  sent_at      INTEGER NOT NULL,   -- epoch ms of the latest code (1 per minute)
  window_start INTEGER NOT NULL,   -- start of the current hour window
  sent_count   INTEGER NOT NULL DEFAULT 1  -- codes sent in this window (max 5 per hour)
);
