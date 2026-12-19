-- Posts resource table (yours — Honocube imposes no schema).
CREATE TABLE posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT,
  version INTEGER NOT NULL DEFAULT 1
);

-- Idempotency: backing table for createSqliteIdempotencyStorage
-- (shared store, so node-multi instances share one key space).
CREATE TABLE honocube_idempotency (
  key TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  status TEXT NOT NULL,
  claim_token TEXT,
  response_status INTEGER,
  response_headers TEXT,
  response_body TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX honocube_idempotency_expires_at_idx
  ON honocube_idempotency (expires_at);
