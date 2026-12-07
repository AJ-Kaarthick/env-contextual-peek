# Changelog

All notable changes to the **.env Contextual Peek** extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.1.0] - 2026-12-06

### Added
- **Project-Aware Framework Resolution**:
  - **Vite**: Follows Vite's official mode precedence (`.env.[mode].local` > `.env.[mode]` > `.env.local` > `.env`), separates `viteRoot` from `packageRoot`, and statically inspects literal `root`, `envDir` (including `false`), and `envPrefix` settings in `vite.config.*`.
  - **Next.js**: Follows Next.js precedence (`.env.$(NODE_ENV).local` > `.env.local` > `.env.$(NODE_ENV)` > `.env`), excludes `.env.local` in `test` mode, limits runtime resolution to project root, inspects literal `next.config.*` `env` keys, and conservatively supports `@next/env` `loadEnvConfig(projectDir)` setups.
  - **Node.js Native**: Recognizes `--env-file` and `--env-file-if-exists` CLI arguments per script (subsequent flags override preceding ones) without assuming `.env` auto-loading in plain Node projects.
  - **`dotenv`**: Conservatively inspects `dotenv/config` preload (`DOTENV_CONFIG_PATH` / `DOTENV_CONFIG_OVERRIDE`), `dotenv` CLI (`DOTENV_PATH` / `DOTENV_OVERRIDE`), and `dotenv.config({ path, override, processEnv })` with official array-path ordering and custom `processEnv` safety guards.
- **Explicit Context Selection & Uncertainty Transparency**:
  - Added `.env Contextual Peek: Select Environment Context` command persisted per project in workspace state.
  - Multi-mode or multi-script ambiguity stays explicitly unresolved rather than silently picking `development`.
  - Plain Node projects without an identified loader surface `.env*` files as unconfirmed candidates rather than asserting `Configured ✓`, with an opt-in assumed-convention mode clearly labeled as non-confirmed runtime behaviour.
- **Monorepo & Multi-Root Isolation**:
  - Per-project environment caches isolate sibling applications (`apps/web`, `apps/api`) and avoid false boundaries on shared libraries (`packages/shared`) without loaders or `.env*` files.
  - Concurrency-safe atomic cache refresh with debounced watchers for `.env*`, `package.json`, and framework configs.
- **Runtime vs. Template Separation & Environment Contract Audit**:
  - Conventional templates (`.env.example`, `.env.sample`, `.env.template`) are excluded from runtime resolution by default while remaining usable if explicitly loaded via `--env-file` or `dotenv`.
  - Added automatic background Environment Contract Auditing + `.env Contextual Peek: Run Environment Contract Audit` manual force-refresh command with bounded, cancellable, incrementally cached project scanning, unsaved `.env*` buffer synchronization, per-project canonical diagnostic ownership, native VS Code Problems diagnostics (missing from template, unreferenced template keys, duplicates, empty values, shadowed definitions), and a safe `Add 'KEY=' placeholder` Quick Fix.
- **Client Exposure Intelligence**:
  - Flags Vite `envPrefix` (including invalid empty `''` detection) and Next.js static `process.env.NEXT_PUBLIC_*` dot-access + `next.config.*` `env` bundle injection risks, with name-pattern heuristic warnings for sensitive-looking variable names.
- **Context-Aware Completion & Hardened Lexer**:
  - Added project-scoped `CompletionItemProvider` for `process.env.` and `import.meta.env.` (never exposing raw values or templates).
  - Lexical JS/TS scanner ignores comments, ordinary strings, regex literals, and unquoted dynamic bracket lookups.

### Security
- Restricted hover `MarkdownString.isTrusted` strictly to `{ enabledCommands: ['envContextualPeek.openDefinition', 'envContextualPeek.selectContext'] }`.
- Never executes project configs, `.js`/`.ts` files, or `.env` shell syntax, and never prints raw secret values in diagnostics, completions, or logs.

## [1.0.1] - 2026-09-12

### Changed
- Added repository, issues, and homepage links to extension manifest.
- Updated documentation with direct links to the GitHub repository and issue tracker.
- Cleaned up packaging configuration to leverage verified repository metadata.

## [1.0.0] - 2026-09-12

### Added
- **Contextual Hover Information**: Peek at environment variable configurations directly in JavaScript and TypeScript source files.
- **Go to Definition Support**: Native editor navigation (`F12` or `Cmd+Click` / `Ctrl+Click`) on `process.env.*` and `import.meta.env.*` jumps directly to the matching `.env*` line.
- **Safe .env Parser**, **Masked Values by Default**, **Commands**, and **Automatic Caching**.
