import { describe, it, expect } from 'vitest';
import {
  shouldPromoteProjectDirectory,
  findNearestProjectForPath,
  parsePackageJsonSummary,
} from '../src/context/projectDetector';
import { EnvironmentContext } from '../src/types';

describe('projectDetector', () => {
  it('avoids false project boundaries for plain shared libraries in monorepos', () => {
    // Root monorepo orchestrator
    expect(
      shouldPromoteProjectDirectory({
        dirPath: '/workspace',
        isWorkspaceRoot: true,
        packageJson: parsePackageJsonSummary(
          JSON.stringify({ name: 'monorepo', private: true, workspaces: ['apps/*', 'packages/*'] })
        ),
        hasViteConfig: false,
        hasNextConfig: false,
        hasLocalEnvFiles: false,
      })
    ).toBe(true);

    // apps/web with Vite
    expect(
      shouldPromoteProjectDirectory({
        dirPath: '/workspace/apps/web',
        isWorkspaceRoot: false,
        packageJson: parsePackageJsonSummary(
          JSON.stringify({ name: '@repo/web', dependencies: { vite: '^5.0.0' } })
        ),
        hasViteConfig: true,
        hasNextConfig: false,
        hasLocalEnvFiles: false,
      })
    ).toBe(true);

    // apps/api with Node --env-file script
    expect(
      shouldPromoteProjectDirectory({
        dirPath: '/workspace/apps/api',
        isWorkspaceRoot: false,
        packageJson: parsePackageJsonSummary(
          JSON.stringify({ name: '@repo/api', scripts: { start: 'node --env-file=.env server.js' } })
        ),
        hasViteConfig: false,
        hasNextConfig: false,
        hasLocalEnvFiles: false,
      })
    ).toBe(true);

    // packages/shared: plain TS library with no framework, no env loader scripts, and no .env* files
    expect(
      shouldPromoteProjectDirectory({
        dirPath: '/workspace/packages/shared',
        isWorkspaceRoot: false,
        packageJson: parsePackageJsonSummary(
          JSON.stringify({ name: '@repo/shared', scripts: { build: 'tsc' } })
        ),
        hasViteConfig: false,
        hasNextConfig: false,
        hasLocalEnvFiles: false,
      })
    ).toBe(false);
  });

  it('maps documents to the nearest enclosing promoted project without sibling leakage', () => {
    const makeCtx = (packageRoot: string, viteRoot: string | null = packageRoot): EnvironmentContext => ({
      projectId: packageRoot,
      workspaceRoot: '/workspace',
      packageRoot,
      projectName: packageRoot,
      framework: 'generic',
      resolutionReadiness: 'unresolved_no_loader',
      viteRoot,
      viteRootCertainty: 'confirmed',
      mode: null,
      modeCertainty: 'unknown',
      runProfiles: [],
      contextSource: 'unknown',
      detectionNotes: [],
      envDir: packageRoot,
      envDirCertainty: 'confirmed',
      envPrefix: { prefixes: ['VITE_'], certainty: 'confirmed', isInvalidEmpty: false, source: 'default' },
    });

    const rootCtx = makeCtx('/workspace');
    const webCtx = makeCtx('/workspace/apps/web');
    const apiCtx = makeCtx('/workspace/apps/api');

    const contexts = [rootCtx, webCtx, apiCtx];

    expect(findNearestProjectForPath('/workspace/apps/web/src/App.tsx', contexts)?.packageRoot).toBe(
      '/workspace/apps/web'
    );
    expect(findNearestProjectForPath('/workspace/apps/api/src/index.ts', contexts)?.packageRoot).toBe(
      '/workspace/apps/api'
    );
    // packages/shared was not promoted, so it maps to the workspace root rather than sibling apps
    expect(findNearestProjectForPath('/workspace/packages/shared/src/utils.ts', contexts)?.packageRoot).toBe(
      '/workspace'
    );
  });
});
