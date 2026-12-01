# Theme Contract (Pluggable Admin UI)

HonoCube's admin UI is built on a **pluggable theme contract**: the headless layer (`@honocube/core`) decides *what* each part of the workspace does, and a theme decides *how it looks and behaves*. The reference theme ships in `@honocube/app`; you can replace any slot with your own components.

---

## The two layers

| Layer | Package | Responsibility |
|---|---|---|
| **Headless** | `@honocube/core` | Collection/form/table state machines, routing, and the **typed slot contract** (`HonoCubeTheme`, `ThemeComponents`) |
| **Presentation** | `@honocube/ui` | Unopinionated shadcn/Radix primitives (button, dialog, select, …). Themes *compose* these; they never encode workspace behavior |
| **Reference theme** | `@honocube/app` | The canonical default theme: shell, views, and field widgets wired to the headless engines |

A theme never talks to the database or the API — it receives state and callbacks through the slot props (all defined in `@honocube/core`).

---

## The slot registry

A theme is a `HonoCubeTheme` object. Every slot is **optional** — anything you omit falls back to the default theme (`resolveTheme` deep-merges your theme over the base).

```ts
import { createTheme, type HonoCubeTheme } from "@honocube/core";

export const myTheme: HonoCubeTheme = createTheme({
  name: "acme-corporate",
  version: "1.0.0",
  description: "Acme dense ERP look",
  defaultMode: "dark",
  defaultPreset: "blue",
  components: {
    // Shell slots
    Shell, Sidebar, Topbar, Dashboard, Page,

    // Collection views (each receives typed props from core)
    views: {
      table: MyTableView,
      form: MyFormView,
      kanban: MyKanbanView,
      // … formPage, formDialog, formSheet, multiView, detail,
      //   calendar, list, grid, tree, spreadsheet,
      //   singleton, settings, childTable, sidePanel,
      //   documentHeader, workflowActionBar
    },

    // Field renderers keyed by field type or field name
    fields: {
      default: MyFormField,
      date: MyDatePicker,
    },

    notFound: MyNotFound,
  },
});
```

### Slot groups

| Group | Slots | When to replace |
|---|---|---|
| **Shell** | `Shell`, `Sidebar`, `Topbar`, `Dashboard`, `Page` | Brand layout: sidebar density, top-bar actions, dashboard composition |
| **Views** | `views.table`, `views.form`, `views.formPage`, `views.formDialog`, `views.formSheet`, `views.multiView`, `views.detail`, `views.kanban`, `views.calendar`, `views.list`, `views.grid`, `views.tree`, `views.spreadsheet`, `views.singleton`, `views.settings`, `views.childTable`, `views.sidePanel`, `views.documentHeader`, `views.workflowActionBar` | Per-view presentation (dense tables, drawer forms, custom pipeline cards) |
| **Fields** | `fields.default` + per-type/per-name overrides | Input widgets (date pickers, masked numerics, signature pads) |
| **Fallback** | `notFound` | 404 / unknown-collection state |

Every slot component receives its full typed props from `@honocube/core` (`TableViewProps`, `FormViewProps`, `FormFieldProps`, …) — implement the slot, keep the contract, and the headless engines keep working.

---

## Theme metadata

| Field | Type | Meaning |
|---|---|---|
| `name` | `string` (required) | Unique theme id (`"default"`, `"erpnext-dense"`, …) |
| `version` | `string?` | Theme version |
| `description` | `string?` | Design-language note |
| `defaultMode` | `"light" \| "dark" \| "system"?` | Initial appearance |
| `defaultPreset` | `string?` | Color preset (`"zinc"`, `"blue"`, … or a custom brand preset) |
| `components` | `ThemeComponents?` | The slot registry |

Helpers exported by `@honocube/core`:

- **`createTheme(theme)`** — define a theme with type safety (normalizes the `views`/`fields` maps).
- **`resolveTheme(custom, base)`** — deep-merge: your slots win, unspecified slots fall back to `base` (typically the default theme).
- **`isHonoCubeTheme(value)`** — type guard for dynamic theme loading.

---

## What `@honocube/ui` guarantees

`@honocube/ui` stays **unopinionated presentation primitives** (shadcn/ui + Radix): buttons, dialogs, selects, tables, tooltips. A theme may restyle or replace them freely; nothing in `@honocube/ui` knows about workspaces, collections, or workflows.

Two deliberate exceptions live outside the primitives today (charts and barcode/QR encoders) and are scheduled to move to an `@honocube/ui-extras` package — see [RFC 0002 §8](https://github.com/saiedislamshuvo/honocube/blob/main/rfcs/0002-kernel-boundaries.md).

---

## Where slot types live (the core charter)

The prop vocabulary a theme consumes is **generic slot contracts only** — that is `@honocube/core`'s `views/types.ts` (RFC 0003 Phase 5.5). Domain prop types do not belong there:

| Type kind | Home |
|---|---|
| Theme slot props (`TableViewProps`, `FormFieldProps`, `Shell`…) | `@honocube/core` |
| Shared type contracts (`ChartSeries`, scanner props, email template types…) | `@honocube/contracts` |
| Domain widget props (documents, inventory, org, finance) | `@honocube/pack-erp` |
| Component-internal props (charts, barcode/QR) | `@honocube/ui-extras` |

If you are adding a prop type, ask which row it falls in before putting it in core.

---

## Must vs may

A compliant theme **must**:

1. Implement `fields.default` (every field type without a specific override renders through it).
2. Preserve each slot's prop contract (the headless engines drive state; the theme renders and calls back).
3. Work in both light and dark appearance if it ships color (or pin `defaultMode`).

A theme **may**:

- Replace any subset of slots (partial themes are first-class via `resolveTheme`).
- Add its own components outside the registry.
- Target a density or domain (e.g. a dense ERP table theme) — domain *layouts* live in theme/example packs, never in the framework (RFC 0002 P4).

---

## Follow-up packages

Per RFC 0001 §3, dedicated theme packages (`@honocube/theme-shadcn`, `@honocube/theme-dense`) are planned follow-ups. Until then the reference theme in `@honocube/app` (`defaultTheme`) is the canonical example — read its source as the worked implementation of this contract.
