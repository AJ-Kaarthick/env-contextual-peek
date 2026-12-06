import { EnvMatch } from '../types';

type LexerState =
  | { kind: 'code' }
  | { kind: 'line_comment' }
  | { kind: 'block_comment' }
  | { kind: 'string'; quote: '"' | "'" }
  | { kind: 'template'; braceDepth: number }
  | { kind: 'regex'; inCharClass: boolean };

interface LineOffsetIndex {
  starts: number[];
}

function buildLineIndex(text: string): LineOffsetIndex {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') {
      starts.push(i + 1);
    }
  }
  return { starts };
}

function offsetToLineChar(index: LineOffsetIndex, offset: number): { line: number; character: number } {
  const starts = index.starts;
  let low = 0;
  let high = starts.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (starts[mid] <= offset) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  const line = Math.max(0, high);
  return {
    line,
    character: offset - starts[line],
  };
}

function isIdentStart(ch: string): boolean {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_' || ch === '$';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9');
}

function isEnvKeyStart(ch: string): boolean {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_';
}

function isEnvKeyPart(ch: string): boolean {
  return isEnvKeyStart(ch) || (ch >= '0' && ch <= '9');
}

const REGEX_PRECEDING_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'delete',
  'void',
  'typeof',
  'instanceof',
  'in',
  'of',
  'new',
  'await',
  'yield',
  'else',
]);

function canPrecedeRegex(prevToken: string): boolean {
  if (!prevToken) {
    return true;
  }
  if (REGEX_PRECEDING_KEYWORDS.has(prevToken)) {
    return true;
  }
  const lastChar = prevToken[prevToken.length - 1];
  return '=(,[!&|?:;{}~^+-*%<>'.includes(lastChar);
}

/**
 * Strips comments, strings, regexes, and non-interpolated template literal text from JS/TS source,
 * replacing non-code characters with spaces so character/line offsets remain identical to the original source.
 */
function maskNonCodeRegions(source: string): string {
  const out: string[] = new Array(source.length);
  const stack: LexerState[] = [{ kind: 'code' }];
  let prevToken = '';
  let i = 0;

  while (i < source.length) {
    const ch = source[i];
    const next = i + 1 < source.length ? source[i + 1] : '';
    const state = stack[stack.length - 1];

    if (state.kind === 'line_comment') {
      out[i] = ch === '\n' ? '\n' : ' ';
      if (ch === '\n') {
        stack.pop();
      }
      i++;
      continue;
    }

    if (state.kind === 'block_comment') {
      if (ch === '*' && next === '/') {
        out[i] = ' ';
        out[i + 1] = ' ';
        stack.pop();
        i += 2;
      } else {
        out[i] = ch === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    if (state.kind === 'string') {
      if (ch === '\\' && i + 1 < source.length) {
        out[i] = ' ';
        out[i + 1] = next === '\n' ? '\n' : ' ';
        i += 2;
        continue;
      }
      out[i] = ch === '\n' ? '\n' : ' ';
      if (ch === state.quote || ch === '\n') {
        stack.pop();
        prevToken = state.quote;
      }
      i++;
      continue;
    }

    if (state.kind === 'regex') {
      if (ch === '\\' && i + 1 < source.length && next !== '\n') {
        out[i] = ' ';
        out[i + 1] = ' ';
        i += 2;
        continue;
      }
      out[i] = ch === '\n' ? '\n' : ' ';
      if (ch === '[' && !state.inCharClass) {
        state.inCharClass = true;
      } else if (ch === ']' && state.inCharClass) {
        state.inCharClass = false;
      } else if ((ch === '/' && !state.inCharClass) || ch === '\n') {
        stack.pop();
        prevToken = '/';
      }
      i++;
      continue;
    }

    if (state.kind === 'template') {
      if (state.braceDepth === 0) {
        if (ch === '\\' && i + 1 < source.length) {
          out[i] = ' ';
          out[i + 1] = next === '\n' ? '\n' : ' ';
          i += 2;
          continue;
        }
        if (ch === '$' && next === '{') {
          out[i] = ' ';
          out[i + 1] = ' ';
          state.braceDepth = 1;
          prevToken = '{';
          i += 2;
          continue;
        }
        out[i] = ch === '\n' ? '\n' : ' ';
        if (ch === '`') {
          stack.pop();
          prevToken = '`';
        }
        i++;
        continue;
      }
      // Inside ${ ... } expression of a template literal: treat as code with brace tracking
    }

    // Code mode (either top-level code or inside template ${...})
    if (ch === '/' && next === '/') {
      out[i] = ' ';
      out[i + 1] = ' ';
      stack.push({ kind: 'line_comment' });
      i += 2;
      continue;
    }

    if (ch === '/' && next === '*') {
      out[i] = ' ';
      out[i + 1] = ' ';
      stack.push({ kind: 'block_comment' });
      i += 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      out[i] = ch; // Preserve quotes so bracket notation strings inside code remain parseable?
      // Wait: if we mask string contents, bracket notation `process.env["KEY"]` would lose "KEY"!
      // We only want to mask strings that are NOT the bracket argument of process.env / import.meta.env,
      // OR we preserve the original `source` and emit a parallel boolean `isCodeMask`!
      out[i] = ' ';
      stack.push({ kind: 'string', quote: ch });
      i++;
      continue;
    }

    if (ch === '`') {
      out[i] = ' ';
      stack.push({ kind: 'template', braceDepth: 0 });
      i++;
      continue;
    }

    if (ch === '/' && canPrecedeRegex(prevToken)) {
      out[i] = ' ';
      stack.push({ kind: 'regex', inCharClass: false });
      i++;
      continue;
    }

    if (state.kind === 'template' && state.braceDepth > 0) {
      if (ch === '{') {
        state.braceDepth++;
      } else if (ch === '}') {
        state.braceDepth--;
        if (state.braceDepth === 0) {
          out[i] = ' ';
          i++;
          continue;
        }
      }
    }

    out[i] = ch;
    if (!/\s/.test(ch)) {
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < source.length && isIdentPart(source[j])) {
          out[j] = source[j];
          j++;
        }
        prevToken = source.slice(i, j);
        i = j;
        continue;
      }
      prevToken = ch;
    }
    i++;
  }

  return out.join('');
}

function skipCodeWhitespace(masked: string, pos: number): number {
  let i = pos;
  while (i < masked.length && /\s/.test(masked[i])) {
    i++;
  }
  return i;
}

/**
 * Matches a valid env reference starting at `startOffset` in `masked` (for code structure)
 * and `source` (for string literal content inside bracket notation).
 */
function matchEnvReferenceAt(
  source: string,
  masked: string,
  startOffset: number,
  lineIndex: LineOffsetIndex
): { match: EnvMatch; nextOffset: number } | null {
  let prefix: 'process.env' | 'import.meta.env' | null = null;
  let afterPrefixOffset = startOffset;

  if (masked.startsWith('process', startOffset)) {
    const prev = startOffset > 0 ? source[startOffset - 1] : '';
    if (prev && (isIdentPart(prev) || prev === '.')) {
      return null;
    }
    let cur = startOffset + 7;
    if (cur >= masked.length || isIdentPart(masked[cur])) {
      return null;
    }
    cur = skipCodeWhitespace(masked, cur);
    if (masked[cur] !== '.') {
      return null;
    }
    cur = skipCodeWhitespace(masked, cur + 1);
    if (!masked.startsWith('env', cur)) {
      return null;
    }
    cur += 3;
    if (cur < masked.length && isIdentPart(masked[cur])) {
      return null;
    }
    prefix = 'process.env';
    afterPrefixOffset = cur;
  } else if (masked.startsWith('import', startOffset)) {
    const prev = startOffset > 0 ? source[startOffset - 1] : '';
    if (prev && (isIdentPart(prev) || prev === '.')) {
      return null;
    }
    let cur = startOffset + 6;
    if (cur >= masked.length || isIdentPart(masked[cur])) {
      return null;
    }
    cur = skipCodeWhitespace(masked, cur);
    if (masked[cur] !== '.') {
      return null;
    }
    cur = skipCodeWhitespace(masked, cur + 1);
    if (!masked.startsWith('meta', cur)) {
      return null;
    }
    cur += 4;
    if (cur >= masked.length || isIdentPart(masked[cur])) {
      return null;
    }
    cur = skipCodeWhitespace(masked, cur);
    if (masked[cur] !== '.') {
      return null;
    }
    cur = skipCodeWhitespace(masked, cur + 1);
    if (!masked.startsWith('env', cur)) {
      return null;
    }
    cur += 3;
    if (cur < masked.length && isIdentPart(masked[cur])) {
      return null;
    }
    prefix = 'import.meta.env';
    afterPrefixOffset = cur;
  }

  if (!prefix) {
    return null;
  }

  const sepStart = skipCodeWhitespace(masked, afterPrefixOffset);
  if (sepStart >= masked.length) {
    return null;
  }

  // Case 1: Dot notation (process.env.KEY)
  if (masked[sepStart] === '.') {
    const keyStart = skipCodeWhitespace(masked, sepStart + 1);
    if (keyStart >= masked.length || !isEnvKeyStart(masked[keyStart])) {
      return null;
    }
    let keyEnd = keyStart + 1;
    while (keyEnd < masked.length && isEnvKeyPart(masked[keyEnd])) {
      keyEnd++;
    }
    const key = source.slice(keyStart, keyEnd);
    const startPos = offsetToLineChar(lineIndex, startOffset);
    const endPos = offsetToLineChar(lineIndex, keyEnd);
    return {
      match: {
        key,
        prefix,
        accessKind: 'dot',
        fullExpression: source.slice(startOffset, keyEnd),
        startLine: startPos.line,
        startCharacter: startPos.character,
        endLine: endPos.line,
        endCharacter: endPos.character,
      },
      nextOffset: keyEnd,
    };
  }

  // Case 2: Bracket notation with STRICT matching quotes (process.env["KEY"], ['KEY'], [`KEY`])
  if (masked[sepStart] === '[') {
    const quotePos = skipCodeWhitespace(source, sepStart + 1);
    if (quotePos >= source.length) {
      return null;
    }
    const quote = source[quotePos];
    if (quote !== '"' && quote !== "'" && quote !== '`') {
      // Unquoted identifier like process.env[dynamicKey] -> MUST NOT match
      return null;
    }
    const keyStart = quotePos + 1;
    if (keyStart >= source.length || !isEnvKeyStart(source[keyStart])) {
      return null;
    }
    let keyEnd = keyStart + 1;
    while (keyEnd < source.length && isEnvKeyPart(source[keyEnd])) {
      keyEnd++;
    }
    if (keyEnd >= source.length || source[keyEnd] !== quote) {
      // Mismatched quote or interpolation/expression inside quotes -> MUST NOT match
      return null;
    }
    const closeBracketPos = skipCodeWhitespace(source, keyEnd + 1);
    if (closeBracketPos >= source.length || source[closeBracketPos] !== ']') {
      return null;
    }
    const endOffset = closeBracketPos + 1;
    const key = source.slice(keyStart, keyEnd);
    const startPos = offsetToLineChar(lineIndex, startOffset);
    const endPos = offsetToLineChar(lineIndex, endOffset);
    return {
      match: {
        key,
        prefix,
        accessKind: 'bracket',
        fullExpression: source.slice(startOffset, endOffset),
        startLine: startPos.line,
        startCharacter: startPos.character,
        endLine: endPos.line,
        endCharacter: endPos.character,
      },
      nextOffset: endOffset,
    };
  }

  return null;
}

/**
 * Finds all statically recognizable environment variable references across JS/TS source text.
 * Ignores comments, ordinary string literals, regex literals, and non-interpolated template text,
 * as well as unquoted dynamic bracket lookups (e.g. process.env[keyVar]).
 */
export function findEnvMatchesInText(sourceText: string): EnvMatch[] {
  const matches: EnvMatch[] = [];
  const masked = maskNonCodeRegions(sourceText);
  const lineIndex = buildLineIndex(sourceText);

  let i = 0;
  while (i < masked.length) {
    if (masked[i] === 'p' || masked[i] === 'i') {
      const found = matchEnvReferenceAt(sourceText, masked, i, lineIndex);
      if (found) {
        matches.push(found.match);
        i = found.nextOffset;
        continue;
      }
    }
    i++;
  }

  return matches;
}

/**
 * Finds all environment variable references on a single line of text.
 */
export function findEnvMatchesOnLine(lineText: string): EnvMatch[] {
  return findEnvMatchesInText(lineText);
}

/**
 * Given source text and a 0-indexed (line, character) position, returns the matching
 * environment variable reference if the cursor is positioned within it.
 */
export function getEnvMatchAtPositionInText(
  sourceText: string,
  line: number,
  character: number
): EnvMatch | undefined {
  const matches = findEnvMatchesInText(sourceText);
  for (const match of matches) {
    if (line < match.startLine || line > match.endLine) {
      continue;
    }
    if (line === match.startLine && character < match.startCharacter) {
      continue;
    }
    if (line === match.endLine && character > match.endCharacter) {
      continue;
    }
    return match;
  }
  return undefined;
}

/**
 * Given a single line of text and a cursor character position, returns the matching
 * environment variable reference if the cursor is positioned on or within the expression.
 */
export function getEnvMatchAtPosition(lineText: string, character: number): EnvMatch | undefined {
  return getEnvMatchAtPositionInText(lineText, 0, character);
}
