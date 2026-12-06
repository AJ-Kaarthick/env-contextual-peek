import * as path from 'path';
import { EnvironmentContext } from '../types';
import { inspectPackageScripts } from './configInspector';

export interface PackageJsonSummary {
  name?: string;
  main?: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
  workspaces?: unknown;
}

export interface ProjectPromotionInput {
  dirPath: string;
  isWorkspaceRoot: boolean;
  packageJson?: PackageJsonSummary;
  hasViteConfig: boolean;
  hasNextConfig: boolean;
  hasLocalEnvFiles: boolean;
  hasDotenvEntryLoader?: boolean;
  isManuallyPromoted?: boolean;
}

export function parsePackageJsonSummary(rawJson: string): PackageJsonSummary | undefined {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') {
      return undefined;
    }
    const deps =
      parsed.dependencies && typeof parsed.dependencies === 'object'
        ? (parsed.dependencies as Record<string, string>)
        : {};
    const devDeps =
      parsed.devDependencies && typeof parsed.devDependencies === 'object'
        ? (parsed.devDependencies as Record<string, string>)
        : {};
    const scripts =
      parsed.scripts && typeof parsed.scripts === 'object'
        ? (parsed.scripts as Record<string, string>)
        : {};
    return {
      name: typeof parsed.name === 'string' ? parsed.name : undefined,
      main: typeof parsed.main === 'string' ? parsed.main : undefined,
      dependencies: deps,
      devDependencies: devDeps,
      scripts,
      workspaces: parsed.workspaces,
    };
  } catch {
    return undefined;
  }
}

export function hasPackageDependency(pkg: PackageJsonSummary | undefined, depName: string): boolean {
  if (!pkg) {
    return false;
  }
  return Boolean(pkg.dependencies[depName] || pkg.devDependencies[depName]);
}

/**
 * Determines whether a candidate directory should be promoted into an independent
 * EnvironmentContext. Prevents shared libraries (e.g. packages/shared) without
 * frameworks, loaders, or .env* files from creating false project boundaries.
 */
export function shouldPromoteProjectDirectory(input: ProjectPromotionInput): boolean {
  if (input.isManuallyPromoted) {
    return true;
  }

  if (input.isWorkspaceRoot) {
    return Boolean(
      input.packageJson ||
        input.hasViteConfig ||
        input.hasNextConfig ||
        input.hasLocalEnvFiles
    );
  }

  if (input.hasViteConfig || input.hasNextConfig || input.hasLocalEnvFiles) {
    return true;
  }

  const pkg = input.packageJson;
  if (!pkg) {
    return false;
  }

  const hasViteDep = hasPackageDependency(pkg, 'vite');
  const hasNextDep = hasPackageDependency(pkg, 'next');
  if (hasViteDep || hasNextDep) {
    return true;
  }

  const inspectedScripts = inspectPackageScripts(
    pkg.scripts,
    input.dirPath,
    hasNextDep,
    hasViteDep
  );
  if (inspectedScripts.some((s) => s.profile !== undefined)) {
    return true;
  }

  if (hasPackageDependency(pkg, 'dotenv') && input.hasDotenvEntryLoader) {
    return true;
  }

  return false;
}

/**
 * Checks if `targetPath` is equal to or nested inside `ancestorDir`.
 */
export function isPathInside(ancestorDir: string, targetPath: string): boolean {
  const rel = path.relative(ancestorDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Maps a source or env file path to its nearest enclosing promoted EnvironmentContext.
 * Checks `packageRoot` (and `viteRoot` when Vite points outside `packageRoot` within the workspace).
 */
export function findNearestProjectForPath(
  filePath: string,
  contexts: EnvironmentContext[]
): EnvironmentContext | undefined {
  let bestContext: EnvironmentContext | undefined;
  let bestDepth = -1;

  for (const ctx of contexts) {
    const matchesPackageRoot = isPathInside(ctx.packageRoot, filePath);
    const matchesViteRoot = ctx.viteRoot ? isPathInside(ctx.viteRoot, filePath) : false;

    if (!matchesPackageRoot && !matchesViteRoot) {
      continue;
    }

    const candidateLen = Math.max(
      matchesPackageRoot ? ctx.packageRoot.length : -1,
      matchesViteRoot && ctx.viteRoot ? ctx.viteRoot.length : -1
    );

    if (candidateLen > bestDepth) {
      bestDepth = candidateLen;
      bestContext = ctx;
    }
  }

  return bestContext;
}
