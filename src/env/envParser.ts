import { EnvVariableDefinition } from '../types';

export interface ParseEnvOptions {
  filePath?: string;
  fileName?: string;
  relativePath?: string;
  tier?: number;
}

export interface DetailedEnvParseResult {
  /** Effective variable map (last definition wins within the same file) */
  variables: Map<string, EnvVariableDefinition>;
  /** Earlier definitions that were overridden by a later definition in the same file */
  duplicates: EnvVariableDefinition[];
  /** All parsed definitions in file order */
  allOccurrences: EnvVariableDefinition[];
}

/**
 * Parses the raw string contents of a .env* file safely without evaluating expressions.
 * Preserves 0-indexed line numbers and records duplicate definitions within the same file.
 */
export function parseEnvContentDetailed(
  content: string,
  options: ParseEnvOptions = {}
): DetailedEnvParseResult {
  const variables = new Map<string, EnvVariableDefinition>();
  const duplicates: EnvVariableDefinition[] = [];
  const allOccurrences: EnvVariableDefinition[] = [];

  const lines = content.split(/\r?\n/);
  const filePath = options.filePath ?? '';
  const fileName = options.fileName ?? '';
  const relativePath = options.relativePath ?? '';
  const tier = options.tier ?? 99;

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trimStart();

    if (!trimmed || trimmed.startsWith('#')) {
      i++;
      continue;
    }

    let lineToParse = trimmed;
    if (lineToParse.startsWith('export ') || lineToParse.startsWith('export\t')) {
      lineToParse = lineToParse.slice(7).trimStart();
    }

    const eqIdx = lineToParse.indexOf('=');
    if (eqIdx === -1) {
      i++;
      continue;
    }

    const rawKey = lineToParse.slice(0, eqIdx).trim();
    if (!isValidKey(rawKey)) {
      i++;
      continue;
    }

    const definitionLine = i;
    const restOfLine = lineToParse.slice(eqIdx + 1).trimStart();
    let value = '';

    if (restOfLine.startsWith('"')) {
      const parsedQuoted = parseQuotedValue(restOfLine, lines, i, '"');
      value = parsedQuoted.value;
      i = parsedQuoted.nextLineIndex;
    } else if (restOfLine.startsWith("'")) {
      const parsedQuoted = parseQuotedValue(restOfLine, lines, i, "'");
      value = parsedQuoted.value;
      i = parsedQuoted.nextLineIndex;
    } else {
      value = parseUnquotedValue(restOfLine);
      i++;
    }

    const definition: EnvVariableDefinition = {
      key: rawKey,
      value,
      line: definitionLine,
      filePath,
      fileName,
      relativePath,
      tier,
      isEmpty: value.length === 0,
    };

    allOccurrences.push(definition);

    const existing = variables.get(rawKey);
    if (existing) {
      duplicates.push(existing);
    }
    variables.set(rawKey, definition);
  }

  return {
    variables,
    duplicates,
    allOccurrences,
  };
}

/**
 * Parses the raw string contents of a .env* file safely without evaluating expressions.
 * Preserves the 0-indexed line number for each variable definition.
 */
export function parseEnvContent(
  content: string,
  options: ParseEnvOptions = {}
): Map<string, EnvVariableDefinition> {
  return parseEnvContentDetailed(content, options).variables;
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
  let content = '';
  let lineIdx = currentLineIndex;
  let remainingOnLine = firstLineRest.slice(1);

  while (lineIdx < lines.length) {
    let escaped = false;
    let foundClosing = false;

    for (let charIdx = 0; charIdx < remainingOnLine.length; charIdx++) {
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
      break;
    }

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
