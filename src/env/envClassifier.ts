import * as path from 'path';

const EXACT_TEMPLATE_NAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
  '.env.dist',
  '.env.schema',
]);

/**
 * Determines whether an environment filename follows a conventional template/contract pattern
 * (e.g. .env.example, .env.sample, .env.template, .env.local.example).
 *
 * Note: This indicates the file's conventional role only. It does NOT unconditionally forbid
 * runtime loading if an explicit loader (such as Node --env-file or dotenv) targets the file.
 */
export function isConventionalTemplateFile(filePathOrName: string): boolean {
  const base = path.basename(filePathOrName).toLowerCase();
  if (EXACT_TEMPLATE_NAMES.has(base)) {
    return true;
  }
  if (!base.startsWith('.env')) {
    return false;
  }
  return (
    base.endsWith('.example') ||
    base.endsWith('.sample') ||
    base.endsWith('.template') ||
    base.endsWith('.dist') ||
    base.endsWith('.schema')
  );
}
