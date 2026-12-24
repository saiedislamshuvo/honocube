# Backup & Recovery — Ops Recipe

Honocube ships **no backup feature** — and that is deliberate (RFC 0002 §8.4). Backups are deployment-specific; a framework that fabricates snapshot sizes and checksums is worse than one that says nothing. Use your platform's native tooling:

---

## Cloudflare (Workers + D1 + R2)

```bash
# D1 — export the database to a SQL dump
npx wrangler d1 export my-database --remote --output ./backups/my-db-$(date +%F).sql

# D1 — restore
npx wrangler d1 execute my-database --remote --file ./backups/my-db-2026-12-01.sql

# R2 — enable bucket versioning (wrangler.toml / dashboard)
#   [buckets]
#   binding = "ASSETS"
#   bucket_name = "assets"
#   → Bucket settings → Versioning → On
```

Schedule the export (cron / GitHub Action) and push the dump to R2 or an external bucket.

## Postgres

```bash
pg_dump "$DATABASE_URL" -Fc -f honocube-$(date +%F).dump
pg_restore --clean --if-exists -d "$DATABASE_URL" honocube-2026-12-01.dump
```

Point-in-time recovery: use your provider's WAL (Neon, RDS, Cloud SQL) — pg_dump is the portable baseline.

## MySQL

```bash
mysqldump --single-transaction --routines "$DATABASE_URL" > honocube-$(date +%F).sql
```

## SQLite / libSQL / Turso

```bash
sqlite3 ./local.db ".backup ./backups/local-$(date +%F).db"
# Turso: turso db dump <db-name> > dump.sql
```

## What honocube *does* give you

- **The schema is yours** — plugin tables come from the [feature-tables gists](./feature-tables.md) copied into your migrations; your backups cover them like any other table.
- **Ports, not lock-in** — every store adapter points at your database; no honocube-internal blob formats.
- **The outbox is in your DB** — webhook deliveries and jobs live in tables you back up.

## Restore drill

Run one quarterly: restore a dump into a scratch database, point `DATABASE_URL` at it, boot the API, and hit `/audit-logs` (with the audit plugin mounted) to confirm data. A backup you have never restored is a hope, not a backup.
