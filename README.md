# .env Contextual Peek

[![Version](https://img.shields.io/badge/version-1.1.0-blue.svg)](https://github.com/AJ-Kaarthick/env-contextual-peek)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/AJ-Kaarthick/env-contextual-peek/blob/main/LICENSE)
[![GitHub](https://img.shields.io/badge/GitHub-Repository-181717.svg?logo=github)](https://github.com/AJ-Kaarthick/env-contextual-peek)

**Framework-aware environment intelligence for JavaScript and TypeScript — inspect `.env` provenance, framework precedence, contract completeness, and client-exposure risks directly from your editor.**

`.env Contextual Peek` operates 100% locally using static analysis. It helps developers answer:
- Which `.env*` files participate in *this* app inside a monorepo or multi-root workspace?
- Which file definition wins under Vite, Next.js, Node.js `--env-file`, or `dotenv`?
- Is the current context inferred from a script, manually selected, or unresolved across multiple scripts?
- Does this variable match the project's `.env.example` contract?
- Could referencing this variable expose a value to browser-side JavaScript bundles?

---

## Example Hover Preview

### Configured (File-Defined) Variable

Hovering over `process.env.DATABASE_URL` in a Next.js app (`development` mode):

```markdown
### DATABASE_URL

**Context:** @repo/web — Next.js · development — inferred from script
File-defined ✓ (external OS/CI process.env values take precedence at runtime)
**Source:** `.env.local` (line 5)
**Value:** `••••••••` 🔒
**Overrides:** `.env`
**Precedence:** Next.js (development): process.env > .env.development.local > .env.local > .env.development > .env

Open definition
```

### Plain Node.js Without an Explicit Loader

Node.js does **not** load `.env` files automatically. When no `--env-file` or `dotenv` loader is detected, `.env Contextual Peek` refuses to claim a variable is configured:

```markdown
### DATABASE_URL

**Context:** plain-node — Generic — no loader detected
No automatic .env loader detected ⚠
Plain Node.js does not automatically load .env files.
**Candidate files (not confirmed loaded):** `.env`
**Value:** `••••••••` 🔒

Select Environment Context
```

---

## Supported Frameworks, Modes & Precedence

`.env Contextual Peek` performs **static analysis** of `package.json`, framework configs, and workspace files. It never claims to read your live running process or external shell/CI environment variables.

### 1. Vite
- **Participating Files (Highest to Lowest):**
  1. *(External)* Pre-existing OS/process environment variables *(cannot be inspected statically)*
  2. `.env.[mode].local`
  3. `.env.[mode]`
  4. `.env.local`
  5. `.env`
- **Root & `envDir` Separation:** Separates `viteRoot` from `packageRoot`. Static literal `root` and `envDir` values in `vite.config.*` (and positional CLI root args) are resolved against the selected run profile's static working directory, and relative `envDir` resolves against `viteRoot`. Setting `envDir: false` disables `.env` loading.
- **`NODE_ENV` vs Mode:** Kept distinct in UI and file resolution.

### 2. Next.js
- **Participating Files (Highest to Lowest):**
  1. *(External)* `process.env` *(cannot be inspected statically)*
  2. `.env.$(NODE_ENV).local`
  3. `.env.local` *(**excluded** when `NODE_ENV=test`)*
  4. `.env.$(NODE_ENV)`
  5. `.env`
- **Project Root Only:** `.env*` files inside `src/` do not participate.
- **Valid Test Mode Evidence:** Recognizes `test` mode only from explicit `NODE_ENV=test` scripts, static test runner configs setting `NODE_ENV=test`, conservative static `@next/env` `loadEnvConfig(projectDir)` setup calls, or manual selection (`next test` is not a valid Next.js CLI command and is rejected).

### 3. Node.js Native (`--env-file` / `--env-file-if-exists`)
- **Explicit Loading Only:** Plain Node projects do not auto-load `.env`.
- **Precedence:** Existing `process.env` > subsequent `--env-file*` arguments > earlier `--env-file*` arguments.
- **Script Isolation:** Paths resolve relative to each script's static working directory. Unrelated scripts are never merged.

### 4. `dotenv`
- **Invocation-Specific Recognition:**
  - Preload (`node -r dotenv/config`, `import 'dotenv/config'`): honors `DOTENV_CONFIG_PATH` / `DOTENV_CONFIG_OVERRIDE` when statically present.
  - `dotenv` CLI: honors `DOTENV_PATH` / `DOTENV_OVERRIDE` and `-e` / `-o` flags.
  - Programmatic (`dotenv.config({ path, override })`): first path wins by default (`override: false`); later path wins when `override: true`.
  - Custom `processEnv` (`dotenv.config({ processEnv: customObj })`): marked unsupported for ordinary `process.env` resolution.
- **`dotenv-expand`:** Not executed; variable expansion syntax is displayed literally.

---

## Explicit vs. Inferred vs. Unresolved Contexts

- **No Silent `development` Default on Ambiguity:** If `package.json` defines multiple distinct modes or loader scripts (e.g., `vite` dev vs `vite build`, `next dev` vs `next build`, or multiple `--env-file` scripts), the context remains **unresolved** until you pick one in **`.env Contextual Peek: Select Environment Context`**.
- **Inferred Script Context:** When a single unambiguous script (or a user-selected script) is active, only what that script statically establishes is inferred and labeled as static inference, not live runtime state.
- **Manually Assumed Convention:** You may explicitly opt into `Conventional dotenv-style (.env.local > .env) [Assumed Convention]`, which is clearly labeled as a manually assumed convention rather than confirmed runtime behaviour.
- **Unsupported Dynamic Configs:** Dynamically computed `vite.config.*` / `next.config.*` functions, shell `cd` / `$VAR` expansions, workspace launchers (`turbo`, `nx`, `pnpm --filter`), and unreached `dotenv.config()` files are surfaced as `unknown` or candidate-only rather than guessed.

---

## Runtime Sources vs. Templates & Contract Audit

- **Template Separation:** `.env.example`, `.env.sample`, `.env.template`, `.env.dist`, and `.env.schema` are treated as **contract templates**, excluded from runtime resolution and completions by default. (If a Node `--env-file` or `dotenv` loader explicitly targets `.env.example`, it participates as a runtime source for that loader while retaining its template role.)
- **Environment Contract Audit (Automatic + `.env Contextual Peek: Run Environment Contract Audit`):**
  - Automatically runs silently in the background as a lightweight, project-scoped linter whenever supported projects load, `.env*` buffers or files change (including unsaved edits in `.env*` tabs), JS/TS files are saved, or framework contexts update — without needing manual re-runs or intrusive prompts.
  - Performs a bounded, cancellable, incrementally cached scan of JS/TS source files owned by each eligible project (excluding `node_modules`, `.git`, `dist`, `build`, `coverage`, `.next`, nested sibling/child projects, etc., capped at 2,000 files / 1 MB per file).
  - Separates checks cleanly:
    1. **Structural checks** (*duplicate keys* and *empty `KEY=` definitions in non-template `.env*` files*) run regardless of context resolution readiness.
    2. **Template checks** (*source references missing from the selected template*, phrased noting CI/shell runtime availability, and *unused template keys*) run automatically when a single unambiguous template exists or a project-specific template has been selected via **Run Environment Contract Audit**.
    3. **Precedence checks** (*shadowed definitions across participating `.env*` files*) run only when runtime resolution is confidently `ready`.
  - **Safe Quick Fix:** Offers `Add 'KEY=' placeholder` to insert an empty key into the selected template and refreshes diagnostics automatically without ever copying secret values.
  - **Manual Command (`envContextualPeek.runContractAudit`):** Always available to force a fresh full scan, switch between multiple templates, or inspect a sanitized summary in the Output channel.

---

## Client Exposure Intelligence

- **Vite:** Flags `import.meta.env.<KEY>` matching `VITE_` or statically configured `envPrefix`. Empty `envPrefix: ''` is flagged as an invalid Vite configuration; dynamic `envPrefix` is marked `unknown`.
- **Next.js:** Flags direct static dot accesses (`process.env.NEXT_PUBLIC_*`) as build-time client-inline candidates (bracket/dynamic accesses are noted as not guaranteed to inline), and inspects literal `next.config.*` `env` keys regardless of prefix. Static analysis cannot determine exact client vs. server chunk reachability.
- **Sensitive-Name Warnings:** Variables exposed to client bundles whose names match sensitive patterns (`SECRET`, `PASSWORD`, `PRIVATE_KEY`, `API_KEY`, `DATABASE_URL`, etc.) receive a name-pattern heuristic warning. This is **not** proof that the value is an actual secret.

---

## Monorepo & Multi-Root Project Isolation

- Discovers application contexts per workspace folder while avoiding false boundaries on shared libraries (such as `packages/shared` with no framework, loader scripts, or `.env*` files).
- Sibling applications (`apps/web`, `apps/api`) maintain independent caches, precedence rules, hovers, definitions, and completions.

---

## Supported Syntax

Recognized across `.js`, `.ts`, `.jsx`, `.tsx`, `.mjs`, `.cjs`, `.mts`, `.cts` (ignoring comments, string literals, regex literals, non-interpolated template text, and unquoted dynamic lookups `process.env[varName]`):
- `process.env.VARIABLE_NAME`, `process.env["VARIABLE_NAME"]`, `process.env['VARIABLE_NAME']`, ``process.env[`VARIABLE_NAME`]``
- `import.meta.env.VARIABLE_NAME`, `import.meta.env["VARIABLE_NAME"]`, `import.meta.env['VARIABLE_NAME']`, ``import.meta.env[`VARIABLE_NAME`]``

---

## Commands & Configuration

### Commands
- **`.env Contextual Peek: Select Environment Context`** (`envContextualPeek.selectContext`)
- **`.env Contextual Peek: Run Environment Contract Audit`** (`envContextualPeek.runContractAudit`)
- **`.env Contextual Peek: Open Environment File`** (`envContextualPeek.openEnvFile`)
- **`.env Contextual Peek: Refresh Environment Variables`** (`envContextualPeek.refresh`)

### Configuration

| Setting | Type | Default | Description |
|---|---|---|---|
| `envContextualPeek.showValues` | `boolean` | `false` | Unmasks values in hovers. **Warning:** Enabling this may expose sensitive secrets in your editor UI. |

---

## Security & Privacy

- **Masked by Default:** Hover values render as `••••••••` unless `envContextualPeek.showValues` is enabled.
- **Zero Secret Leakage:** Raw values are never emitted in diagnostics, completion items, audit summaries, or logs.
- **No Code Execution:** Never executes `vite.config.*`, `next.config.*`, project JS/TS files, or `.env` shell syntax.
- **Never Reads Host Process Env:** Never reads the VS Code extension host's `process.env`.
- **100% Offline & Zero Telemetry:** Zero analytics, zero telemetry, zero external network requests.

---

## Limitations

- **Static Workspace Analysis Only:** Cannot read OS/shell/CI environment variables or evaluate dynamically computed JS configs.
- **JavaScript / TypeScript Scope:** Does not support Python, Go, Rust, or aliased/destructured env objects (`const env = process.env; env.FOO`).

---

## Repository & Feedback

- **GitHub Repository:** [https://github.com/AJ-Kaarthick/env-contextual-peek](https://github.com/AJ-Kaarthick/env-contextual-peek)
- **Issue Tracker:** [https://github.com/AJ-Kaarthick/env-contextual-peek/issues](https://github.com/AJ-Kaarthick/env-contextual-peek/issues)

---

## License

This project is licensed under the MIT License.
