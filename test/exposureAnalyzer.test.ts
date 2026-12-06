import { describe, it, expect } from 'vitest';
import { analyzeClientExposure } from '../src/security/exposureAnalyzer';
import { EnvironmentContext, EnvMatch } from '../src/types';

function makeContext(overrides: Partial<EnvironmentContext> = {}): EnvironmentContext {
  return {
    projectId: '/workspace',
    workspaceRoot: '/workspace',
    packageRoot: '/workspace',
    projectName: 'app',
    framework: 'vite',
    resolutionReadiness: 'ready',
    viteRoot: '/workspace',
    viteRootCertainty: 'confirmed',
    mode: 'development',
    modeCertainty: 'inferred',
    runProfiles: [],
    contextSource: 'script_inferred',
    detectionNotes: [],
    envDir: '/workspace',
    envDirCertainty: 'confirmed',
    envPrefix: {
      prefixes: ['VITE_'],
      certainty: 'inferred',
      isInvalidEmpty: false,
      source: "default 'VITE_'",
    },
    ...overrides,
  };
}

function makeMatch(
  key: string,
  prefix: 'process.env' | 'import.meta.env',
  accessKind: 'dot' | 'bracket' = 'dot'
): EnvMatch {
  return {
    key,
    prefix,
    accessKind,
    fullExpression: accessKind === 'dot' ? `${prefix}.${key}` : `${prefix}["${key}"]`,
    startLine: 0,
    startCharacter: 0,
    endLine: 0,
    endCharacter: 20,
  };
}

describe('exposureAnalyzer', () => {
  describe('Vite client exposure', () => {
    it('classifies ordinary VITE_ variables as public_variable', () => {
      const ctx = makeContext({ framework: 'vite' });
      const res = analyzeClientExposure(makeMatch('VITE_API_URL', 'import.meta.env'), ctx);
      expect(res.classification).toBe('public_variable');
      expect(res.reason).toContain('VITE_');
    });

    it('supports statically identified custom envPrefix', () => {
      const ctx = makeContext({
        framework: 'vite',
        envPrefix: { prefixes: ['PUBLIC_', 'CLIENT_'], certainty: 'confirmed', isInvalidEmpty: false, source: 'vite.config' },
      });
      expect(analyzeClientExposure(makeMatch('PUBLIC_HOST', 'import.meta.env'), ctx).classification).toBe('public_variable');
      expect(analyzeClientExposure(makeMatch('VITE_HOST', 'import.meta.env'), ctx).classification).toBe('not_exposed');
    });

    it('flags sensitive-looking names with public prefixes using name-pattern heuristic wording', () => {
      const ctx = makeContext({ framework: 'vite' });
      const res = analyzeClientExposure(makeMatch('VITE_STRIPE_SECRET_KEY', 'import.meta.env'), ctx);
      expect(res.classification).toBe('sensitive_name_exposed');
      expect(res.reason).toContain('name-pattern heuristic only');
      expect(res.reason).toContain('does not inspect value');
    });

    it('surfaces invalid_config for empty envPrefix string', () => {
      const ctx = makeContext({
        framework: 'vite',
        envPrefix: { prefixes: [], certainty: 'confirmed', isInvalidEmpty: true, source: 'vite.config' },
      });
      const res = analyzeClientExposure(makeMatch('ANY_VAR', 'import.meta.env'), ctx);
      expect(res.classification).toBe('invalid_config');
      expect(res.reason).toContain('disallowed by Vite');
    });

    it('marks dynamic envPrefix as unknown_exposure', () => {
      const ctx = makeContext({
        framework: 'vite',
        envPrefix: { prefixes: [], certainty: 'unknown', isInvalidEmpty: false, source: 'dynamic' },
      });
      const res = analyzeClientExposure(makeMatch('VITE_FOO', 'import.meta.env'), ctx);
      expect(res.classification).toBe('unknown_exposure');
    });
  });

  describe('Next.js client exposure', () => {
    it('classifies direct static process.env.NEXT_PUBLIC_* dot access as build-time inline candidate', () => {
      const ctx = makeContext({ framework: 'nextjs', mode: 'production' });
      const res = analyzeClientExposure(makeMatch('NEXT_PUBLIC_APP_URL', 'process.env', 'dot'), ctx);
      expect(res.classification).toBe('public_variable');
      expect(res.reason).toContain('chunk reachability');

      const secretRes = analyzeClientExposure(makeMatch('NEXT_PUBLIC_DB_PASSWORD', 'process.env', 'dot'), ctx);
      expect(secretRes.classification).toBe('sensitive_name_exposed');
    });

    it('does not treat bracket/dynamic NEXT_PUBLIC_* access as confirmed inlined reference', () => {
      const ctx = makeContext({ framework: 'nextjs', mode: 'production' });
      const res = analyzeClientExposure(makeMatch('NEXT_PUBLIC_APP_URL', 'process.env', 'bracket'), ctx);
      expect(res.classification).toBe('non_inlined_dynamic_access');
      expect(res.reason).toContain('not guaranteed to be inlined');
    });

    it('flags literal next.config.* env keys regardless of NEXT_PUBLIC_ prefix', () => {
      const ctx = makeContext({
        framework: 'nextjs',
        mode: 'production',
        nextConfigEnvKeys: ['INTERNAL_API_SECRET', 'FEATURE_FLAG'],
        nextConfigEnvCertainty: 'confirmed',
      });
      expect(analyzeClientExposure(makeMatch('FEATURE_FLAG', 'process.env', 'dot'), ctx).classification).toBe('public_variable');
      expect(analyzeClientExposure(makeMatch('INTERNAL_API_SECRET', 'process.env', 'dot'), ctx).classification).toBe('sensitive_name_exposed');
      expect(analyzeClientExposure(makeMatch('SERVER_ONLY', 'process.env', 'dot'), ctx).classification).toBe('not_exposed');
    });

    it('reports unknown_exposure when next.config.* env is dynamic', () => {
      const ctx = makeContext({
        framework: 'nextjs',
        mode: 'production',
        nextConfigEnvKeys: [],
        nextConfigEnvCertainty: 'unknown',
      });
      expect(analyzeClientExposure(makeMatch('SOME_KEY', 'process.env', 'dot'), ctx).classification).toBe('unknown_exposure');
    });
  });
});
