import * as path from 'path';
import {
  DotenvConfigSpec,
  FieldCertainty,
  NextEnvLoaderSpec,
  NodeEnvFileEntry,
  RunProfileCandidate,
} from '../types';

export interface ViteConfigInspection {
  isDynamicWrapper: boolean;
  root: { kind: 'default' | 'literal' | 'dynamic'; value?: string };
  envDir: { kind: 'default' | 'disabled' | 'literal' | 'dynamic'; value?: string };
  envPrefix: {
    kind: 'default' | 'literal' | 'invalid_empty' | 'dynamic';
    prefixes: string[];
  };
}

export interface NextConfigInspection {
  envKeys: string[];
  certainty: FieldCertainty;
}

export interface TestRunnerConfigInspection {
  setsNodeEnvTest: boolean;
  setupFiles: string[];
}

export interface InspectedScriptInfo {
  scriptName: string;
  rawCommand: string;
  entryFile?: string;
  inlineNodeEnv?: string;
  profile?: RunProfileCandidate;
}

/**
 * Strips JS/TS comments (// and /* ... *\/) while preserving string and template literals.
 */
export function stripJsComments(source: string): string {
  const out: string[] = [];
  let i = 0;
  let state: 'code' | 'line_comment' | 'block_comment' | 'single' | 'double' | 'template' = 'code';

  while (i < source.length) {
    const ch = source[i];
    const next = i + 1 < source.length ? source[i + 1] : '';

    if (state === 'line_comment') {
      if (ch === '\n') {
        out.push('\n');
        state = 'code';
      } else {
        out.push(' ');
      }
      i++;
      continue;
    }

    if (state === 'block_comment') {
      if (ch === '*' && next === '/') {
        out.push(' ', ' ');
        state = 'code';
        i += 2;
      } else {
        out.push(ch === '\n' ? '\n' : ' ');
        i++;
      }
      continue;
    }

    if (state === 'single' || state === 'double') {
      out.push(ch);
      if (ch === '\\' && i + 1 < source.length) {
        out.push(next);
        i += 2;
        continue;
      }
      if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"')) {
        state = 'code';
      }
      i++;
      continue;
    }

    if (state === 'template') {
      out.push(ch);
      if (ch === '\\' && i + 1 < source.length) {
        out.push(next);
        i += 2;
        continue;
      }
      if (ch === '`') {
        state = 'code';
      }
      i++;
      continue;
    }

    // code state
    if (ch === '/' && next === '/') {
      out.push(' ', ' ');
      state = 'line_comment';
      i += 2;
      continue;
    }
    if (ch === '/' && next === '*') {
      out.push(' ', ' ');
      state = 'block_comment';
      i += 2;
      continue;
    }
    if (ch === "'") {
      out.push(ch);
      state = 'single';
      i++;
      continue;
    }
    if (ch === '"') {
      out.push(ch);
      state = 'double';
      i++;
      continue;
    }
    if (ch === '`') {
      out.push(ch);
      state = 'template';
      i++;
      continue;
    }
    out.push(ch);
    i++;
  }

  return out.join('');
}

/**
 * Extracts a balanced delimited block starting at `openIndex` (e.g. `{...}`, `(...)`, `[...]`).
 */
function extractBalancedBlock(
  text: string,
  openIndex: number,
  openChar: string,
  closeChar: string
): { content: string; endIndex: number } | null {
  if (text[openIndex] !== openChar) {
    return null;
  }

  let depth = 0;
  let i = openIndex;
  let quote: "'" | '"' | '`' | null = null;

  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      i++;
      continue;
    }

    if (ch === openChar) {
      depth++;
    } else if (ch === closeChar) {
      depth--;
      if (depth === 0) {
        return {
          content: text.slice(openIndex + 1, i),
          endIndex: i,
        };
      }
    }
    i++;
  }

  return null;
}

/**
 * Parses top-level `key: value` pairs of a JS/TS object literal body (without outer `{}`).
 */
function parseTopLevelObjectProperties(
  objectBody: string
): { entries: Map<string, string>; hasSpreadOrDynamicKey: boolean } {
  const entries = new Map<string, string>();
  let hasSpreadOrDynamicKey = false;

  let i = 0;
  const len = objectBody.length;

  const skipWsAndCommas = () => {
    while (i < len && (/\s/.test(objectBody[i]) || objectBody[i] === ',')) {
      i++;
    }
  };

  while (i < len) {
    skipWsAndCommas();
    if (i >= len) {
      break;
    }

    // Spread operator `...obj`
    if (objectBody.startsWith('...', i)) {
      hasSpreadOrDynamicKey = true;
      i = skipExpressionValue(objectBody, i);
      continue;
    }

    // Computed key `[expr]: ...`
    if (objectBody[i] === '[') {
      hasSpreadOrDynamicKey = true;
      i = skipExpressionValue(objectBody, i);
      continue;
    }

    let key: string | null = null;
    if (objectBody[i] === '"' || objectBody[i] === "'") {
      const q = objectBody[i];
      const strRes = readQuotedToken(objectBody, i, q);
      if (!strRes) {
        break;
      }
      key = strRes.value;
      i = strRes.nextIndex;
    } else if (/[A-Za-z_$]/.test(objectBody[i])) {
      const start = i;
      while (i < len && /[A-Za-z0-9_$]/.test(objectBody[i])) {
        i++;
      }
      key = objectBody.slice(start, i);
    } else {
      i++;
      continue;
    }

    while (i < len && /\s/.test(objectBody[i])) {
      i++;
    }

    if (i >= len || objectBody[i] !== ':') {
      // Shorthand property or method (e.g. `env,` or `async headers() {}`)
      if (key) {
        entries.set(key, key);
      }
      i = skipExpressionValue(objectBody, i);
      continue;
    }

    i++; // consume ':'
    while (i < len && /\s/.test(objectBody[i])) {
      i++;
    }
    const valStart = i;
    const valEnd = skipExpressionValue(objectBody, i);
    const valExpr = objectBody.slice(valStart, valEnd).trim();
    if (key) {
      entries.set(key, valExpr);
    }
    i = valEnd;
  }

  return { entries, hasSpreadOrDynamicKey };
}

function readQuotedToken(
  text: string,
  startIdx: number,
  quote: string
): { value: string; nextIndex: number } | null {
  let value = '';
  let i = startIdx + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      value += text[i + 1];
      i += 2;
      continue;
    }
    if (ch === quote) {
      return { value, nextIndex: i + 1 };
    }
    value += ch;
    i++;
  }
  return null;
}

function skipExpressionValue(text: string, startIdx: number): number {
  let i = startIdx;
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote: "'" | '"' | '`' | null = null;

  while (i < text.length) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && i + 1 < text.length) {
        i += 2;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      i++;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      i++;
      continue;
    }

    if (ch === '{') braceDepth++;
    else if (ch === '}') {
      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) break;
      braceDepth--;
    } else if (ch === '(') parenDepth++;
    else if (ch === ')') {
      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) break;
      parenDepth--;
    } else if (ch === '[') bracketDepth++;
    else if (ch === ']') {
      if (braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) break;
      bracketDepth--;
    } else if (ch === ',' && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
      break;
    }

    i++;
  }
  return i;
}

export function parseLiteralString(expr: string): string | null {
  const trimmed = expr.trim();
  if (trimmed.length < 2) {
    return null;
  }
  const q = trimmed[0];
  if ((q === '"' || q === "'" || q === '`') && trimmed[trimmed.length - 1] === q) {
    if (q === '`' && trimmed.includes('${')) {
      return null;
    }
    const inner = trimmed.slice(1, -1);
    // Ensure there isn't an unescaped closing quote inside
    let i = 0;
    while (i < inner.length) {
      if (inner[i] === '\\') {
        i += 2;
        continue;
      }
      if (inner[i] === q) {
        return null;
      }
      i++;
    }
    return inner;
  }
  return null;
}

export function parseLiteralStringArray(expr: string): string[] | null {
  const trimmed = expr.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    return null;
  }
  const inner = trimmed.slice(1, -1).trim();
  if (inner.length === 0) {
    return [];
  }

  const items: string[] = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && (/\s/.test(inner[i]) || inner[i] === ',')) {
      i++;
    }
    if (i >= inner.length) {
      break;
    }
    const start = i;
    const end = skipExpressionValue(inner, i);
    const elem = inner.slice(start, end).trim();
    const lit = parseLiteralString(elem);
    if (lit === null) {
      return null;
    }
    items.push(lit);
    i = end;
  }
  return items;
}

function findConfigExportObject(stripped: string): { kind: 'object'; body: string } | { kind: 'function' } | { kind: 'unknown' } {
  // Check defineConfig(...)
  const defineMatch = /\bdefineConfig\s*\(/.exec(stripped);
  if (defineMatch) {
    const parenIdx = stripped.indexOf('(', defineMatch.index);
    const block = extractBalancedBlock(stripped, parenIdx, '(', ')');
    if (block) {
      const arg = block.content.trim();
      if (arg.startsWith('{')) {
        const obj = extractBalancedBlock(arg, 0, '{', '}');
        if (obj) {
          return { kind: 'object', body: obj.content };
        }
      }
      if (/^(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/.test(arg) || /^function\b/.test(arg)) {
        return { kind: 'function' };
      }
      return { kind: 'unknown' };
    }
  }

  // Check export default ... or module.exports = ...
  const exportMatch = /(?:export\s+default|module\.exports\s*=)\s*/.exec(stripped);
  if (exportMatch) {
    const rest = stripped.slice(exportMatch.index + exportMatch[0].length).trimStart();
    if (rest.startsWith('{')) {
      const obj = extractBalancedBlock(rest, 0, '{', '}');
      if (obj) {
        return { kind: 'object', body: obj.content };
      }
    }
    if (/^(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>/.test(rest) || /^function\b/.test(rest)) {
      return { kind: 'function' };
    }
    // Reference to an identifier `const nextConfig = { ... }; module.exports = nextConfig`
    const identMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)/.exec(rest);
    if (identMatch) {
      const varName = identMatch[1];
      const declRegex = new RegExp(`(?:const|let|var)\\s+${varName}(?:\\s*:[^=]+)?\\s*=\\s*\\{`);
      const declMatch = declRegex.exec(stripped);
      if (declMatch) {
        const braceIdx = stripped.indexOf('{', declMatch.index);
        const obj = extractBalancedBlock(stripped, braceIdx, '{', '}');
        if (obj) {
          return { kind: 'object', body: obj.content };
        }
      }
    }
  }

  return { kind: 'unknown' };
}

/**
 * Conservatively inspects vite.config.* for literal root, envDir, and envPrefix.
 * Never executes project code. Dynamic expressions/callbacks yield 'dynamic'.
 */
export function inspectViteConfigContent(content: string): ViteConfigInspection {
  const stripped = stripJsComments(content);
  const exported = findConfigExportObject(stripped);

  if (exported.kind === 'function') {
    return {
      isDynamicWrapper: true,
      root: { kind: 'dynamic' },
      envDir: { kind: 'dynamic' },
      envPrefix: { kind: 'dynamic', prefixes: [] },
    };
  }

  if (exported.kind !== 'object') {
    return {
      isDynamicWrapper: false,
      root: { kind: 'default' },
      envDir: { kind: 'default' },
      envPrefix: { kind: 'default', prefixes: ['VITE_'] },
    };
  }

  const { entries } = parseTopLevelObjectProperties(exported.body);

  // root
  let root: ViteConfigInspection['root'] = { kind: 'default' };
  const rawRoot = entries.get('root');
  if (rawRoot !== undefined) {
    const lit = parseLiteralString(rawRoot);
    if (lit !== null) {
      root = { kind: 'literal', value: lit };
    } else {
      root = { kind: 'dynamic' };
    }
  }

  // envDir
  let envDir: ViteConfigInspection['envDir'] = { kind: 'default' };
  const rawEnvDir = entries.get('envDir');
  if (rawEnvDir !== undefined) {
    if (rawEnvDir.trim() === 'false') {
      envDir = { kind: 'disabled' };
    } else {
      const lit = parseLiteralString(rawEnvDir);
      if (lit !== null) {
        envDir = { kind: 'literal', value: lit };
      } else {
        envDir = { kind: 'dynamic' };
      }
    }
  }

  // envPrefix
  let envPrefix: ViteConfigInspection['envPrefix'] = { kind: 'default', prefixes: ['VITE_'] };
  const rawEnvPrefix = entries.get('envPrefix');
  if (rawEnvPrefix !== undefined) {
    const litStr = parseLiteralString(rawEnvPrefix);
    if (litStr !== null) {
      if (litStr === '') {
        envPrefix = { kind: 'invalid_empty', prefixes: [] };
      } else {
        envPrefix = { kind: 'literal', prefixes: [litStr] };
      }
    } else {
      const litArr = parseLiteralStringArray(rawEnvPrefix);
      if (litArr !== null) {
        if (litArr.length === 0 || litArr.some((p) => p === '')) {
          envPrefix = { kind: 'invalid_empty', prefixes: [] };
        } else {
          envPrefix = { kind: 'literal', prefixes: litArr };
        }
      } else {
        envPrefix = { kind: 'dynamic', prefixes: [] };
      }
    }
  }

  return {
    isDynamicWrapper: false,
    root,
    envDir,
    envPrefix,
  };
}

/**
 * Conservatively inspects next.config.* for literal `env: { KEY: ... }` keys.
 */
export function inspectNextConfigContent(content: string): NextConfigInspection {
  const stripped = stripJsComments(content);
  const exported = findConfigExportObject(stripped);

  if (exported.kind === 'function') {
    return { envKeys: [], certainty: 'unknown' };
  }

  if (exported.kind !== 'object') {
    // Could be wrapped like `withBundleAnalyzer(nextConfig)` -> uncertain if `env:` exists
    if (/\benv\s*:/.test(stripped)) {
      return { envKeys: [], certainty: 'unknown' };
    }
    return { envKeys: [], certainty: 'confirmed' };
  }

  const { entries, hasSpreadOrDynamicKey } = parseTopLevelObjectProperties(exported.body);
  const rawEnv = entries.get('env');
  if (rawEnv === undefined) {
    return {
      envKeys: [],
      certainty: hasSpreadOrDynamicKey ? 'unknown' : 'confirmed',
    };
  }

  const trimmedEnv = rawEnv.trim();
  if (!trimmedEnv.startsWith('{') || !trimmedEnv.endsWith('}')) {
    return { envKeys: [], certainty: 'unknown' };
  }

  const innerBody = trimmedEnv.slice(1, -1);
  const parsedEnvObj = parseTopLevelObjectProperties(innerBody);
  const envKeys = Array.from(parsedEnvObj.entries.keys());

  return {
    envKeys,
    certainty: parsedEnvObj.hasSpreadOrDynamicKey || hasSpreadOrDynamicKey ? 'unknown' : 'confirmed',
  };
}

/**
 * Conservatively inspects Jest / Vitest configs for explicit NODE_ENV='test' or setupFiles.
 */
export function inspectTestRunnerConfigContent(content: string): TestRunnerConfigInspection {
  const stripped = stripJsComments(content);
  const setsNodeEnvTest =
    /process\.env\.NODE_ENV\s*=\s*['"]test['"]/.test(stripped) ||
    /\bNODE_ENV\s*:\s*['"]test['"]/.test(stripped);

  const setupFiles: string[] = [];
  const setupRegex = /\b(?:setupFiles|setupFilesAfterEnv|globalSetup)\s*:\s*(\[[\s\S]*?\]|['"][^'"]+['"])/g;
  let match: RegExpExecArray | null;
  while ((match = setupRegex.exec(stripped)) !== null) {
    const val = match[1].trim();
    const single = parseLiteralString(val);
    if (single) {
      setupFiles.push(single);
    } else {
      const arr = parseLiteralStringArray(val);
      if (arr) {
        setupFiles.push(...arr);
      }
    }
  }

  return { setsNodeEnvTest, setupFiles };
}

/**
 * Conservatively inspects a file for `@next/env` `loadEnvConfig(projectDir, dev?)` invocations.
 */
export function inspectNextEnvLoaderContent(
  content: string,
  sourceFile: string,
  cwd: string | null,
  reachability: NextEnvLoaderSpec['reachability']
): NextEnvLoaderSpec | null {
  const stripped = stripJsComments(content);
  const importsNextEnv = /['"]@next\/env['"]/.test(stripped);
  if (!importsNextEnv) {
    return null;
  }

  const callMatch = /\bloadEnvConfig\s*\(/.exec(stripped);
  if (!callMatch) {
    return null;
  }

  const openParenIdx = stripped.indexOf('(', callMatch.index);
  const block = extractBalancedBlock(stripped, openParenIdx, '(', ')');
  if (!block) {
    return {
      sourceFile,
      projectDir: null,
      devArgument: 'omitted',
      certainty: 'unknown',
      reachability,
    };
  }

  // First argument before top-level comma
  const arg0End = skipExpressionValue(block.content, 0);
  const arg0 = block.content.slice(0, arg0End).trim();

  // Optional second argument (dev?: boolean)
  let devArgument: NextEnvLoaderSpec['devArgument'] = 'omitted';
  let scanIdx = arg0End;
  while (scanIdx < block.content.length && /\s/.test(block.content[scanIdx])) {
    scanIdx++;
  }
  if (scanIdx < block.content.length && block.content[scanIdx] === ',') {
    scanIdx++;
    while (scanIdx < block.content.length && /\s/.test(block.content[scanIdx])) {
      scanIdx++;
    }
    if (scanIdx < block.content.length) {
      const arg1End = skipExpressionValue(block.content, scanIdx);
      const arg1 = block.content.slice(scanIdx, arg1End).trim();
      if (arg1 === 'true') {
        devArgument = true;
      } else if (arg1 === 'false') {
        devArgument = false;
      } else if (arg1 === 'undefined') {
        devArgument = 'omitted';
      } else if (arg1.length > 0) {
        devArgument = 'dynamic';
      }
    }
  }

  if (!arg0) {
    return {
      sourceFile,
      projectDir: null,
      devArgument,
      certainty: 'unknown',
      reachability,
    };
  }

  if (arg0 === 'process.cwd()') {
    return {
      sourceFile,
      projectDir: cwd,
      devArgument,
      certainty: cwd ? 'inferred' : 'unknown',
      reachability,
    };
  }

  if (arg0 === '__dirname' || arg0 === 'import.meta.dirname') {
    return {
      sourceFile,
      projectDir: path.dirname(sourceFile),
      devArgument,
      certainty: 'inferred',
      reachability,
    };
  }

  const lit = parseLiteralString(arg0);
  if (lit !== null) {
    if (path.isAbsolute(lit)) {
      return {
        sourceFile,
        projectDir: path.normalize(lit),
        devArgument,
        certainty: 'inferred',
        reachability,
      };
    }
    if (cwd) {
      return {
        sourceFile,
        projectDir: path.resolve(cwd, lit),
        devArgument,
        certainty: 'inferred',
        reachability,
      };
    }
  }

  return {
    sourceFile,
    projectDir: null,
    devArgument,
    certainty: 'unknown',
    reachability,
  };
}

function resolveStaticPathExpr(expr: string, sourceFile: string, cwd: string | null): string | null {
  const lit = parseLiteralString(expr);
  if (lit !== null) {
    if (path.isAbsolute(lit)) {
      return path.normalize(lit);
    }
    return cwd ? path.resolve(cwd, lit) : null;
  }

  // Support simple path.resolve / path.join with __dirname or process.cwd() and literal segments
  const callMatch = /^path\.(resolve|join)\s*\(([\s\S]*)\)$/.exec(expr.trim());
  if (callMatch) {
    const inner = callMatch[2].trim();
    const parts: string[] = [];
    let i = 0;
    while (i < inner.length) {
      while (i < inner.length && (/\s/.test(inner[i]) || inner[i] === ',')) {
        i++;
      }
      if (i >= inner.length) break;
      const start = i;
      const end = skipExpressionValue(inner, i);
      const token = inner.slice(start, end).trim();
      if (token === '__dirname' || token === 'import.meta.dirname') {
        parts.push(path.dirname(sourceFile));
      } else if (token === 'process.cwd()') {
        if (!cwd) return null;
        parts.push(cwd);
      } else {
        const segLit = parseLiteralString(token);
        if (segLit === null) return null;
        parts.push(segLit);
      }
      i = end;
    }
    if (parts.length > 0) {
      return path.resolve(...parts);
    }
  }

  return null;
}

/**
 * Conservatively inspects a JS/TS file for `dotenv/config` or `dotenv.config(...)`.
 * Distinguishes custom `processEnv` objects and never interprets CLI env vars (`DOTENV_PATH`).
 */
export function inspectDotenvSourceContent(
  content: string,
  sourceFile: string,
  cwd: string | null,
  reachability: DotenvConfigSpec['reachability'],
  preloadEnv?: { path?: string; override?: string }
): DotenvConfigSpec | null {
  const stripped = stripJsComments(content);

  // 1. Check `import 'dotenv/config'` or `require('dotenv/config')`
  if (/(?:import\s+['"]dotenv\/config['"]|require\s*\(\s*['"]dotenv\/config['"]\s*\))/.test(stripped)) {
    const rawPath = preloadEnv?.path;
    let paths: string[] = [];
    let certainty: FieldCertainty = 'inferred';

    if (rawPath !== undefined) {
      if (rawPath.includes('$')) {
        certainty = 'unknown';
      } else if (path.isAbsolute(rawPath)) {
        paths = [path.normalize(rawPath)];
      } else if (cwd) {
        paths = [path.resolve(cwd, rawPath)];
      } else {
        certainty = 'unknown';
      }
    } else if (cwd) {
      paths = [path.resolve(cwd, '.env')];
    } else {
      certainty = 'unknown';
    }

    const override = preloadEnv?.override === 'true';
    if (preloadEnv?.override !== undefined && preloadEnv.override !== 'true' && preloadEnv.override !== 'false') {
      certainty = 'unknown';
    }

    return {
      invocationKind: 'preload',
      paths,
      override,
      customProcessEnv: false,
      certainty,
      reachability,
      sourceFile,
      envOverridesApplied: {
        hasDotenvConfigPath: preloadEnv?.path !== undefined,
        hasDotenvConfigOverride: preloadEnv?.override !== undefined,
        hasDotenvCliPath: false,
        hasDotenvCliOverride: false,
      },
    };
  }

  // 2. Check `dotenv.config(...)` or destructured `{ config } = require('dotenv')` / `import { config } from 'dotenv'`
  const importsDotenv = /['"]dotenv['"]/.test(stripped);
  if (!importsDotenv) {
    return null;
  }

  let callMatch = /\bdotenv\.config\s*\(/.exec(stripped);
  if (!callMatch) {
    const hasDestructuredConfig =
      /(?:import\s*\{[^}]*\bconfig\b[^}]*\}\s*from\s*['"]dotenv['"]|\{[^}]*\bconfig\b[^}]*\}\s*=\s*require\s*\(\s*['"]dotenv['"]\s*\))/.test(
        stripped
      );
    if (hasDestructuredConfig) {
      callMatch = /\bconfig\s*\(/.exec(stripped);
    }
  }

  if (!callMatch) {
    return null;
  }

  const parenIdx = stripped.indexOf('(', callMatch.index);
  const block = extractBalancedBlock(stripped, parenIdx, '(', ')');
  if (!block) {
    return {
      invocationKind: 'api_config',
      paths: [],
      override: false,
      customProcessEnv: false,
      certainty: 'unknown',
      reachability,
      sourceFile,
    };
  }

  const arg = block.content.trim();
  if (!arg) {
    return {
      invocationKind: 'api_config',
      paths: cwd ? [path.resolve(cwd, '.env')] : [],
      override: false,
      customProcessEnv: false,
      certainty: cwd ? 'inferred' : 'unknown',
      reachability,
      sourceFile,
    };
  }

  if (!arg.startsWith('{') || !arg.endsWith('}')) {
    return {
      invocationKind: 'api_config',
      paths: [],
      override: false,
      customProcessEnv: false,
      certainty: 'unknown',
      reachability,
      sourceFile,
    };
  }

  const { entries, hasSpreadOrDynamicKey } = parseTopLevelObjectProperties(arg.slice(1, -1));
  let certainty: FieldCertainty = hasSpreadOrDynamicKey ? 'unknown' : 'inferred';
  let customProcessEnv = false;

  const rawProcessEnv = entries.get('processEnv');
  if (rawProcessEnv !== undefined && rawProcessEnv.trim() !== 'process.env') {
    customProcessEnv = true;
    certainty = 'unknown';
  }

  let override = false;
  const rawOverride = entries.get('override');
  if (rawOverride !== undefined) {
    const ov = rawOverride.trim();
    if (ov === 'true') {
      override = true;
    } else if (ov === 'false') {
      override = false;
    } else {
      certainty = 'unknown';
    }
  }

  let paths: string[] = [];
  const rawPath = entries.get('path');
  if (rawPath === undefined) {
    if (cwd) {
      paths = [path.resolve(cwd, '.env')];
    } else {
      certainty = 'unknown';
    }
  } else {
    const trimmedPath = rawPath.trim();
    if (trimmedPath.startsWith('[') && trimmedPath.endsWith(']')) {
      const inner = trimmedPath.slice(1, -1);
      let i = 0;
      while (i < inner.length) {
        while (i < inner.length && (/\s/.test(inner[i]) || inner[i] === ',')) i++;
        if (i >= inner.length) break;
        const start = i;
        const end = skipExpressionValue(inner, i);
        const elem = inner.slice(start, end).trim();
        const resolved = resolveStaticPathExpr(elem, sourceFile, cwd);
        if (!resolved) {
          certainty = 'unknown';
          paths = [];
          break;
        }
        paths.push(resolved);
        i = end;
      }
    } else {
      const resolved = resolveStaticPathExpr(trimmedPath, sourceFile, cwd);
      if (resolved) {
        paths = [resolved];
      } else {
        certainty = 'unknown';
      }
    }
  }

  return {
    invocationKind: 'api_config',
    paths,
    override,
    customProcessEnv,
    certainty,
    reachability,
    sourceFile,
  };
}

/**
 * Tokenizes a shell command string conservatively (handling single/double quotes).
 */
function tokenizeCommand(cmd: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < cmd.length) {
        current += cmd[i + 1];
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }

    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }

  return tokens;
}

function hasUnsafeShellOrWorkspaceCwd(rawCommand: string): string | null {
  if (/(?:^|[;&|]\s*)(?:cd|pushd|popd)\b/.test(rawCommand)) {
    return 'Script changes working directory (cd/pushd/popd).';
  }
  if (/\$[A-Za-z_{]|\$\(|`/.test(rawCommand)) {
    return 'Script contains shell variable expansion or command substitution.';
  }
  if (/\b(?:turbo|nx|lerna|concurrently|npm-run-all|run-p|run-s)\b/.test(rawCommand)) {
    return 'Script uses a workspace orchestrator whose per-command cwd cannot be verified statically.';
  }
  if (/\b(?:pnpm\s+(?:--filter|-F)|npm\s+(?:--workspace|-w)|yarn\s+workspace)\b/.test(rawCommand)) {
    return 'Script delegates across workspace filters.';
  }
  return null;
}

/**
 * Splits a shell command string into sub-commands separated by &&, ||, or ; outside quotes.
 */
function splitShellSubcommands(rawCommand: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < rawCommand.length; i++) {
    const ch = rawCommand[i];
    const next = i + 1 < rawCommand.length ? rawCommand[i + 1] : '';

    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < rawCommand.length) {
        current += ch + next;
        i++;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      current += ch;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }

    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      i++;
      continue;
    }

    if (ch === ';') {
      if (current.trim()) parts.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim()) {
    parts.push(current.trim());
  }

  return parts;
}

/**
 * Inspects package.json `scripts` to extract framework modes, Node --env-file flags,
 * dotenv preload vs CLI invocations, and entry files.
 */
export function inspectPackageScripts(
  scripts: Record<string, string> | undefined,
  packageRoot: string,
  hasNextDependency: boolean,
  hasViteDependency: boolean
): InspectedScriptInfo[] {
  if (!scripts) {
    return [];
  }

  const results: InspectedScriptInfo[] = [];

  for (const [scriptName, rawCommand] of Object.entries(scripts)) {
    if (typeof rawCommand !== 'string' || rawCommand.trim().length === 0) {
      continue;
    }

    const shellUncertainty = hasUnsafeShellOrWorkspaceCwd(rawCommand);
    const cwd: string | null = shellUncertainty ? null : packageRoot;
    const cwdCertainty: FieldCertainty = shellUncertainty ? 'unknown' : 'confirmed';
    const uncertaintyReasons: string[] = shellUncertainty ? [shellUncertainty] : [];

    const subcommands = splitShellSubcommands(rawCommand);

    for (const subCmdRaw of subcommands) {
      const tokens = tokenizeCommand(subCmdRaw);
      const inlineEnv = new Map<string, string>();

      let idx = 0;
      // Consume leading `cross-env` or `KEY=VALUE` assignments
      while (idx < tokens.length) {
        const tok = tokens[idx];
        if (tok === 'cross-env') {
          idx++;
          continue;
        }
        const eq = tok.indexOf('=');
        if (eq > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(tok.slice(0, eq))) {
          inlineEnv.set(tok.slice(0, eq), tok.slice(eq + 1));
          idx++;
          continue;
        }
        break;
      }

      const cmdTokens = tokens.slice(idx);
      if (cmdTokens.length === 0) {
        continue;
      }

      // Strip runner prefixes like `npx`, `pnpm`, `yarn`, `bunx`
      let binIdx = 0;
      if (['npx', 'pnpm', 'yarn', 'bunx'].includes(cmdTokens[0])) {
        binIdx = 1;
        if (cmdTokens[0] === 'pnpm' && cmdTokens[1] === 'exec') {
          binIdx = 2;
        }
      }

      const rawBin = cmdTokens[binIdx] ?? '';
      const bin = path.basename(rawBin);
      const args = cmdTokens.slice(binIdx + 1);

      // 1. Vite script
      if (bin === 'vite' || (hasViteDependency && rawBin === 'vite')) {
        let mode = 'development';
        let posIdx = 0;
        const subCmd = args[0];
        if (subCmd === 'build' || subCmd === 'preview') {
          mode = 'production';
          posIdx = 1;
        } else if (subCmd === 'dev' || subCmd === 'serve') {
          mode = 'development';
          posIdx = 1;
        }

        let viteCliRoot: string | null | undefined;
        let viteCliRootCertainty: FieldCertainty | undefined;

        for (let i = posIdx; i < args.length; i++) {
          const arg = args[i];
          if (arg === '--mode' && i + 1 < args.length) {
            mode = args[++i];
          } else if (arg.startsWith('--mode=')) {
            mode = arg.slice('--mode='.length);
          } else if (arg.startsWith('-')) {
            if (['--port', '-p', '--host', '--config', '-c', '--base'].includes(arg) && i + 1 < args.length) {
              i++;
            }
          } else {
            if (cwd) {
              viteCliRoot = path.isAbsolute(arg) ? path.normalize(arg) : path.resolve(cwd, arg);
              viteCliRootCertainty = 'inferred';
            } else {
              viteCliRoot = null;
              viteCliRootCertainty = 'unknown';
            }
            break;
          }
        }

        results.push({
          scriptName,
          rawCommand,
          profile: {
            id: `script:${scriptName}`,
            label: `npm script "${scriptName}" (Vite · mode: ${mode})`,
            framework: 'vite',
            mode,
            cwd,
            cwdCertainty,
            viteCliRoot,
            viteCliRootCertainty,
            uncertaintyReasons,
          },
        });
        break;
      }

      // 2. Next.js CLI script (ONLY dev, build, start — NEVER `next test`!)
      if (bin === 'next') {
        const subCmd = args[0];
        if (subCmd === 'dev') {
          results.push({
            scriptName,
            rawCommand,
            profile: {
              id: `script:${scriptName}`,
              label: `npm script "${scriptName}" (Next.js · development)`,
              framework: 'nextjs',
              mode: 'development',
              cwd,
              cwdCertainty,
              uncertaintyReasons,
            },
          });
          break;
        } else if (subCmd === 'build' || subCmd === 'start') {
          results.push({
            scriptName,
            rawCommand,
            profile: {
              id: `script:${scriptName}`,
              label: `npm script "${scriptName}" (Next.js · production)`,
              framework: 'nextjs',
              mode: 'production',
              cwd,
              cwdCertainty,
              uncertaintyReasons,
            },
          });
          break;
        }
        continue;
      }

      const inlineNodeEnv = inlineEnv.get('NODE_ENV');

      // 3. Explicit NODE_ENV=test in Next.js projects when NOT invoking node/tsx/ts-node with an entry file
      if (
        hasNextDependency &&
        inlineNodeEnv === 'test' &&
        !['node', 'tsx', 'ts-node'].includes(bin)
      ) {
        results.push({
          scriptName,
          rawCommand,
          inlineNodeEnv,
          profile: {
            id: `script:${scriptName}`,
            label: `npm script "${scriptName}" (Next.js · test via NODE_ENV=test)`,
            framework: 'nextjs',
            mode: 'test',
            cwd,
            cwdCertainty,
            uncertaintyReasons,
          },
        });
        break;
      }

      // 4. dotenv CLI (`dotenv` / `dotenv-cli`) — ONLY honors DOTENV_PATH / DOTENV_OVERRIDE and -e/-o flags
      if (bin === 'dotenv' || bin === 'dotenv-cli') {
        const cliPaths: string[] = [];
        let cliOverride = inlineEnv.get('DOTENV_OVERRIDE') === 'true';
        let cliCertainty: FieldCertainty = cwd ? 'inferred' : 'unknown';

        const envPathVar = inlineEnv.get('DOTENV_PATH');
        if (envPathVar !== undefined) {
          if (envPathVar.includes('$') || !cwd) {
            cliCertainty = 'unknown';
          } else {
            cliPaths.push(path.isAbsolute(envPathVar) ? path.normalize(envPathVar) : path.resolve(cwd, envPathVar));
          }
        }

        if (inlineEnv.has('DOTENV_OVERRIDE') && inlineEnv.get('DOTENV_OVERRIDE') !== 'true' && inlineEnv.get('DOTENV_OVERRIDE') !== 'false') {
          cliCertainty = 'unknown';
        }

        for (let i = 0; i < args.length; i++) {
          const arg = args[i];
          if (arg === '--') break;
          if ((arg === '-e' || arg === '--env') && i + 1 < args.length) {
            const p = args[++i];
            if (cwd && !p.includes('$')) {
              cliPaths.push(path.isAbsolute(p) ? path.normalize(p) : path.resolve(cwd, p));
            } else {
              cliCertainty = 'unknown';
            }
          } else if (arg === '-o' || arg === '--override') {
            cliOverride = true;
          }
        }

        if (cliPaths.length === 0 && cliCertainty !== 'unknown') {
          if (cwd) {
            cliPaths.push(path.resolve(cwd, '.env'));
          } else {
            cliCertainty = 'unknown';
          }
        }

        results.push({
          scriptName,
          rawCommand,
          profile: {
            id: `script:${scriptName}`,
            label: `npm script "${scriptName}" (dotenv CLI)`,
            framework: 'dotenv',
            mode: null,
            cwd,
            cwdCertainty,
            dotenvConfig: {
              invocationKind: 'cli',
              paths: cliPaths,
              override: cliOverride,
              customProcessEnv: false,
              certainty: cliCertainty,
              reachability: 'entry_script',
              sourceFile: 'package.json',
              envOverridesApplied: {
                hasDotenvConfigPath: false,
                hasDotenvConfigOverride: false,
                hasDotenvCliPath: envPathVar !== undefined,
                hasDotenvCliOverride: inlineEnv.has('DOTENV_OVERRIDE'),
              },
            },
            uncertaintyReasons,
          },
        });
        break;
      }

      // 5. Node / tsx / ts-node script (inspect --env-file*, -r dotenv/config, and entry file)
      if (['node', 'tsx', 'ts-node'].includes(bin)) {
        const nodeEnvFiles: NodeEnvFileEntry[] = [];
        let usesDotenvPreload = false;
        let entryFile: string | undefined;

        for (let i = 0; i < args.length; i++) {
          const arg = args[i];
          if (arg.startsWith('--env-file=')) {
            const rawArg = arg.slice('--env-file='.length);
            const resolvedPath = cwd && !rawArg.includes('$')
              ? (path.isAbsolute(rawArg) ? path.normalize(rawArg) : path.resolve(cwd, rawArg))
              : null;
            nodeEnvFiles.push({
              rawArg,
              resolvedPath,
              optional: false,
              certainty: resolvedPath ? 'inferred' : 'unknown',
            });
          } else if (arg === '--env-file' && i + 1 < args.length) {
            const rawArg = args[++i];
            const resolvedPath = cwd && !rawArg.includes('$')
              ? (path.isAbsolute(rawArg) ? path.normalize(rawArg) : path.resolve(cwd, rawArg))
              : null;
            nodeEnvFiles.push({
              rawArg,
              resolvedPath,
              optional: false,
              certainty: resolvedPath ? 'inferred' : 'unknown',
            });
          } else if (arg.startsWith('--env-file-if-exists=')) {
            const rawArg = arg.slice('--env-file-if-exists='.length);
            const resolvedPath = cwd && !rawArg.includes('$')
              ? (path.isAbsolute(rawArg) ? path.normalize(rawArg) : path.resolve(cwd, rawArg))
              : null;
            nodeEnvFiles.push({
              rawArg,
              resolvedPath,
              optional: true,
              certainty: resolvedPath ? 'inferred' : 'unknown',
            });
          } else if (arg === '--env-file-if-exists' && i + 1 < args.length) {
            const rawArg = args[++i];
            const resolvedPath = cwd && !rawArg.includes('$')
              ? (path.isAbsolute(rawArg) ? path.normalize(rawArg) : path.resolve(cwd, rawArg))
              : null;
            nodeEnvFiles.push({
              rawArg,
              resolvedPath,
              optional: true,
              certainty: resolvedPath ? 'inferred' : 'unknown',
            });
          } else if ((arg === '-r' || arg === '--require' || arg === '--import') && i + 1 < args.length) {
            const mod = args[++i];
            if (mod === 'dotenv/config') {
              usesDotenvPreload = true;
            }
          } else if (!arg.startsWith('-')) {
            if (!entryFile && cwd && !arg.includes('$')) {
              entryFile = path.isAbsolute(arg) ? path.normalize(arg) : path.resolve(cwd, arg);
            }
          }
        }

        if (nodeEnvFiles.length > 0) {
          results.push({
            scriptName,
            rawCommand,
            entryFile,
            inlineNodeEnv,
            profile: {
              id: `script:${scriptName}`,
              label: `npm script "${scriptName}" (Node --env-file)`,
              framework: 'node',
              mode: null,
              cwd,
              cwdCertainty,
              nodeEnvFiles,
              uncertaintyReasons,
            },
          });
          break;
        }

        if (usesDotenvPreload) {
          const cfgPath = inlineEnv.get('DOTENV_CONFIG_PATH');
          const cfgOverride = inlineEnv.get('DOTENV_CONFIG_OVERRIDE');
          let certainty: FieldCertainty = cwd ? 'inferred' : 'unknown';
          let paths: string[] = [];

          if (cfgPath !== undefined) {
            if (cfgPath.includes('$') || !cwd) {
              certainty = 'unknown';
            } else {
              paths = [path.isAbsolute(cfgPath) ? path.normalize(cfgPath) : path.resolve(cwd, cfgPath)];
            }
          } else if (cwd) {
            paths = [path.resolve(cwd, '.env')];
          }

          const override = cfgOverride === 'true';
          if (cfgOverride !== undefined && cfgOverride !== 'true' && cfgOverride !== 'false') {
            certainty = 'unknown';
          }

          results.push({
            scriptName,
            rawCommand,
            entryFile,
            inlineNodeEnv,
            profile: {
              id: `script:${scriptName}`,
              label: `npm script "${scriptName}" (dotenv/config preload)`,
              framework: 'dotenv',
              mode: null,
              cwd,
              cwdCertainty,
              dotenvConfig: {
                invocationKind: 'preload',
                paths,
                override,
                customProcessEnv: false,
                certainty,
                reachability: 'entry_script',
                sourceFile: 'package.json',
                envOverridesApplied: {
                  hasDotenvConfigPath: cfgPath !== undefined,
                  hasDotenvConfigOverride: cfgOverride !== undefined,
                  hasDotenvCliPath: false,
                  hasDotenvCliOverride: false,
                },
              },
              uncertaintyReasons,
            },
          });
          break;
        }

        if (hasNextDependency && inlineNodeEnv === 'test') {
          results.push({
            scriptName,
            rawCommand,
            entryFile,
            inlineNodeEnv,
            profile: {
              id: `script:${scriptName}`,
              label: `npm script "${scriptName}" (Next.js · test via NODE_ENV=test)`,
              framework: 'nextjs',
              mode: 'test',
              cwd,
              cwdCertainty,
              uncertaintyReasons,
            },
          });
          break;
        }

        if (entryFile) {
          results.push({
            scriptName,
            rawCommand,
            entryFile,
            inlineNodeEnv,
          });
        }
      }
    }
  }

  return results;
}
