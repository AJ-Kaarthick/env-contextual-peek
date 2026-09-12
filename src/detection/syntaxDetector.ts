import { EnvMatch } from '../types';

/**
 * Matches:
 * - process.env.KEY
 * - process.env["KEY"]
 * - process.env['KEY']
 * - process.env[`KEY`]
 * - import.meta.env.KEY
 * - import.meta.env["KEY"]
 * - import.meta.env['KEY']
 * - import.meta.env[`KEY`]
 */
const ENV_REGEX = /(?:(process\.env)|(import\.meta\.env))(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["'`]?([A-Za-z_][A-Za-z0-9_]*)["'`]?\s*\])/g;

/**
 * Finds all environment variable references on a single line of text.
 */
export function findEnvMatchesOnLine(lineText: string): EnvMatch[] {
  const matches: EnvMatch[] = [];
  const regex = new RegExp(ENV_REGEX.source, 'g');
  let match: RegExpExecArray | null;

  while ((match = regex.exec(lineText)) !== null) {
    const fullExpression = match[0];
    const prefix = match[1] ? 'process.env' : 'import.meta.env';
    const key = match[3] || match[4];

    if (!key) {
      continue;
    }

    matches.push({
      key,
      prefix,
      fullExpression,
      startCharacter: match.index,
      endCharacter: match.index + fullExpression.length,
    });
  }

  return matches;
}

/**
 * Given a line of text and a cursor character position, returns the matching
 * environment variable reference if the cursor is positioned on or within the expression.
 */
export function getEnvMatchAtPosition(lineText: string, character: number): EnvMatch | undefined {
  const matches = findEnvMatchesOnLine(lineText);
  for (const match of matches) {
    if (character >= match.startCharacter && character <= match.endCharacter) {
      return match;
    }
  }
  return undefined;
}
