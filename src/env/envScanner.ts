import * as vscode from 'vscode';
import * as path from 'path';
import {
  DotenvConfigSpec,
  EnvironmentContext,
  EnvFile,
  NextEnvLoaderSpec,
} from '../types';
import { parseEnvContentDetailed } from './envParser';
import { getFilePrecedenceTier } from './envResolver';
import { isConventionalTemplateFile } from './envClassifier';
import {
  inspectDotenvSourceContent,
  inspectNextConfigContent,
  inspectNextEnvLoaderContent,
  inspectPackageScripts,
  inspectTestRunnerConfigContent,
  inspectViteConfigContent,
  NextConfigInspection,
  TestRunnerConfigInspection,
  ViteConfigInspection,
} from '../context/configInspector';
import {
  findNearestProjectForPath,
  hasPackageDependency,
  isPathInside,
  PackageJsonSummary,
  parsePackageJsonSummary,
  shouldPromoteProjectDirectory,
} from '../context/projectDetector';
import { buildEnvironmentContext, PersistedProjectOverride } from '../context/contextManager';

export const ENV_GLOB_INCLUDE = '**/.env*';
export const ENV_GLOB_EXCLUDE =
  '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/coverage/**,**/.next/**,**/.nuxt/**,**/.cache/**,**/.turbo/**,**/out/**}';

export const EXCLUDED_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.cache',
  '.turbo',
  'out',
  '.vercel',
  '.svelte-kit',
]);

export interface ScannedProjectEntry {
  context: EnvironmentContext;
  envFiles: EnvFile[];
}

export interface WorkspaceScanResult {
  projects: ScannedProjectEntry[];
  allEnvFiles: EnvFile[];
}

/**
 * Checks whether a path resides inside an excluded dependency or generated output directory.
 */
export function isExcludedPath(fsPath: string): boolean {
  const segments = fsPath.split(/[\\/]+/);
  return segments.some((seg) => EXCLUDED_DIR_NAMES.has(seg));
}

async function readTextFileSafe(uri: vscode.Uri): Promise<string | null> {
  try {
    const rawBytes = await vscode.workspace.fs.readFile(uri);
    return new TextDecoder('utf-8').decode(rawBytes);
  } catch {
    return null;
  }
}

/**
 * Reads an environment file, preferring an open dirty TextDocument buffer if present
 * so refreshes never overwrite unsaved editor edits with stale disk bytes.
 */
async function readEnvContentWithOpenBuffer(uri: vscode.Uri): Promise<{ content: string; mtime: number } | null> {
  const normPath = path.normalize(uri.fsPath);
  const openDocs = Array.isArray(vscode.workspace.textDocuments)
    ? vscode.workspace.textDocuments
    : [];
  const openDoc = openDocs.find(
    (d) => d.uri?.scheme === 'file' && path.normalize(d.uri.fsPath) === normPath && d.isDirty
  );

  if (openDoc) {
    let mtime = Date.now();
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      mtime = stat.mtime;
    } catch {
      // Unsaved new file may not exist on disk yet
    }
    return { content: openDoc.getText(), mtime };
  }

  try {
    const stat = await vscode.workspace.fs.stat(uri);
    const content = await readTextFileSafe(uri);
    if (content === null) {
      return null;
    }
    return { content, mtime: stat.mtime };
  } catch {
    return null;
  }
}

/**
 * Builds an EnvFile from raw text content without executing shell syntax.
 */
export function buildEnvFileFromContent(
  uri: vscode.Uri,
  content: string,
  mtime: number
): EnvFile {
  const filePath = path.normalize(uri.fsPath);
  const fileName = path.basename(filePath);
  const relativePath = vscode.workspace.asRelativePath(uri, false);
  const tier = getFilePrecedenceTier(fileName);

  const parsed = parseEnvContentDetailed(content, {
    filePath,
    fileName,
    relativePath,
    tier,
  });

  return {
    filePath,
    fileName,
    relativePath,
    tier,
    mtime,
    isConventionalTemplate: isConventionalTemplateFile(fileName),
    variables: parsed.variables,
    duplicates: parsed.duplicates,
    allOccurrences: parsed.allOccurrences,
  };
}

/**
 * Reads and parses a single .env* file URI into an EnvFile object.
 */
export async function parseEnvFileUri(uri: vscode.Uri): Promise<EnvFile | null> {
  if (isExcludedPath(uri.fsPath)) {
    return null;
  }
  const loaded = await readEnvContentWithOpenBuffer(uri);
  if (!loaded) {
    return null;
  }
  return buildEnvFileFromContent(uri, loaded.content, loaded.mtime);
}

/**
 * Legacy helper kept for compatibility; returns all discovered non-excluded .env* files.
 */
export async function scanWorkspaceEnvFiles(): Promise<EnvFile[]> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length === 0) {
    return [];
  }

  const uris = await vscode.workspace.findFiles(ENV_GLOB_INCLUDE, ENV_GLOB_EXCLUDE);
  const envFiles: EnvFile[] = [];

  for (const uri of uris) {
    const envFile = await parseEnvFileUri(uri);
    if (envFile) {
      envFiles.push(envFile);
    }
  }

  return envFiles;
}

/**
 * Discovers promoted projects, inspects static framework/loader configs,
 * and associates .env* files strictly to their owning project.
 */
export async function scanWorkspaceProjects(
  overrides: Record<string, PersistedProjectOverride> = {}
): Promise<WorkspaceScanResult> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length === 0) {
    return { projects: [], allEnvFiles: [] };
  }

  const [envUris, pkgUris, viteCfgUris, nextCfgUris, testCfgUris] = await Promise.all([
    vscode.workspace.findFiles(ENV_GLOB_INCLUDE, ENV_GLOB_EXCLUDE),
    vscode.workspace.findFiles('**/package.json', ENV_GLOB_EXCLUDE),
    vscode.workspace.findFiles('**/vite.config.{js,ts,mjs,mts,cjs,cts}', ENV_GLOB_EXCLUDE),
    vscode.workspace.findFiles('**/next.config.{js,mjs,ts,cjs}', ENV_GLOB_EXCLUDE),
    vscode.workspace.findFiles('**/{jest,vitest}.config.{js,ts,mjs,mts,cjs}', ENV_GLOB_EXCLUDE),
  ]);

  const allEnvFiles: EnvFile[] = [];
  for (const uri of envUris) {
    const parsed = await parseEnvFileUri(uri);
    if (parsed) {
      allEnvFiles.push(parsed);
    }
  }

  const pkgByDir = new Map<string, PackageJsonSummary>();
  for (const uri of pkgUris) {
    if (isExcludedPath(uri.fsPath)) continue;
    const raw = await readTextFileSafe(uri);
    if (!raw) continue;
    const summary = parsePackageJsonSummary(raw);
    if (summary) {
      pkgByDir.set(path.normalize(path.dirname(uri.fsPath)), summary);
    }
  }

  const viteCfgByDir = new Map<string, ViteConfigInspection>();
  for (const uri of viteCfgUris) {
    if (isExcludedPath(uri.fsPath)) continue;
    const raw = await readTextFileSafe(uri);
    if (raw !== null) {
      viteCfgByDir.set(path.normalize(path.dirname(uri.fsPath)), inspectViteConfigContent(raw));
    }
  }

  const nextCfgByDir = new Map<string, NextConfigInspection>();
  for (const uri of nextCfgUris) {
    if (isExcludedPath(uri.fsPath)) continue;
    const raw = await readTextFileSafe(uri);
    if (raw !== null) {
      nextCfgByDir.set(path.normalize(path.dirname(uri.fsPath)), inspectNextConfigContent(raw));
    }
  }

  const testCfgByDir = new Map<string, TestRunnerConfigInspection>();
  for (const uri of testCfgUris) {
    if (isExcludedPath(uri.fsPath)) continue;
    const raw = await readTextFileSafe(uri);
    if (raw !== null) {
      testCfgByDir.set(path.normalize(path.dirname(uri.fsPath)), inspectTestRunnerConfigContent(raw));
    }
  }

  const envDirsWithFiles = new Set<string>();
  for (const envFile of allEnvFiles) {
    envDirsWithFiles.add(path.normalize(path.dirname(envFile.filePath)));
  }

  // Collect candidate directories inside each workspace folder
  const candidateDirsByWorkspace = new Map<string, Set<string>>();
  for (const folder of workspaceFolders) {
    const rootNorm = path.normalize(folder.uri.fsPath);
    candidateDirsByWorkspace.set(rootNorm, new Set([rootNorm]));
  }

  const assignDirToWorkspace = (dirPath: string) => {
    for (const folder of workspaceFolders) {
      const wsRoot = path.normalize(folder.uri.fsPath);
      if (isPathInside(wsRoot, dirPath)) {
        candidateDirsByWorkspace.get(wsRoot)?.add(dirPath);
        return;
      }
    }
  };

  for (const d of pkgByDir.keys()) assignDirToWorkspace(d);
  for (const d of viteCfgByDir.keys()) assignDirToWorkspace(d);
  for (const d of nextCfgByDir.keys()) assignDirToWorkspace(d);
  for (const d of envDirsWithFiles) assignDirToWorkspace(d);

  const promotedContexts: EnvironmentContext[] = [];

  for (const [wsRoot, dirs] of candidateDirsByWorkspace.entries()) {
    const sortedDirs = Array.from(dirs).sort((a, b) => a.length - b.length);

    for (const dir of sortedDirs) {
      const isWorkspaceRoot = dir === wsRoot;
      const pkg = pkgByDir.get(dir);
      const viteCfg = viteCfgByDir.get(dir);
      const nextCfg = nextCfgByDir.get(dir);
      const testCfg = testCfgByDir.get(dir);
      const hasLocalEnvFiles = envDirsWithFiles.has(dir);
      const override = overrides[dir];

      // Inspect entry files for dotenv and test setups for @next/env
      const entryDotenvSpecs: DotenvConfigSpec[] = [];
      const nextEnvLoaders: NextEnvLoaderSpec[] = [];
      const hasNext = Boolean(hasPackageDependency(pkg, 'next') || nextCfg);
      const hasVite = Boolean(hasPackageDependency(pkg, 'vite') || viteCfg);

      const inspectedScripts = inspectPackageScripts(pkg?.scripts, dir, hasNext, hasVite);
      const checkedFiles = new Set<string>();

      for (const s of inspectedScripts) {
        if (s.entryFile && !checkedFiles.has(s.entryFile)) {
          checkedFiles.add(s.entryFile);
          const raw = await readTextFileSafe(vscode.Uri.file(s.entryFile));
          if (raw !== null) {
            const d = inspectDotenvSourceContent(raw, s.entryFile, dir, 'entry_script');
            if (d) entryDotenvSpecs.push(d);
            const nl = inspectNextEnvLoaderContent(raw, s.entryFile, dir, 'entry_script');
            if (nl) nextEnvLoaders.push(nl);
          }
        }
      }

      if (pkg?.main) {
        const mainPath = path.resolve(dir, pkg.main);
        if (!checkedFiles.has(mainPath)) {
          checkedFiles.add(mainPath);
          const raw = await readTextFileSafe(vscode.Uri.file(mainPath));
          if (raw !== null) {
            const d = inspectDotenvSourceContent(raw, mainPath, dir, 'package_main');
            if (d) entryDotenvSpecs.push(d);
          }
        }
      }

      if (testCfg) {
        const hasScriptTestEnv = inspectedScripts.some((s) => s.inlineNodeEnv === 'test');
        const setupReachability =
          testCfg.setsNodeEnvTest || hasScriptTestEnv ? 'test_setup' : 'candidate_only';
        for (const relSetup of testCfg.setupFiles) {
          const setupPath = path.isAbsolute(relSetup)
            ? path.normalize(relSetup)
            : path.resolve(dir, relSetup);
          if (!checkedFiles.has(setupPath)) {
            checkedFiles.add(setupPath);
            const raw = await readTextFileSafe(vscode.Uri.file(setupPath));
            if (raw !== null) {
              const nl = inspectNextEnvLoaderContent(raw, setupPath, dir, setupReachability);
              if (nl) nextEnvLoaders.push(nl);
            }
          }
        }
      }

      const promoted = shouldPromoteProjectDirectory({
        dirPath: dir,
        isWorkspaceRoot,
        packageJson: pkg,
        hasViteConfig: Boolean(viteCfg),
        hasNextConfig: Boolean(nextCfg),
        hasLocalEnvFiles,
        hasDotenvEntryLoader: entryDotenvSpecs.length > 0,
        isManuallyPromoted: override?.promoted,
      });

      if (!promoted) {
        continue;
      }

      const ctx = buildEnvironmentContext({
        workspaceRoot: wsRoot,
        packageRoot: dir,
        packageJson: pkg,
        viteConfig: viteCfg,
        hasViteConfigFile: Boolean(viteCfg),
        nextConfig: nextCfg,
        hasNextConfigFile: Boolean(nextCfg),
        testRunnerConfig: testCfg,
        entryDotenvSpecs,
        nextEnvLoaders,
        override,
      });

      promotedContexts.push(ctx);
    }
  }

  // Associate each discovered EnvFile strictly to its owning project
  const filesByProject = new Map<string, EnvFile[]>();
  for (const ctx of promotedContexts) {
    filesByProject.set(ctx.projectId, []);
  }

  for (const envFile of allEnvFiles) {
    // Direct match on Vite envDir or Next.js @next/env projectDir takes priority
    let owner: EnvironmentContext | undefined;
    for (const ctx of promotedContexts) {
      if (ctx.envDir && path.normalize(path.dirname(envFile.filePath)) === path.normalize(ctx.envDir)) {
        owner = ctx;
        break;
      }
    }
    if (!owner) {
      owner = findNearestProjectForPath(envFile.filePath, promotedContexts);
    }
    if (owner) {
      envFile.projectRoot = owner.packageRoot;
      filesByProject.get(owner.projectId)?.push(envFile);
    }
  }

  const projects: ScannedProjectEntry[] = promotedContexts.map((context) => ({
    context,
    envFiles: filesByProject.get(context.projectId) ?? [],
  }));

  return { projects, allEnvFiles };
}
