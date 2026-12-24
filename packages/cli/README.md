# @honocube/cli

HonoCube CLI — honocube generate emits plugin schema DDL.

Part of the [Honocube](https://github.com/saiedislamshuvo/honocube)
monorepo — a headless resource framework (kernel/builder) on Hono +
Drizzle; applications and ERPs are built on it. Pre-1.0: the API may
change between minor releases until 1.0.

> **Not yet published:** this package is part of unreleased
> `main`. The install command below will not fetch this code until
> the next release (npm `latest` for `@honocube/api` is **2.0.2**).
> Clone the monorepo and use the workspace package meanwhile.

## Install

```bash
npm install @honocube/cli
```

## Usage

```bash
# Emit a plugin package's checked-in schema DDL into your migrations:
npx honocube generate audit --dialect postgres --out ./db/migrations
npx honocube generate currency            # sqlite by default, ./db
npx honocube generate --list              # plugins + tables
npx honocube --help

# The legacy form without the subcommand means the same thing:
npx honocube audit --dialect mysql --out ./db/migrations
```

## Notes

- The plugin package must be installed in your project — the CLI copies its checked-in `schema/<dialect>.sql` and prints the Drizzle table-factory import (`declareXTable`) for your schema.
- Plugins with tables: audit, webhooks, metadata, notifications, automation, media, email, currency, domains. `@honocube/import` owns no tables (it writes into your resource tables).
- Dialect availability is per package (e.g. currency/domains ship sqlite DDL); a missing dialect errors with the available list instead of guessing.

Docs: [honocube.com](https://honocube.com) ·
[`apps/docs`](https://github.com/saiedislamshuvo/honocube/tree/main/apps/docs)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
