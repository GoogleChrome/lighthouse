# Lighthouse Agent Guidelines

For deeper background on architecture and audit/gatherer checklists, see [`CONTRIBUTING.md`](./CONTRIBUTING.md) and [`docs/architecture.md`](./docs/architecture.md).

## Verification

Always validate changes before finishing:

- **Unit tests (targeted):** `yarn mocha <path/to/test-file.js>` — do **not** run `yarn unit` (it takes too long).
- **Smoke tests (targeted):** `yarn smoke <test-id>` (e.g., `yarn smoke a11y`).
- **Type-check & lint:** `yarn type-check` and `yarn lint --fix`.
- **Golden LHR & i18n strings:** run `yarn update:sample-json` after changes that affect LHR output or `UIStrings` (this also runs `yarn i18n:collect-strings` and updates `core/test/results/sample_v2.json` and flow fixtures).

## Code Style, Types & i18n

- Lighthouse is JavaScript typed with JSDoc via TypeScript `checkJs` (`tsconfig-all.json`); shared type definitions live in `types/`.
- User-facing strings must be defined in `UIStrings` with JSDoc descriptions and formatted via `i18n.createIcuMessageFn(import.meta.url, UIStrings)`.
- Do not hand-edit generated files (`shared/localization/locales/en-US.json`, `en-XL.json`, `core/test/results/sample_v2.json`, etc.) — regenerate them with the corresponding `yarn` script.

## Repo Map

- `core/` — driver, gatherers, computed artifacts, audits, config, and unit tests (`core/test/`)
- `report/` — HTML report renderer and tests (`report/test/`)
- `shared/` — shared utilities and localization (`shared/localization/`)
- `cli/` — CLI entrypoint and smokehouse end-to-end tests (`cli/test/smokehouse/`)
- `types/` — TypeScript `.d.ts` definitions for LHR, artifacts, config, etc.

## Commit Messages & PR Titles

Lighthouse uses [Conventional Commits](https://conventionalcommits.org/) enforced on PR titles by `commitlint` (all PRs are squashed).

Format:

```text
type(scope): subject
```

### Allowed Types

Defined in [`.cz-config.js`](./.cz-config.js):

- `new_audit` — A new audit
- `core` — Driver, gatherers, (non-new) audits, computed artifacts, LHR JSON, etc.
- `tests` — Tests, smokehouse, etc.
- `i18n` — Internationalization
- `docs` — Documentation
- `deps` — Dependency bumps only
- `report` — Report, UI, renderers
- `cli` — CLI
- `clients` — Extension, DevTools, or Lightrider
- `misc` — Build, release, CI, or anything else

### Formatting Rules

Defined in [`commitlint.config.js`](./commitlint.config.js):

- Header must be **≤ 80 characters**.
- `type` and `scope` must be **lowercase**.
- `subject` must be pithy, direct, and imperative; do not capitalize the first word (no sentence-case, start-case, pascal-case, or upper-case) and do not end with a period (`.`).

### Scope Conventions

- `scope` is optional, but recommended when a change targets a specific area or audit.
- For changes to a specific audit, gatherer, or metric — even when they also touch `report/` — prefer `core(<audit-or-area>):` (e.g. `core(cls):`, `core(source-maps):`, `core(cls-culprits-insight):`).
- Use bare `report:` or a report sub-area (e.g. `report(flow):`) for general report/renderer changes; avoid audit-specific scopes on `report` (e.g. prefer `core(cls):` over `report(cls):`).
