import * as path from 'path';
import { describe, it, expect } from 'vitest';
import { buildEnvironmentContext } from '../src/context/contextManager';
import { parsePackageJsonSummary } from '../src/context/projectDetector';
import {
  inspectViteConfigContent,
  inspectDotenvSourceContent,
  inspectNextEnvLoaderContent,
} from '../src/context/configInspector';
import { parseEnvContentDetailed } from '../src/env/envParser';
import { isConventionalTemplateFile } from '../src/env/envClassifier';
import {
  getParticipatingEnvFilesForContext,
  resolveEnvVariableForContext,
} from '../src/env/envResolver';
import { EnvFile } from '../src/types';

function makeEnvFile(filePath: string, content: string, packageRoot = '/workspace'): EnvFile {
  const fileName = path.basename(filePath);
  const relativePath = path.relative(packageRoot, filePath);
  const parsed = parseEnvContentDetailed(content, {
    filePath,
    fileName,
    relativePath,
    tier: 4,
  });
  return {
    filePath,
    fileName,
    relativePath,
    projectRoot: packageRoot,
    tier: 4,
    mtime: 1000,
    isConventionalTemplate: isConventionalTemplateFile(fileName),
    variables: parsed.variables,
    duplicates: parsed.duplicates,
    allOccurrences: parsed.allOccurrences,
  };
}

describe('frameworkResolution & contextManager', () => {
  describe('Vite semantics & root/envDir separation', () => {
    it('keeps multiple Vite scripts unresolved instead of silently selecting development', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'web',
          devDependencies: { vite: '^5.0.0' },
          scripts: {
            dev: 'vite',
            build: 'vite build',
            staging: 'vite build --mode staging',
          },
        })
      );

      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        hasViteConfigFile: true,
      });

      expect(ctx.framework).toBe('vite');
      expect(ctx.resolutionReadiness).toBe('unresolved_ambiguity');
      expect(ctx.mode).toBeNull();
      expect(ctx.suggestedMode).toBe('development');
      expect(ctx.runProfiles).toHaveLength(3);

      const files = [
        makeEnvFile('/workspace/.env', 'API_URL=base'),
        makeEnvFile('/workspace/.env.development', 'API_URL=dev'),
        makeEnvFile('/workspace/.env.production', 'API_URL=prod'),
      ];
      const resolved = resolveEnvVariableForContext('API_URL', ctx, files);
      expect(resolved.status).toBe('not_configured');
      expect(resolved.primaryDefinition).toBeUndefined();
      expect(resolved.candidateDefinitions?.length).toBe(3);
    });

    it('resolves Vite precedence (.env.[mode].local > .env.[mode] > .env.local > .env) for selected mode', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'web',
          devDependencies: { vite: '^5.0.0' },
          scripts: {
            dev: 'vite',
            staging: 'vite build --mode staging',
          },
        })
      );

      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        override: { selectedRunProfileId: 'script:staging' },
      });

      expect(ctx.resolutionReadiness).toBe('ready');
      expect(ctx.mode).toBe('staging');
      expect(ctx.contextSource).toBe('script_selected');

      const files = [
        makeEnvFile('/workspace/.env', 'A=base\nB=base\nC=base\nD=base'),
        makeEnvFile('/workspace/.env.local', 'A=local\nB=local\nC=local'),
        makeEnvFile('/workspace/.env.staging', 'A=staging\nB=staging'),
        makeEnvFile('/workspace/.env.staging.local', 'A=staging_local'),
        // Unrelated mode must NOT participate
        makeEnvFile('/workspace/.env.production', 'A=prod_should_ignore\nPROD_ONLY=1'),
      ];

      expect(resolveEnvVariableForContext('A', ctx, files, true).displayValue).toBe('staging_local');
      expect(resolveEnvVariableForContext('B', ctx, files, true).displayValue).toBe('staging');
      // In Vite, .env.[mode] beats .env.local!
      expect(resolveEnvVariableForContext('B', ctx, files, true).primaryDefinition?.fileName).toBe(
        '.env.staging'
      );
      expect(resolveEnvVariableForContext('C', ctx, files, true).displayValue).toBe('local');
      expect(resolveEnvVariableForContext('D', ctx, files, true).displayValue).toBe('base');
      expect(resolveEnvVariableForContext('PROD_ONLY', ctx, files, true).status).toBe(
        'not_configured'
      );
    });

    it('resolves custom envDir relative to custom viteRoot (not packageRoot)', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'web',
          devDependencies: { vite: '^5.0.0' },
          scripts: { dev: 'vite' },
        })
      );
      const viteConfig = inspectViteConfigContent(`
        export default {
          root: './client',
          envDir: './env',
        };
      `);

      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        viteConfig,
      });

      expect(ctx.viteRoot).toBe(path.resolve('/workspace', './client'));
      expect(ctx.envDir).toBe(path.resolve('/workspace', './client/env'));
      expect(ctx.resolutionReadiness).toBe('ready');

      const files = [
        makeEnvFile('/workspace/.env', 'KEY=wrong_package_root'),
        makeEnvFile('/workspace/client/env/.env', 'KEY=right_env_dir'),
      ];
      const res = resolveEnvVariableForContext('KEY', ctx, files, true);
      expect(res.status).toBe('configured');
      expect(res.displayValue).toBe('right_env_dir');
    });

    it('supports absolute envDir and disables loading when envDir is false', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({ name: 'web', scripts: { dev: 'vite' } })
      );

      const absCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        viteConfig: inspectViteConfigContent(`export default { root: './client', envDir: '/shared-env' };`),
      });
      expect(absCtx.envDir).toBe('/shared-env');

      const disabledCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        viteConfig: inspectViteConfigContent(`export default { envDir: false };`),
      });
      expect(disabledCtx.resolutionReadiness).toBe('disabled');
      expect(disabledCtx.envDir).toBeNull();
      const files = [makeEnvFile('/workspace/.env', 'KEY=should_not_load')];
      expect(getParticipatingEnvFilesForContext(disabledCtx, files)).toHaveLength(0);
    });

    it('suppresses resolution when Vite root, envDir, or script cwd is dynamic/unknown', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({ name: 'web', scripts: { dev: 'cd apps/web && vite' } })
      );
      const ctxCwdUnknown = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        viteConfig: inspectViteConfigContent(`export default { root: './client' };`),
      });
      expect(ctxCwdUnknown.viteRoot).toBeNull();
      expect(ctxCwdUnknown.viteRootCertainty).toBe('unknown');
      expect(ctxCwdUnknown.resolutionReadiness).toBe('unresolved_dynamic');

      const ctxDynamicRoot = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: parsePackageJsonSummary(JSON.stringify({ name: 'web', scripts: { dev: 'vite' } })),
        viteConfig: inspectViteConfigContent(`export default defineConfig(({ mode }) => ({ root: './client' }));`),
      });
      expect(ctxDynamicRoot.viteRoot).toBeNull();
      expect(ctxDynamicRoot.resolutionReadiness).toBe('unresolved_dynamic');
      expect(
        resolveEnvVariableForContext('KEY', ctxDynamicRoot, [makeEnvFile('/workspace/.env', 'KEY=val')]).status
      ).toBe('not_configured');
    });
  });

  describe('Next.js semantics', () => {
    it('enforces Next.js precedence (.env.local > .env.[mode] > .env) and excludes .env.local in test mode', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'next-app',
          dependencies: { next: '^14.0.0' },
          scripts: {
            dev: 'next dev',
            build: 'next build',
            test: 'NODE_ENV=test jest',
          },
        })
      );

      // Ambiguous by default
      const unresolvedCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
      });
      expect(unresolvedCtx.resolutionReadiness).toBe('unresolved_ambiguity');

      const files = [
        makeEnvFile('/workspace/.env', 'A=base\nB=base\nC=base\nLOCAL_ONLY=no'),
        makeEnvFile('/workspace/.env.local', 'A=local\nB=local\nLOCAL_ONLY=from_local'),
        makeEnvFile('/workspace/.env.development', 'A=dev\nB=dev'),
        makeEnvFile('/workspace/.env.test', 'A=test\nB=test'),
        makeEnvFile('/workspace/.env.test.local', 'A=test_local'),
        // Inside src/ -> must NOT participate in Next.js
        makeEnvFile('/workspace/src/.env.local', 'SRC_ONLY=ignored'),
      ];

      // Development mode: .env.local beats .env.development!
      const devCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        override: { selectedRunProfileId: 'script:dev' },
      });
      expect(resolveEnvVariableForContext('B', devCtx, files, true).primaryDefinition?.fileName).toBe(
        '.env.local'
      );
      expect(resolveEnvVariableForContext('SRC_ONLY', devCtx, files, true).status).toBe(
        'not_configured'
      );

      // Test mode: .env.local MUST be excluded!
      const testCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        override: { selectedRunProfileId: 'script:test' },
      });
      expect(testCtx.mode).toBe('test');
      expect(resolveEnvVariableForContext('A', testCtx, files, true).displayValue).toBe('test_local');
      expect(resolveEnvVariableForContext('B', testCtx, files, true).displayValue).toBe('test');
      expect(resolveEnvVariableForContext('LOCAL_ONLY', testCtx, files, true).displayValue).toBe(
        'no'
      );
    });

    it('does not infer test mode from nonexistent `next test` script', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'next-app',
          dependencies: { next: '^14.0.0' },
          scripts: { test: 'next test' },
        })
      );
      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        hasNextConfigFile: true,
      });
      expect(ctx.mode).toBeNull();
      expect(ctx.resolutionReadiness).toBe('unresolved_ambiguity');
      expect(ctx.runProfiles).toHaveLength(0);
    });

    it('supports conservative @next/env loadEnvConfig in test setup', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({ name: 'next-app', dependencies: { next: '^14.0.0' } })
      );
      const loader = inspectNextEnvLoaderContent(
        `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd());`,
        '/workspace/jest.setup.ts',
        '/workspace',
        'test_setup'
      )!;
      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        nextEnvLoaders: [loader],
      });
      expect(ctx.framework).toBe('nextjs');
      expect(ctx.mode).toBe('test');
      expect(ctx.resolutionReadiness).toBe('ready');
    });

    it('does NOT infer test mode for an ordinary entry script calling loadEnvConfig(process.cwd()) without test evidence', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'next-app',
          dependencies: { next: '^14.0.0' },
          scripts: { start: 'node src/server.js' },
        })
      );
      const loader = inspectNextEnvLoaderContent(
        `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd());`,
        '/workspace/src/server.js',
        '/workspace',
        'entry_script'
      )!;

      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        nextEnvLoaders: [loader],
      });

      expect(ctx.framework).toBe('nextjs');
      expect(ctx.mode).not.toBe('test');
      expect(ctx.mode).toBeNull();
      expect(ctx.resolutionReadiness).toBe('unresolved_ambiguity');

      const files = [
        makeEnvFile('/workspace/.env', 'API=base'),
        makeEnvFile('/workspace/.env.test', 'API=test'),
      ];
      expect(resolveEnvVariableForContext('API', ctx, files, true).status).toBe('not_configured');

      // Even if the user selects that unresolved script profile, it must not silently override uncertainty
      const selectedUnresolved = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        nextEnvLoaders: [loader],
        override: { selectedRunProfileId: 'script:start' },
      });
      expect(selectedUnresolved.mode).toBeNull();
      expect(selectedUnresolved.resolutionReadiness).toBe('unresolved_ambiguity');
    });

    it('infers development for loadEnvConfig(process.cwd(), true) and production for loadEnvConfig(process.cwd(), false) with no test evidence', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'next-app',
          dependencies: { next: '^14.0.0' },
          scripts: { start: 'node src/server.js' },
        })
      );

      const files = [
        makeEnvFile('/workspace/.env', 'MODE_VAR=base'),
        makeEnvFile('/workspace/.env.development', 'MODE_VAR=dev'),
        makeEnvFile('/workspace/.env.production', 'MODE_VAR=prod'),
        makeEnvFile('/workspace/.env.local', 'LOCAL_VAR=local'),
      ];

      const devLoader = inspectNextEnvLoaderContent(
        `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd(), true);`,
        '/workspace/src/server.js',
        '/workspace',
        'entry_script'
      )!;
      const devCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        nextEnvLoaders: [devLoader],
      });
      expect(devCtx.mode).toBe('development');
      expect(devCtx.resolutionReadiness).toBe('ready');
      expect(resolveEnvVariableForContext('MODE_VAR', devCtx, files, true).displayValue).toBe('dev');
      expect(resolveEnvVariableForContext('LOCAL_VAR', devCtx, files, true).displayValue).toBe('local');

      const prodLoader = inspectNextEnvLoaderContent(
        `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd(), false);`,
        '/workspace/src/server.js',
        '/workspace',
        'entry_script'
      )!;
      const prodCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        nextEnvLoaders: [prodLoader],
      });
      expect(prodCtx.mode).toBe('production');
      expect(prodCtx.resolutionReadiness).toBe('ready');
      expect(resolveEnvVariableForContext('MODE_VAR', prodCtx, files, true).displayValue).toBe('prod');
    });

    it('gives explicit NODE_ENV=test precedence over a literal dev=true argument', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'next-app',
          dependencies: { next: '^14.0.0' },
          scripts: { test: 'NODE_ENV=test node src/run.js' },
        })
      );
      const loader = inspectNextEnvLoaderContent(
        `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd(), true);`,
        '/workspace/src/run.js',
        '/workspace',
        'entry_script'
      )!;

      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        nextEnvLoaders: [loader],
      });

      expect(ctx.framework).toBe('nextjs');
      expect(ctx.mode).toBe('test');
      expect(ctx.resolutionReadiness).toBe('ready');

      const files = [
        makeEnvFile('/workspace/.env', 'VAR=base\nLOCAL_ONLY=base'),
        makeEnvFile('/workspace/.env.local', 'LOCAL_ONLY=should_exclude'),
        makeEnvFile('/workspace/.env.test', 'VAR=test'),
      ];
      expect(resolveEnvVariableForContext('VAR', ctx, files, true).displayValue).toBe('test');
      expect(resolveEnvVariableForContext('LOCAL_ONLY', ctx, files, true).displayValue).toBe('base');
    });

    it('produces test mode and excludes .env.local for verified test-runner setup, while rejecting unverified setup', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({ name: 'next-app', dependencies: { next: '^14.0.0' } })
      );
      const loader = inspectNextEnvLoaderContent(
        `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd(), true);`,
        '/workspace/jest.setup.ts',
        '/workspace',
        'test_setup'
      )!;

      // Verified test runner establishes NODE_ENV=test -> overrides dev=true and excludes .env.local
      const verifiedCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        testRunnerConfig: { setsNodeEnvTest: true, setupFiles: ['./jest.setup.ts'] },
        nextEnvLoaders: [loader],
      });
      expect(verifiedCtx.mode).toBe('test');
      expect(verifiedCtx.resolutionReadiness).toBe('ready');

      const files = [
        makeEnvFile('/workspace/.env', 'LOCAL_KEY=from_base\nTEST_KEY=from_base'),
        makeEnvFile('/workspace/.env.local', 'LOCAL_KEY=from_local'),
        makeEnvFile('/workspace/.env.test', 'TEST_KEY=from_test'),
      ];
      expect(resolveEnvVariableForContext('LOCAL_KEY', verifiedCtx, files, true).displayValue).toBe('from_base');
      expect(resolveEnvVariableForContext('TEST_KEY', verifiedCtx, files, true).displayValue).toBe('from_test');

      // When testRunnerConfig does NOT establish NODE_ENV=test and no script sets it, do not invent test mode
      const unverifiedCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        testRunnerConfig: { setsNodeEnvTest: false, setupFiles: ['./jest.setup.ts'] },
        nextEnvLoaders: [
          inspectNextEnvLoaderContent(
            `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd());`,
            '/workspace/jest.setup.ts',
            '/workspace',
            'test_setup'
          )!,
        ],
      });
      expect(unverifiedCtx.mode).toBeNull();
      expect(unverifiedCtx.resolutionReadiness).toBe('unresolved_ambiguity');
    });

    it('suppresses confident resolution when loadEnvConfig second argument is dynamic, even if selected', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'next-app',
          dependencies: { next: '^14.0.0' },
          scripts: { start: 'node src/server.js' },
        })
      );
      const loader = inspectNextEnvLoaderContent(
        `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd(), process.env.IS_DEV === '1');`,
        '/workspace/src/server.js',
        '/workspace',
        'entry_script'
      )!;

      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        nextEnvLoaders: [loader],
        override: { selectedRunProfileId: 'script:start' },
      });

      expect(ctx.mode).toBeNull();
      expect(ctx.resolutionReadiness).toBe('unresolved_dynamic');
      expect(
        resolveEnvVariableForContext('KEY', ctx, [makeEnvFile('/workspace/.env', 'KEY=val')]).status
      ).toBe('not_configured');
    });
  });

  describe('Node.js native & Generic non-loading', () => {
    it('does NOT auto-load .env in a plain Node.js project with no loader', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({ name: 'plain-node', scripts: { start: 'node index.js' } })
      );
      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
      });
      expect(ctx.framework).toBe('generic');
      expect(ctx.resolutionReadiness).toBe('unresolved_no_loader');

      const files = [
        makeEnvFile('/workspace/.env', 'SECRET=123'),
        makeEnvFile('/workspace/.env.local', 'SECRET=456'),
      ];
      expect(getParticipatingEnvFilesForContext(ctx, files)).toHaveLength(0);
      const res = resolveEnvVariableForContext('SECRET', ctx, files, false);
      expect(res.status).toBe('not_configured');
      expect(res.candidateDefinitions).toHaveLength(2);
    });

    it('supports manual assumed-convention opt-in clearly labeled', () => {
      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        override: { assumedConvention: true },
      });
      expect(ctx.contextSource).toBe('manual_assumed_convention');
      expect(ctx.resolutionReadiness).toBe('ready');
      const files = [makeEnvFile('/workspace/.env', 'A=1'), makeEnvFile('/workspace/.env.local', 'A=2')];
      const res = resolveEnvVariableForContext('A', ctx, files, true);
      expect(res.status).toBe('configured');
      expect(res.displayValue).toBe('2');
      expect(res.precedenceReason).toContain('Assumed convention');
    });

    it('resolves Node --env-file in reverse CLI order and keeps multiple scripts separate', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({
          name: 'node-app',
          scripts: {
            dev: 'node --env-file=.env --env-file-if-exists=.env.dev index.js',
            prod: 'node --env-file=.env.prod index.js',
          },
        })
      );

      const ambiguous = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
      });
      expect(ambiguous.resolutionReadiness).toBe('unresolved_ambiguity');

      const devCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        override: { selectedRunProfileId: 'script:dev' },
      });
      const files = [
        makeEnvFile('/workspace/.env', 'A=base\nB=base'),
        makeEnvFile('/workspace/.env.dev', 'A=dev'),
        makeEnvFile('/workspace/.env.prod', 'A=prod_other_script'),
      ];
      expect(resolveEnvVariableForContext('A', devCtx, files, true).displayValue).toBe('dev');
      expect(resolveEnvVariableForContext('B', devCtx, files, true).displayValue).toBe('base');
    });
  });

  describe('dotenv & conventional template explicit loading', () => {
    it('respects dotenv array-path first-wins (override: false) vs later-wins (override: true)', () => {
      const files = [
        makeEnvFile('/workspace/.env.first', 'KEY=first'),
        makeEnvFile('/workspace/.env.second', 'KEY=second'),
      ];
      const specFalse = inspectDotenvSourceContent(
        `import dotenv from 'dotenv'; dotenv.config({ path: ['.env.first', '.env.second'] });`,
        '/workspace/index.js',
        '/workspace',
        'entry_script'
      )!;
      const pkg = parsePackageJsonSummary(
        JSON.stringify({ name: 'app', scripts: { start: 'node index.js' } })
      );
      const ctxFalse = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        entryDotenvSpecs: [specFalse],
      });
      expect(resolveEnvVariableForContext('KEY', ctxFalse, files, true).displayValue).toBe('first');

      const specTrue = inspectDotenvSourceContent(
        `import dotenv from 'dotenv'; dotenv.config({ path: ['.env.first', '.env.second'], override: true });`,
        '/workspace/index.js',
        '/workspace',
        'entry_script'
      )!;
      const ctxTrue = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        entryDotenvSpecs: [specTrue],
      });
      expect(resolveEnvVariableForContext('KEY', ctxTrue, files, true).displayValue).toBe('second');
    });

    it('suppresses process.env resolution when dotenv uses custom processEnv target', () => {
      const pkg = parsePackageJsonSummary(
        JSON.stringify({ name: 'app', scripts: { start: 'node index.js' } })
      );
      const spec = inspectDotenvSourceContent(
        `import dotenv from 'dotenv'; const target = {}; dotenv.config({ path: '.env', processEnv: target });`,
        '/workspace/index.js',
        '/workspace',
        'entry_script'
      )!;
      const ctx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: pkg,
        entryDotenvSpecs: [spec],
      });
      expect(ctx.resolutionReadiness).toBe('unresolved_dynamic');
      const res = resolveEnvVariableForContext('KEY', ctx, [makeEnvFile('/workspace/.env', 'KEY=val')]);
      expect(res.status).toBe('not_configured');
    });

    it('excludes .env.example by default but allows loading it when explicitly configured by Node or dotenv', () => {
      const templateFile = makeEnvFile('/workspace/.env.example', 'DEMO_KEY=placeholder');
      expect(templateFile.isConventionalTemplate).toBe(true);

      // Default Vite must exclude .env.example
      const viteCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: parsePackageJsonSummary(JSON.stringify({ name: 'w', scripts: { dev: 'vite' } })),
      });
      expect(resolveEnvVariableForContext('DEMO_KEY', viteCtx, [templateFile]).status).toBe(
        'not_configured'
      );

      // Explicit `node --env-file=.env.example index.js` MUST load .env.example!
      const nodeCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: parsePackageJsonSummary(
          JSON.stringify({ name: 'n', scripts: { start: 'node --env-file=.env.example index.js' } })
        ),
      });
      const nodeRes = resolveEnvVariableForContext('DEMO_KEY', nodeCtx, [templateFile], true);
      expect(nodeRes.status).toBe('configured');
      expect(nodeRes.displayValue).toBe('placeholder');

      // Explicit `dotenv.config({ path: '.env.example' })` MUST load .env.example!
      const dotenvSpec = inspectDotenvSourceContent(
        `import dotenv from 'dotenv'; dotenv.config({ path: '.env.example' });`,
        '/workspace/index.js',
        '/workspace',
        'entry_script'
      )!;
      const dotenvCtx = buildEnvironmentContext({
        workspaceRoot: '/workspace',
        packageRoot: '/workspace',
        packageJson: parsePackageJsonSummary(
          JSON.stringify({ name: 'd', scripts: { start: 'node index.js' } })
        ),
        entryDotenvSpecs: [dotenvSpec],
      });
      const dotenvRes = resolveEnvVariableForContext('DEMO_KEY', dotenvCtx, [templateFile], true);
      expect(dotenvRes.status).toBe('configured');
      expect(dotenvRes.displayValue).toBe('placeholder');
    });
  });
});
