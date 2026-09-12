import { EnvVariableDefinition } from '../types';

export interface ParseEnvOptions {
  filePath?: string;
  fileName?: string;
  relativePath?: string;
  tier?: number;
}

/**
 * Parses the raw string contents of a .env* file safely without evaluating expressions.
 * Preserves the 0-indexed line number for each variable definition.
 */
export function parseEnvContent(
  content: string,
  options: ParseEnvOptions = {}
): Map<string, EnvVariableDefinition> {
  const result = new Map<string, EnvVariableDefinition>();
  const lines = content.split(/\r?\n/);
  const filePath = options.filePath ?? '';
  const fileName = options.fileName ?? '';
  const relativePath = options.relativePath ?? '';
  const tier = options.tier ?? 99;

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trimStart();

    // Skip empty lines or comment lines
    if (!trimmed || trimmed.startsWith('#')) {
      i++;
      continue;
    }

    // Optional 'export ' prefix (e.g. export KEY=value)
    let lineToParse = trimmed;
    if (lineToParse.startsWith('export ') || lineToParse.startsWith('export\t')) {
      lineToParse = lineToParse.slice(7).trimStart();
    }

    // Find the first '='
    const eqIdx = lineToParse.indexOf('=');
    if (eqIdx === -1) {
      // Malformed line without '=', skip safely
      i++;
      continue;
    }

    const rawKey = lineToParse.slice(0, eqIdx).trim();
    // Validate key identifier: allows standard letters, numbers, underscores (or hyphens)
    if (!isValidKey(rawKey)) {
      i++;
      continue;
    }

    const definitionLine = i;
    let restOfLine = lineToParse.slice(eqIdx + 1).trimStart();
    let value = '';

    if (restOfLine.startsWith('"')) {
      // Double quoted value (may span multiple lines)
      const parsedQuoted = parseQuotedValue(restOfLine, lines, i, '"');
      value = parsedQuoted.value;
      i = parsedQuoted.nextLineIndex;
    } else if (restOfLine.startsWith("'")) {
      // Single quoted value (may span multiple lines)
      const parsedQuoted = parseQuotedValue(restOfLine, lines, i, "'");
      value = parsedQuoted.value;
      i = parsedQuoted.nextLineIndex;
    } else {
      // Unquoted value: ends at inline comment '#' or end of line
      value = parseUnquotedValue(restOfLine);
      i++;
    }

    // Store in result (if variable already exists in same file, earlier or later lines?
    // In dotenv, later definitions in the same file overwrite earlier ones, but we keep definition line accurate)
    result.set(rawKey, {
      key: rawKey,
      value,
      line: definitionLine,
      filePath,
      fileName,
      relativePath,
      tier,
    });
  }

  return result;
}

/**
 * Validates that an environment variable key is a valid identifier.
 */
function isValidKey(key: string): boolean {
  if (!key || key.length === 0) {
    return false;
  }
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key);
}

/**
 * Parses unquoted value, stripping inline comments and trailing whitespace.
 */
function parseUnquotedValue(raw: string): string {
  let commentStart = -1;
  for (let idx = 0; idx < raw.length; idx++) {
    if (raw[idx] === '#') {
      // Inline comments must be preceded by whitespace (or at the very start)
      if (idx === 0 || /\s/.test(raw[idx - 1])) {
        commentStart = idx;
        break;
      }
    }
  }

  const clean = commentStart !== -1 ? raw.slice(0, commentStart) : raw;
  return clean.trimEnd();
}

interface QuotedParseResult {
  value: string;
  nextLineIndex: number;
}

/**
 * Parses a single or double-quoted value, handling multiline and escape sequences.
 */
function parseQuotedValue(
  firstLineRest: string,
  lines: string[],
  currentLineIndex: number,
  quoteChar: '"' | "'"
): QuotedParseResult {
  // firstLineRest starts with quoteChar
  let content = '';
  let lineIdx = currentLineIndex;
  let remainingOnLine = firstLineRest.slice(1);
  let closed = false;

  while (lineIdx < lines.length) {
    let escaped = false;
    let foundClosing = false;
    let charIdx = 0;

    for (; charIdx < remainingOnLine.length; charIdx++) {
      const char = remainingOnLine[charIdx];

      if (escaped) {
        if (quoteChar === '"') {
          switch (char) {
            case 'n':
              content += '\n';
              break;
            case 'r':
              content += '\r';
              break;
            case 't':
              content += '\t';
              break;
            case '\\':
              content += '\\';
              break;
            case '"':
              content += '"';
              break;
            case '$':
              content += '$';
              break;
            default:
              content += '\\' + char;
              break;
          }
        } else {
          // Single quotes: \ escapes ' and \
          if (char === "'" || char === '\\') {
            content += char;
          } else {
            content += '\\' + char;
          }
        }
        escaped = false;
        continue;
      }

      if (char === '\\') {
        escaped = true;
        continue;
      }

      if (char === quoteChar) {
        foundClosing = true;
        break;
      }

      content += char;
    }

    if (foundClosing) {
      closed = true;
      break;
    }

    // Did not find closing quote on this line, prepare for next line
    lineIdx++;
    if (lineIdx < lines.length) {
      content += '\n';
      remainingOnLine = lines[lineIdx];
    }
  }

  return {
    value: content,
    nextLineIndex: lineIdx + 1,
  };
}
