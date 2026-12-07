import * as path from 'path';
import { describe, it, expect } from 'vitest';
import {
  inspectViteConfigContent,
  inspectNextConfigContent,
  inspectTestRunnerConfigContent,
  inspectNextEnvLoaderContent,
  inspectDotenvSourceContent,
  inspectPackageScripts,
} from '../src/context/configInspector';

describe('configInspector', () => {
  describe('inspectViteConfigContent', () => {
    it('returns default root, envDir, and VITE_ prefix for standard config', () => {
      const code = `
        import { defineConfig } from 'vite';
        export default defineConfig({
          plugins: []
        });
      `;
      const res = inspectViteConfigContent(code);
      expect(res.isDynamicWrapper).toBe(false);
      expect(res.root.kind).toBe('default');
      expect(res.envDir.kind).toBe('default');
      expect(res.envPrefix).toEqual({ kind: 'default', prefixes: ['VITE_'] });
    });

    it('extracts literal custom root, envDir, and envPrefix string/array', () => {
      const code = `
        export default {
          root: './client',
          envDir: './env',
          envPrefix: ['VITE_', 'PUBLIC_'],
        };
      `;
      const res = inspectViteConfigContent(code);
      expect(res.root).toEqual({ kind: 'literal', value: './client' });
      expect(res.envDir).toEqual({ kind: 'literal', value: './env' });
      expect(res.envPrefix).toEqual({ kind: 'literal', prefixes: ['VITE_', 'PUBLIC_'] });
    });

    it('detects envDir: false as disabled', () => {
      const code = `export default { envDir: false };`;
      const res = inspectViteConfigContent(code);
      expect(res.envDir).toEqual({ kind: 'disabled' });
    });

    it('marks empty envPrefix string or array containing empty string as invalid_empty', () => {
      expect(inspectViteConfigContent(`export default { envPrefix: '' };`).envPrefix.kind).toBe(
        'invalid_empty'
      );
      expect(
        inspectViteConfigContent(`export default { envPrefix: ['VITE_', ''] };`).envPrefix.kind
      ).toBe('invalid_empty');
    });

    it('marks dynamic function wrapper or dynamic root/envDir/envPrefix as dynamic', () => {
      const fnConfig = `export default defineConfig(({ mode }) => ({ root: './app' }));`;
      const resFn = inspectViteConfigContent(fnConfig);
      expect(resFn.isDynamicWrapper).toBe(true);
      expect(resFn.root.kind).toBe('dynamic');
      expect(resFn.envDir.kind).toBe('dynamic');
      expect(resFn.envPrefix.kind).toBe('dynamic');

      const exprConfig = `
        export default defineConfig({
          root: path.resolve(__dirname, 'app'),
          envDir: process.env.CUSTOM_DIR,
          envPrefix: getPrefix(),
        });
      `;
      const resExpr = inspectViteConfigContent(exprConfig);
      expect(resExpr.root.kind).toBe('dynamic');
      expect(resExpr.envDir.kind).toBe('dynamic');
      expect(resExpr.envPrefix.kind).toBe('dynamic');
    });
  });

  describe('inspectNextConfigContent', () => {
    it('extracts literal env keys from next.config.*', () => {
      const code = `
        /** @type {import('next').NextConfig} */
        const nextConfig = {
          reactStrictMode: true,
          env: {
            CUSTOM_KEY: 'value',
            NEXT_PUBLIC_FROM_CFG: process.env.REAL_VAL,
          },
        };
        module.exports = nextConfig;
      `;
      const res = inspectNextConfigContent(code);
      expect(res.certainty).toBe('confirmed');
      expect(res.envKeys).toEqual(['CUSTOM_KEY', 'NEXT_PUBLIC_FROM_CFG']);
    });

    it('marks dynamic function next.config or spread env as unknown', () => {
      const fnRes = inspectNextConfigContent(`module.exports = (phase) => ({ env: { A: '1' } });`);
      expect(fnRes.certainty).toBe('unknown');

      const spreadRes = inspectNextConfigContent(`export default { env: { ...extraEnv, B: '2' } };`);
      expect(spreadRes.certainty).toBe('unknown');
      expect(spreadRes.envKeys).toEqual(['B']);
    });
  });

  describe('Next.js test runner & @next/env loadEnvConfig', () => {
    it('detects explicit NODE_ENV=test and setupFiles in test runner config', () => {
      const cfg = `
        process.env.NODE_ENV = 'test';
        module.exports = {
          setupFilesAfterEnv: ['./jest.setup.ts'],
        };
      `;
      const res = inspectTestRunnerConfigContent(cfg);
      expect(res.setsNodeEnvTest).toBe(true);
      expect(res.setupFiles).toEqual(['./jest.setup.ts']);
    });

    it('supports conservative static @next/env loadEnvConfig(projectDir)', () => {
      const setupCode = `
        import { loadEnvConfig } from '@next/env';
        loadEnvConfig(process.cwd());
      `;
      const res = inspectNextEnvLoaderContent(
        setupCode,
        '/workspace/apps/web/jest.setup.ts',
        '/workspace/apps/web',
        'test_setup'
      );
      expect(res).toEqual({
        sourceFile: '/workspace/apps/web/jest.setup.ts',
        projectDir: '/workspace/apps/web',
        devArgument: 'omitted',
        certainty: 'inferred',
        reachability: 'test_setup',
      });

      expect(
        inspectNextEnvLoaderContent(
          `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd(), true);`,
          '/workspace/apps/web/server.ts',
          '/workspace/apps/web',
          'entry_script'
        )?.devArgument
      ).toBe(true);

      expect(
        inspectNextEnvLoaderContent(
          `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd(), false);`,
          '/workspace/apps/web/server.ts',
          '/workspace/apps/web',
          'entry_script'
        )?.devArgument
      ).toBe(false);

      expect(
        inspectNextEnvLoaderContent(
          `import { loadEnvConfig } from '@next/env'; loadEnvConfig(process.cwd(), isDev);`,
          '/workspace/apps/web/server.ts',
          '/workspace/apps/web',
          'entry_script'
        )?.devArgument
      ).toBe('dynamic');

      const dirNameCode = `
        const { loadEnvConfig } = require('@next/env');
        loadEnvConfig(__dirname);
      `;
      const resDir = inspectNextEnvLoaderContent(
        dirNameCode,
        '/workspace/apps/web/tests/setup.js',
        '/workspace/apps/web',
        'test_setup'
      );
      expect(resDir?.projectDir).toBe('/workspace/apps/web/tests');

      const dynamicCode = `
        import { loadEnvConfig } from '@next/env';
        loadEnvConfig(getProjectDir());
      `;
      const resDyn = inspectNextEnvLoaderContent(
        dynamicCode,
        '/workspace/apps/web/setup.ts',
        '/workspace/apps/web',
        'candidate_only'
      );
      expect(resDyn?.projectDir).toBeNull();
      expect(resDyn?.certainty).toBe('unknown');
    });
  });

  describe('inspectDotenvSourceContent', () => {
    it('extracts string and array paths and override flag', () => {
      const code = `
        import dotenv from 'dotenv';
        dotenv.config({ path: ['.env.local', '.env'], override: true });
      `;
      const res = inspectDotenvSourceContent(
        code,
        '/workspace/src/index.ts',
        '/workspace',
        'entry_script'
      );
      expect(res?.invocationKind).toBe('api_config');
      expect(res?.override).toBe(true);
      expect(res?.customProcessEnv).toBe(false);
      expect(res?.paths).toEqual([
        path.resolve('/workspace', '.env.local'),
        path.resolve('/workspace', '.env'),
      ]);
      expect(res?.certainty).toBe('inferred');
    });

    it('marks custom processEnv object as unsupported for ordinary process.env resolution', () => {
      const code = `
        import dotenv from 'dotenv';
        const myEnv = {};
        dotenv.config({ path: '.env', processEnv: myEnv });
      `;
      const res = inspectDotenvSourceContent(
        code,
        '/workspace/src/index.ts',
        '/workspace',
        'entry_script'
      );
      expect(res?.customProcessEnv).toBe(true);
      expect(res?.certainty).toBe('unknown');
    });
  });

  describe('inspectPackageScripts', () => {
    it('rejects nonexistent next test CLI command while recognizing dev/build/start and explicit NODE_ENV=test', () => {
      const scripts = {
        dev: 'next dev',
        build: 'next build',
        fakeTest: 'next test',
        realTest: 'NODE_ENV=test jest',
      };
      const inspected = inspectPackageScripts(scripts, '/workspace', true, false);
      const profiles = inspected.filter((s) => s.profile).map((s) => s.profile!);

      expect(profiles.map((p) => p.id)).toEqual(['script:dev', 'script:build', 'script:realTest']);
      expect(profiles.find((p) => p.id === 'script:fakeTest')).toBeUndefined();
      expect(profiles.find((p) => p.id === 'script:realTest')?.mode).toBe('test');
    });

    it('extracts Vite mode and positional CLI root argument', () => {
      const scripts = {
        dev: 'vite ./client',
        staging: 'vite build --mode staging ./client',
      };
      const inspected = inspectPackageScripts(scripts, '/workspace', false, true);
      expect(inspected[0].profile?.mode).toBe('development');
      expect(inspected[0].profile?.viteCliRoot).toBe(path.resolve('/workspace', './client'));
      expect(inspected[1].profile?.mode).toBe('staging');
      expect(inspected[1].profile?.viteCliRoot).toBe(path.resolve('/workspace', './client'));
    });

    it('keeps DOTENV_CONFIG_* strictly in preload context and DOTENV_PATH/OVERRIDE strictly in dotenv CLI context', () => {
      const scripts = {
        preloadWithCliVars: 'DOTENV_PATH=.env.wrong DOTENV_CONFIG_PATH=.env.preload DOTENV_CONFIG_OVERRIDE=true node -r dotenv/config index.js',
        cliWithConfigVars: 'DOTENV_CONFIG_PATH=.env.wrong DOTENV_PATH=.env.cli DOTENV_OVERRIDE=true dotenv -- node index.js',
      };
      const inspected = inspectPackageScripts(scripts, '/workspace', false, false);
      const preload = inspected[0].profile?.dotenvConfig;
      const cli = inspected[1].profile?.dotenvConfig;

      expect(preload?.invocationKind).toBe('preload');
      expect(preload?.paths).toEqual([path.resolve('/workspace', '.env.preload')]);
      expect(preload?.override).toBe(true);
      expect(preload?.envOverridesApplied?.hasDotenvConfigPath).toBe(true);
      expect(preload?.envOverridesApplied?.hasDotenvCliPath).toBe(false);

      expect(cli?.invocationKind).toBe('cli');
      expect(cli?.paths).toEqual([path.resolve('/workspace', '.env.cli')]);
      expect(cli?.override).toBe(true);
      expect(cli?.envOverridesApplied?.hasDotenvCliPath).toBe(true);
      expect(cli?.envOverridesApplied?.hasDotenvConfigPath).toBe(false);
    });

    it('flags cd or shell variable cwd uncertainty on Node --env-file scripts', () => {
      const scripts = {
        safe: 'node --env-file=.env --env-file-if-exists=.env.local index.js',
        unsafeCd: 'cd packages/api && node --env-file=.env index.js',
      };
      const inspected = inspectPackageScripts(scripts, '/workspace', false, false);
      expect(inspected[0].profile?.cwdCertainty).toBe('confirmed');
      expect(inspected[0].profile?.nodeEnvFiles).toEqual([
        {
          rawArg: '.env',
          resolvedPath: path.resolve('/workspace', '.env'),
          optional: false,
          certainty: 'inferred',
        },
        {
          rawArg: '.env.local',
          resolvedPath: path.resolve('/workspace', '.env.local'),
          optional: true,
          certainty: 'inferred',
        },
      ]);

      expect(inspected[1].profile?.cwdCertainty).toBe('unknown');
      expect(inspected[1].profile?.nodeEnvFiles?.[0].resolvedPath).toBeNull();
      expect(inspected[1].profile?.nodeEnvFiles?.[0].certainty).toBe('unknown');
    });
  });
});
