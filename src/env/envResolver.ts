import { EnvFile, EnvVariableDefinition, ResolvedEnvVariable } from '../types';

export const MASKED_VALUE = '••••••••';

/**
 * Calculates a deterministic precedence tier for a .env* filename.
 * Lower tier number = higher precedence during resolution.
 *
 * Tier 1: .env.<mode>.local (e.g. .env.development.local)
 * Tier 2: .env.local
 * Tier 3: .env.<mode> (e.g. .env.development, .env.production)
 * Tier 4: .env
 * Tier 5: .env.example / .env.sample / .env.template
 * Tier 6: Other .env* variants
 */
export function getFilePrecedenceTier(fileName: string): number {
  const lower = fileName.toLowerCase();

  if (lower === '.env.example' || lower === '.env.sample' || lower === '.env.template') {
    return 5;
  }
  if (lower.startsWith('.env.') && lower.endsWith('.local') && lower !== '.env.local') {
    return 1;
  }
  if (lower === '.env.local') {
    return 2;
  }
  const parts = lower.split('.');
  if (parts.length === 3 && lower.startsWith('.env.')) {
    return 3;
  }
  if (lower === '.env') {
    return 4;
  }
  return 6;
}

/**
 * Compares two EnvFile objects to sort them by deterministic resolution precedence.
 */
export function compareEnvFiles(a: EnvFile, b: EnvFile): number {
  if (a.tier !== b.tier) {
    return a.tier - b.tier;
  }
  const nameCompare = a.fileName.localeCompare(b.fileName);
  if (nameCompare !== 0) {
    return nameCompare;
  }
  return a.relativePath.localeCompare(b.relativePath);
}

/**
 * Resolves an environment variable across a collection of parsed .env files.
 */
export function resolveEnvVariable(
  key: string,
  envFiles: EnvFile[],
  showValues = false
): ResolvedEnvVariable {
  // Sort files by deterministic precedence
  const sortedFiles = [...envFiles].sort(compareEnvFiles);

  const matchingDefinitions: EnvVariableDefinition[] = [];

  for (const file of sortedFiles) {
    const def = file.variables.get(key);
    if (def) {
      matchingDefinitions.push(def);
    }
  }

  if (matchingDefinitions.length === 0) {
    return {
      key,
      status: 'not_configured',
      otherDefinitions: [],
    };
  }

  const primaryDefinition = matchingDefinitions[0];
  const otherDefinitions = matchingDefinitions.slice(1);

  const displayValue = showValues
    ? primaryDefinition.value || '(empty)'
    : MASKED_VALUE;

  return {
    key,
    status: 'configured',
    primaryDefinition,
    otherDefinitions,
    maskedValue: MASKED_VALUE,
    displayValue,
  };
}
