-- Posts resource table (yours — Honocube imposes no schema).
CREATE TABLE posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT,
  version INTEGER NOT NULL DEFAULT 1
);

-- Opt-in Honocube tables used by this deployment.
-- Write guard: atomicity.writeGuard on D1 (CAS batch abort).
CREATE TABLE honocube_write_guard (
  id TEXT PRIMARY KEY,
  ok INTEGER NOT NULL CHECK (ok = 1)
);

-- Idempotency: backing table for createSqliteIdempotencyStorage.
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
