## What this changes

<!-- One or two sentences. Which issue does this fix? -->

Closes #<!-- issue number -->

## Why

<!-- The problem, in plain language. What breaks, for whom, and how. -->

## How

<!-- The approach taken, and why this approach over the alternatives. -->

## Verification

<!-- Be specific and honest. What did you actually run? -->

- [ ] `yarn turbo run build` passes
- [ ] `yarn turbo run check-types` passes
- [ ] `yarn turbo run lint` passes *(if the touched package is linted)*
- [ ] Behaviour verified, not just types — describe how:

<!-- If any box is unchecked, say why. A partially verified PR is fine; a falsely
     verified one is not. -->

## Notes for the reviewer

<!-- Anything non-obvious: a risky area, a deliberate trade-off, a follow-up
     deliberately left out of scope, or a place where the implementation
     deliberately deviates from the issue's suggestion. -->

## Checklist

- [ ] One issue only — no unrelated changes
- [ ] No version bump, no publish, no merge
- [ ] Commit message follows `type(scope): summary`
- [ ] Docs updated if behaviour changed (`apps/docs`)

## Boundary checklist (RFC 0002 §6)

<!-- See rfcs/0002-kernel-boundaries.md. Uncheck only what this PR deliberately
     violates, and say why in "Notes for the reviewer". A PR that adds a feature
     failing the four-question test (§4.6) is out of scope for honocube. -->

- [ ] No new `*.table` (or persistence) config added to `AppConfig` — table-owning
      features are port-first packages (P1/P2)
- [ ] No vendor SDK or Node builtin added to `@honocube/api` — external services
      sit behind ports (P3)
- [ ] No domain nouns or brand strings in generic components (no invoices,
      warehouses, "HonoCube Enterprise Report"… in `ui`/`core`/`app` generic
      paths) (P4)
- [ ] Optional features register explicitly — nothing new woven into
      `factory.ts` admin routes (P5)
- [ ] No stubs, simulated behaviour, or fabricated data shipped as done (P6)
