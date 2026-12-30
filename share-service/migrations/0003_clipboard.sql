CREATE TABLE IF NOT EXISTS clips (
 id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES publishers(id),
 content TEXT NOT NULL, name TEXT NOT NULL, device TEXT NOT NULL,
 bytes INTEGER NOT NULL, object_key TEXT, created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS clips_owner_time ON clips(owner, created DESC);
