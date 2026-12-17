-- Who last edited an entry, so a partner editing it at the same time can be told who changed it. Empty = never edited.
ALTER TABLE transactions ADD COLUMN updated_by TEXT REFERENCES users(id);
