import * as path from 'path';
import {
  EnvironmentContext,
  EnvFile,
  EnvVariableDefinition,
  ParticipatingEnvFile,
  ResolvedEnvVariable,
} from '../types';

export const MASKED_VALUE = '••••••••';

/**
 * Legacy filename-based precedence tier kept for backward-compatible unit tests and fallback ranking.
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
 * Compares two EnvFile objects by legacy deterministic tier.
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
 * Legacy resolution across raw EnvFile list.
 */
export function resolveEnvVariable(
  key: string,
  envFiles: EnvFile[],
  showValues = false
): ResolvedEnvVariable {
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
  const displayValue = showValues ? primaryDefinition.value || '(empty)' : MASKED_VALUE;

  return {
    key,
    status: 'configured',
    primaryDefinition,
    otherDefinitions,
    maskedValue: MASKED_VALUE,
    displayValue,
  };
}

/**
 * Returns participating runtime EnvFiles in exact precedence order (index 0 = highest file priority)
 * for a given EnvironmentContext.
 *
 * Returns empty when context.resolutionReadiness !== 'ready'.
 */
export function getParticipatingEnvFilesForContext(
  context: EnvironmentContext,
  envFiles: EnvFile[]
): ParticipatingEnvFile[] {
  if (context.resolutionReadiness !== 'ready') {
    return [];
  }

  const byPath = new Map<string, EnvFile>();
  for (const file of envFiles) {
    byPath.set(path.normalize(file.filePath), file);
  }

  // 1. Vite (https://vite.dev/guide/env-and-mode)
  if (context.framework === 'vite') {
    if (!context.envDir || !context.mode) {
      return [];
    }
    const dir = path.normalize(context.envDir);
    const mode = context.mode;
    const orderedNames = [
      { name: `.env.${mode}.local`, reason: `Vite mode "${mode}" local override` },
      { name: `.env.${mode}`, reason: `Vite mode "${mode}" file` },
      { name: '.env.local', reason: 'Vite generic local override' },
      { name: '.env', reason: 'Vite base .env file' },
    ];

    const participating: ParticipatingEnvFile[] = [];
    orderedNames.forEach((entry, rank) => {
      const candidate = byPath.get(path.join(dir, entry.name));
      if (candidate && !candidate.isConventionalTemplate) {
        participating.push({
          file: candidate,
          precedenceRank: rank,
          inclusionReason: entry.reason,
        });
      }
    });
    return participating;
  }

  // 2. Next.js (https://nextjs.org/docs/app/guides/environment-variables)
  if (context.framework === 'nextjs') {
    const mode = context.mode;
    if (!mode || !['development', 'production', 'test'].includes(mode)) {
      return [];
    }
    const dir = path.normalize(context.nextEnvLoader?.projectDir ?? context.envDir ?? context.packageRoot);
    const orderedNames: Array<{ name: string; reason: string }> = [
      { name: `.env.${mode}.local`, reason: `Next.js NODE_ENV=${mode} local override` },
    ];
    // Per Next.js spec: .env.local is NOT loaded when NODE_ENV === 'test'
    if (mode !== 'test') {
      orderedNames.push({ name: '.env.local', reason: 'Next.js local override (excluded in test mode)' });
    }
    orderedNames.push(
      { name: `.env.${mode}`, reason: `Next.js NODE_ENV=${mode} file` },
      { name: '.env', reason: 'Next.js base .env file' }
    );

    const participating: ParticipatingEnvFile[] = [];
    orderedNames.forEach((entry, rank) => {
      const candidate = byPath.get(path.join(dir, entry.name));
      if (candidate && !candidate.isConventionalTemplate) {
        participating.push({
          file: candidate,
          precedenceRank: rank,
          inclusionReason: entry.reason,
        });
      }
    });
    return participating;
  }

  // 3. Node.js native --env-file / --env-file-if-exists (https://nodejs.org/api/cli.html)
  // Subsequent --env-file arguments override preceding ones; explicit loader may load conventional templates!
  if (context.framework === 'node') {
    const entries = context.nodeEnvFiles ?? [];
    if (entries.length === 0) {
      return [];
    }
    const participating: ParticipatingEnvFile[] = [];
    const seen = new Set<string>();
    let rank = 0;

    // Reverse order: last CLI flag wins
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i];
      if (!entry.resolvedPath) {
        continue;
      }
      const norm = path.normalize(entry.resolvedPath);
      if (seen.has(norm)) {
        continue;
      }
      seen.add(norm);
      const file = byPath.get(norm);
      if (file) {
        participating.push({
          file,
          precedenceRank: rank++,
          inclusionReason: `Explicit Node ${entry.optional ? '--env-file-if-exists' : '--env-file'}=${entry.rawArg}`,
        });
      }
    }
    return participating;
  }

  // 4. dotenv (https://github.com/motdotla/dotenv)
  // override: false -> first path wins; override: true -> later path overrides earlier path.
  // Explicit dotenv path may load conventional templates!
  if (context.framework === 'dotenv') {
    const spec = context.dotenvConfig;
    if (!spec || spec.customProcessEnv) {
      return [];
    }
    const paths = spec.override ? [...spec.paths].reverse() : spec.paths;
    const participating: ParticipatingEnvFile[] = [];
    const seen = new Set<string>();
    let rank = 0;

    for (const p of paths) {
      const norm = path.normalize(p);
      if (seen.has(norm)) {
        continue;
      }
      seen.add(norm);
      const file = byPath.get(norm);
      if (file) {
        participating.push({
          file,
          precedenceRank: rank++,
          inclusionReason: `Explicit dotenv ${spec.invocationKind} (${spec.override ? 'override: true' : 'first-wins'})`,
        });
      }
    }
    return participating;
  }

  // 5. Generic — ONLY when user explicitly opted into assumed convention
  if (context.framework === 'generic' && context.contextSource === 'manual_assumed_convention') {
    const dir = path.normalize(context.packageRoot);
    const orderedNames = [
      { name: '.env.local', reason: 'Assumed convention local override' },
      { name: '.env', reason: 'Assumed convention base .env' },
    ];
    const participating: ParticipatingEnvFile[] = [];
    orderedNames.forEach((entry, rank) => {
      const candidate = byPath.get(path.join(dir, entry.name));
      if (candidate && !candidate.isConventionalTemplate) {
        participating.push({
          file: candidate,
          precedenceRank: rank,
          inclusionReason: entry.reason,
        });
      }
    });
    return participating;
  }

  return [];
}

function formatPrecedenceSummary(context: EnvironmentContext): string {
  switch (context.framework) {
    case 'vite':
      return `Vite (${context.mode}): OS env > .env.${context.mode}.local > .env.${context.mode} > .env.local > .env`;
    case 'nextjs':
      return context.mode === 'test'
        ? 'Next.js (test): process.env > .env.test.local > .env.test > .env (.env.local excluded)'
        : `Next.js (${context.mode}): process.env > .env.${context.mode}.local > .env.local > .env.${context.mode} > .env`;
    case 'node':
      return 'Node.js --env-file: process.env > later --env-file > earlier --env-file';
    case 'dotenv':
      return context.dotenvConfig?.override
        ? 'dotenv (override: true): later path > earlier path > process.env'
        : 'dotenv (default): process.env > first path > subsequent paths';
    case 'generic':
      return 'Assumed convention: .env.local > .env (not confirmed runtime behaviour)';
  }
}

/**
 * Resolves a variable strictly within the given project EnvironmentContext.
 * Never asserts a runtime winner when context.resolutionReadiness !== 'ready'.
 */
export function resolveEnvVariableForContext(
  key: string,
  context: EnvironmentContext,
  projectEnvFiles: EnvFile[],
  showValues = false
): ResolvedEnvVariable {
  const templateDefinitions: EnvVariableDefinition[] = [];
  for (const file of projectEnvFiles) {
    if (file.isConventionalTemplate) {
      const def = file.variables.get(key);
      if (def) {
        templateDefinitions.push(def);
      }
    }
  }

  if (context.resolutionReadiness !== 'ready') {
    const candidateDefinitions: EnvVariableDefinition[] = [];
    for (const file of projectEnvFiles) {
      if (!file.isConventionalTemplate) {
        const def = file.variables.get(key);
        if (def) {
          candidateDefinitions.push(def);
        }
      }
    }
    return {
      key,
      status: 'not_configured',
      otherDefinitions: [],
      candidateDefinitions,
      templateDefinitions,
      maskedValue: candidateDefinitions.length > 0 ? MASKED_VALUE : undefined,
    };
  }

  const participating = getParticipatingEnvFilesForContext(context, projectEnvFiles);
  const matchingDefinitions: EnvVariableDefinition[] = [];

  for (const item of participating) {
    const def = item.file.variables.get(key);
    if (def) {
      matchingDefinitions.push(def);
    }
  }

  if (matchingDefinitions.length === 0) {
    return {
      key,
      status: 'not_configured',
      otherDefinitions: [],
      templateDefinitions,
    };
  }

  const primaryDefinition = matchingDefinitions[0];
  const otherDefinitions = matchingDefinitions.slice(1);
  const displayValue = showValues ? primaryDefinition.value || '(empty)' : MASKED_VALUE;

  return {
    key,
    status: 'configured',
    primaryDefinition,
    otherDefinitions,
    templateDefinitions,
    maskedValue: MASKED_VALUE,
    displayValue,
    precedenceReason: formatPrecedenceSummary(context),
  };
}
