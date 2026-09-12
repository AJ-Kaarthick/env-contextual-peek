# Changelog

All notable changes to the **.env Contextual Peek** extension will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.1] - 2026-09-12

### Changed
- Added repository, issues, and homepage links to extension manifest.
- Updated documentation with direct links to the GitHub repository and issue tracker.
- Cleaned up packaging configuration to leverage verified repository metadata.

## [1.0.0] - 2026-09-12

### Added
- **Contextual Hover Information**: Peek at environment variable configurations directly in JavaScript and TypeScript source files.
  - Displays variable name, configuration status (`Configured ✓` or `Not configured ⚠`), winning source `.env*` file, and masked value.
  - Lists secondary `.env*` files where the variable is also defined.
  - Safe inline "Open definition" command link to jump straight to the definition line in the active environment file.
- **Go to Definition Support**: Native editor navigation (`F12` or `Cmd+Click` / `Ctrl+Click`) on `process.env.*` and `import.meta.env.*` jumps directly to the matching `.env*` line.
- **Supported Syntax**:
  - `process.env.VARIABLE_NAME`
  - `process.env["VARIABLE_NAME"]`
  - `process.env['VARIABLE_NAME']`
  - `import.meta.env.VARIABLE_NAME`
  - `import.meta.env["VARIABLE_NAME"]`
  - `import.meta.env['VARIABLE_NAME']`
- **Safe .env Parser**:
  - Handles comments (full line `#` and inline `#`), whitespace trimming, single and double quotes with escape sequences, empty values, and multiline strings.
  - Graceful recovery on malformed lines without crashing.
  - Strict security: does not evaluate expressions, execute shell commands, or treat files as JavaScript.
- **Deterministic Resolution Precedence**:
  - Explicit filename-based resolution hierarchy (`.env.<mode>.local` > `.env.local` > `.env.<mode>` > `.env` > `.env.example`).
- **Security & Privacy First**:
  - Values masked by default (`••••••••`).
  - Optional `envContextualPeek.showValues` setting for developer control.
  - Validated command links to ensure navigation remains strictly within the active workspace.
  - Zero telemetry, zero analytics, zero external network requests, and zero remote storage.
- **Commands**:
  - `.env Contextual Peek: Open Environment File` (`envContextualPeek.openEnvFile`): QuickPick selector to jump to any discovered workspace environment file.
  - `.env Contextual Peek: Refresh Environment Variables` (`envContextualPeek.refresh`): Force reload and re-scan environment files.
- **Automatic Caching & File Watcher**:
  - Incremental cache invalidation on file creation, modification, or deletion.
