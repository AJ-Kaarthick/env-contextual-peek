import { EnvironmentContext, EnvMatch, ExposureAnalysis } from '../types';

const SENSITIVE_SUBSTRINGS = [
  'SECRET',
  'PASSWORD',
  'PASSWD',
  'PRIVATE_KEY',
  'ACCESS_TOKEN',
  'AUTH_TOKEN',
  'REFRESH_TOKEN',
  'API_KEY',
  'DATABASE_URL',
  'DB_URL',
  'CONNECTION_STRING',
  'CREDENTIAL',
  'SIGNING_KEY',
  'JWT_SECRET',
  'CLIENT_SECRET',
];

const SENSITIVE_TOKENS = new Set([
  'SECRET',
  'SECRETS',
  'PASSWORD',
  'PASSWD',
  'PWD',
  'TOKEN',
  'PRIVATE',
  'CREDENTIAL',
  'CREDENTIALS',
  'DSN',
]);

/**
 * Evaluates whether a variable name matches common sensitive-name patterns.
 * This is strictly a name-based heuristic and never inspects or proves the actual value is a secret.
 */
export function isSensitiveEnvVarName(key: string): boolean {
  const upper = key.toUpperCase();

  // Exclude clearly public asymmetric/publishable keys unless paired with PRIVATE or SECRET
  if (
    (upper.includes('PUBLIC_KEY') || upper.includes('PUBLISHABLE_KEY')) &&
    !upper.includes('PRIVATE') &&
    !upper.includes('SECRET')
  ) {
    return false;
  }

  for (const sub of SENSITIVE_SUBSTRINGS) {
    if (upper.includes(sub)) {
      return true;
    }
  }

  const tokens = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);

  return tokens.some((t) => SENSITIVE_TOKENS.has(t));
}

/**
 * Analyzes client-bundle exposure risk for a statically detected environment variable reference
 * under the active project EnvironmentContext. Never inspects or emits raw values.
 */
export function analyzeClientExposure(
  match: EnvMatch,
  context: EnvironmentContext
): ExposureAnalysis {
  // 1. Vite client exposure (import.meta.env + envPrefix)
  if (context.framework === 'vite' && match.prefix === 'import.meta.env') {
    if (context.envPrefix.isInvalidEmpty) {
      return {
        classification: 'invalid_config',
        matchedRule: 'vite.envPrefix=""',
        reason:
          "Invalid Vite configuration: an empty envPrefix ('') is disallowed by Vite because it would expose all environment variables.",
      };
    }

    if (context.envPrefix.certainty === 'unknown') {
      return {
        classification: 'unknown_exposure',
        matchedRule: 'vite.envPrefix (dynamic)',
        reason:
          'Vite envPrefix is dynamically configured; client bundle exposure cannot be determined reliably.',
      };
    }

    const matchedPrefix = context.envPrefix.prefixes.find((prefix) =>
      match.key.startsWith(prefix)
    );
    if (matchedPrefix) {
      if (isSensitiveEnvVarName(match.key)) {
        return {
          classification: 'sensitive_name_exposed',
          matchedRule: `Vite envPrefix '${matchedPrefix}'`,
          reason: `Client-exposure warning: "${match.key}" matches Vite public prefix "${matchedPrefix}" and its name suggests sensitive data. Verify it is safe for browser bundles (name-pattern heuristic only; does not inspect value).`,
        };
      }
      return {
        classification: 'public_variable',
        matchedRule: `Vite envPrefix '${matchedPrefix}'`,
        reason: `Exposed to client bundles via Vite envPrefix "${matchedPrefix}". Static analysis cannot determine which specific client chunks import this file.`,
      };
    }

    return { classification: 'not_exposed' };
  }

  // 2. Next.js client exposure (direct static process.env.NEXT_PUBLIC_* dot access + next.config env)
  if (context.framework === 'nextjs' && match.prefix === 'process.env') {
    const isNextPublic = match.key.startsWith('NEXT_PUBLIC_');
    const isInNextConfigEnv = Boolean(context.nextConfigEnvKeys?.includes(match.key));

    if (isNextPublic) {
      if (match.accessKind !== 'dot') {
        return {
          classification: 'non_inlined_dynamic_access',
          matchedRule: 'Next.js NEXT_PUBLIC_* bracket access',
          reason:
            'Next.js build-time client inlining applies to direct static dot access (process.env.NEXT_PUBLIC_*). Bracket or dynamic lookups are not guaranteed to be inlined into browser bundles.',
        };
      }

      if (isSensitiveEnvVarName(match.key)) {
        return {
          classification: 'sensitive_name_exposed',
          matchedRule: 'Next.js NEXT_PUBLIC_*',
          reason: `Client-exposure warning: "process.env.${match.key}" is a build-time client-inline candidate (NEXT_PUBLIC_*) and its name suggests sensitive data. Verify it is safe for browser bundles (name-pattern heuristic only; does not inspect value). Static analysis cannot determine exact client vs. server chunk reachability.`,
        };
      }

      return {
        classification: 'public_variable',
        matchedRule: 'Next.js NEXT_PUBLIC_*',
        reason:
          'Build-time client-inline candidate via Next.js NEXT_PUBLIC_* (static dot access). Static analysis cannot determine exact client vs. server chunk reachability.',
      };
    }

    if (isInNextConfigEnv) {
      if (match.accessKind !== 'dot') {
        return {
          classification: 'non_inlined_dynamic_access',
          matchedRule: 'next.config.* env',
          reason: `Key "${match.key}" is configured in next.config.* env, which inlines direct static process.env.${match.key} accesses into JS bundles regardless of prefix. Bracket/dynamic lookups may not inline.`,
        };
      }

      if (isSensitiveEnvVarName(match.key)) {
        return {
          classification: 'sensitive_name_exposed',
          matchedRule: 'next.config.* env',
          reason: `Client-exposure warning: "${match.key}" is declared in next.config.* env (which inlines values into client/server JS bundles regardless of prefix) and its name suggests sensitive data (name-pattern heuristic only; does not inspect value).`,
        };
      }

      return {
        classification: 'public_variable',
        matchedRule: 'next.config.* env',
        reason:
          'Declared in next.config.* env; Next.js inlines configured env keys into JavaScript bundles regardless of NEXT_PUBLIC_ prefix. Static analysis cannot determine exact client chunk reachability.',
      };
    }

    if (context.nextConfigEnvCertainty === 'unknown') {
      return {
        classification: 'unknown_exposure',
        matchedRule: 'next.config.* (dynamic)',
        reason:
          'next.config.* env configuration is dynamic or uninspectable; client bundle exposure via next.config env cannot be determined statically.',
      };
    }
  }

  return { classification: 'not_exposed' };
}
