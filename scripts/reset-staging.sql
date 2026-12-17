-- Empties the STAGING database. Run with `npm run staging:reset`. A new table with people's data must be added here.
DELETE FROM password_resets;
DELETE FROM summary_log;
DELETE FROM maaser_rates;
DELETE FROM maaser_gives;
DELETE FROM defaults_applied;
DELETE FROM deleted_entries;
DELETE FROM transactions;
DELETE FROM defaults;
DELETE FROM invites;
DELETE FROM members;
DELETE FROM login_attempts;
DELETE FROM sessions;
DELETE FROM categories WHERE parent_id IS NOT NULL;
DELETE FROM categories;
DELETE FROM ledgers;
DELETE FROM users;
