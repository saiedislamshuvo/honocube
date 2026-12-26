# @honocube/core

Pure headless data layer, state machines, and theme contracts for HonoCube.
Contains **ZERO** UI rendering components, styling tokens, or Tailwind/Radix dependencies.

> **Not yet published:** this package is part of unreleased
> `main`. The install command below will not fetch this code until
> the next release (npm `latest` for `@honocube/api` is **2.0.2**).
> Clone the monorepo and use the workspace package meanwhile.

> **Charter**: core is headless — `src/` is `config`, `client`, `form`,
> `table`, `page`, `navigation`, `workflow`, `metadata`, `theme`
> (generic slots only), `utils`. Shell/view prop types live in
> `@honocube/app`; plugin screen props in each plugin's `./ui`; chart/
> barcode props in `@honocube/ui/extras`; shared contracts in
> `@honocube/contracts` (re-exported here for convenience). Core must
> never import `@honocube/api` runtime (locked by
> `tests/no-api-imports.test.ts`).
>
> Migration: shell/view prop types (`TableViewProps`, `WorkspaceShellProps`,
> …) moved from `@honocube/core` to `@honocube/app`; plugin dialog props
> to the owning plugin's `./ui`; `MetricCardProps`/`BarcodeFieldProps`/…
> to `@honocube/ui/extras`.

## Overview

`@honocube/core` provides the foundational headless primitives for building enterprise web applications, CRMs, and ERPs with HonoCube:

- **Collection & App Definitions**: `defineCollection`, `defineApp`
- **API Client & Networking**: `createApiClient`, `ApiClientError`
- **React Query Hooks**: `AppProvider` (sets up the TanStack QueryClient: explicit `queryClient` prop wins, an ancestor `QueryClientProvider` is reused, otherwise a default is created), `useApp`, `useCollectionQuery`, `useCollectionMutation`, `useApiClient`
- **Headless Table Engine**: `useCollectionList`, `generateColumnsFromCollection`, `url-sync`
- **Headless Form Engine**: `useCollectionForm`, `useChildCollection`, `createChildCollectionHelper`, `evaluateComputedFields`, `evaluateFieldCapability`, `validateRecord`, `validateField`, `getDefaultFormValues`
- **Workflow State Machine Engine**: `useCollectionWorkflow`, `getCurrentWorkflowState`, `getStateMetadata`, `isRecordLocked`, `getAvailableTransitions`
- **Routing Resolution**: `resolveWorkspaceRoute`
- **Theme Contracts**: `createTheme`, `isHonoCubeTheme`, `resolveTheme`, `HonoCubeTheme`, `ThemeComponents`
- **Type Definitions**: Comprehensive TypeScript models for fields, collections, views, workflows, and workspace applications

## Backend contract

The frontend config is its own declaration, separate from the backend
resource definition. Importing the backend definition is optional:
`defineCollection({ resource })` derives the contract facts (mounted
`methods`, `metadata` opt-in, `workflow`, kernel-managed
`systemFields`, `tenantField`), and explicit frontend config overrides
any of them. A hand-written collection declares the same facts itself:

- **Resources live in routes**: set `endpoint` to the actual mount path;
  without it, `/api/<name>` is assumed.
- **Opt-in methods**: `transition`, `batch-*`, `import`, `restore`,
  `aggregate`, and `sync-downstream` are only offered when declared in
  `methods`. With no `methods` mirror, only the default CRUD methods
  are assumed. A `permissions` config default-hides every method it
  does not explicitly grant; the server still authorizes.
- **Workflow**: actions execute through `POST /:id/transition`
  (`{ action, reason?, expectedState?, expectedVersion? }`), never a
  PATCH of the status field. The backend `actions` shape and the
  detail response's `allowedActions` are honored; `requireReason`
  actions prompt for a reason.
- **Kernel fields** (tenant, timestamps, soft-delete stamp, hidden
  fields, naming series, workflow status, computed/read-only fields)
  are stripped from write payloads and rendered read-only in forms.
  Metadata values ride as the nested `metadata` object only when the
  collection mirrors `metadata: true`.
- **Realtime**: the tenant is resolved by the server from the request;
  it is never sent as an events-URL query parameter.

## Installation

```bash
yarn add @honocube/core
# or
npm install @honocube/core
```

## Peer Dependencies

Ensure your project installs the compatible peer dependencies:
- `react` (`^18.0.0 || ^19.0.0`)
- `react-dom` (`^18.0.0 || ^19.0.0`)
- `@tanstack/react-query` (`^5.0.0`)
- `@tanstack/react-table` (`^8.0.0 || ^9.0.0`)
- `@tanstack/react-form` (`^0.40.0 || ^1.0.0`)

## License

MIT © [Saied Islam Shuvo](https://github.com/saiedislamshuvo)
