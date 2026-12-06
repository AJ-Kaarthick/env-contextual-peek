import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as vscode from 'vscode';
import { EnvCache } from '../src/env/envCache';
import * as scanner from '../src/env/envScanner';
import { isExcludedPath, scanWorkspaceProjects } from '../src/env/envScanner';
import { resolveEnvVariableForContext } from '../src/env/envResolver';

describe('monorepoIsolation & concurrency-safe EnvCache', () => {
  const originalFolders = vscode.workspace.workspaceFolders;
  const originalFindFiles = vscode.workspace.findFiles;
  const originalFsStat = vscode.workspace.fs.stat;
  const originalFsReadFile = vscode.workspace.fs.readFile;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    (vscode.workspace as any).workspaceFolders = originalFolders;
    vscode.workspace.findFiles = originalFindFiles;
    vscode.workspace.fs.stat = originalFsStat;
    vscode.workspace.fs.readFile = originalFsReadFile;
  });

  it('isolates monorepo apps (apps/web, apps/api) and avoids promoting packages/shared', async () => {
    const vfs: Record<string, string> = {
      '/repo/package.json': JSON.stringify({
        name: 'monorepo',
        private: true,
        workspaces: ['apps/*', 'packages/*'],
      }),
      '/repo/apps/web/package.json': JSON.stringify({
        name: '@repo/web',
        dependencies: { vite: '^5.0.0' },
        scripts: { dev: 'vite' },
      }),
      '/repo/apps/web/.env.development': 'WEB_API=https://web.local\nSHARED_KEY=from_web',
      '/repo/apps/api/package.json': JSON.stringify({
        name: '@repo/api',
        scripts: { start: 'node --env-file=.env server.js' },
      }),
      '/repo/apps/api/.env': 'DB_URL=postgres://api-db\nSHARED_KEY=from_api',
      '/repo/packages/shared/package.json': JSON.stringify({
        name: '@repo/shared',
        scripts: { build: 'tsc' },
      }),
    };

    (vscode.workspace as any).workspaceFolders = [
      { uri: vscode.Uri.file('/repo'), name: 'repo', index: 0 },
    ];

    vscode.workspace.findFiles = async (include: any) => {
      const pattern = String(include);
      const keys = Object.keys(vfs);
      if (pattern.includes('.env')) {
        return keys.filter((k) => k.includes('/.env')).map((k) => vscode.Uri.file(k));
      }
      if (pattern.includes('package.json')) {
        return keys.filter((k) => k.endsWith('/package.json')).map((k) => vscode.Uri.file(k));
      }
      return [];
    };

    vscode.workspace.fs.stat = async () => ({ mtime: 1000, size: 100 }) as any;
    vscode.workspace.fs.readFile = async (uri: any) => {
      const content = vfs[uri.fsPath];
      if (content === undefined) throw new Error('ENOENT');
      return new TextEncoder().encode(content);
    };

    const cache = new EnvCache();
    const projects = await cache.getProjects();

    // Root + apps/web + apps/api promoted; packages/shared NOT promoted!
    const projectIds = projects.map((p) => p.context.packageRoot);
    expect(projectIds).toContain('/repo');
    expect(projectIds).toContain('/repo/apps/web');
    expect(projectIds).toContain('/repo/apps/api');
    expect(projectIds).not.toContain('/repo/packages/shared');

    // apps/api file resolves to apps/api and NEVER sees WEB_API or from_web!
    const apiEntry = await cache.getProjectForDocument('/repo/apps/api/src/index.ts');
    expect(apiEntry?.context.packageRoot).toBe('/repo/apps/api');
    expect(
      resolveEnvVariableForContext('SHARED_KEY', apiEntry!.context, apiEntry!.envFiles, true)
        .displayValue
    ).toBe('from_api');
    expect(
      resolveEnvVariableForContext('WEB_API', apiEntry!.context, apiEntry!.envFiles, true).status
    ).toBe('not_configured');

    // apps/web file resolves to apps/web and NEVER sees DB_URL or from_api!
    const webEntry = await cache.getProjectForDocument('/repo/apps/web/src/App.tsx');
    expect(webEntry?.context.packageRoot).toBe('/repo/apps/web');
    expect(
      resolveEnvVariableForContext('SHARED_KEY', webEntry!.context, webEntry!.envFiles, true)
        .displayValue
    ).toBe('from_web');
    expect(
      resolveEnvVariableForContext('DB_URL', webEntry!.context, webEntry!.envFiles, true).status
    ).toBe('not_configured');

    // packages/shared maps to /repo (generic root with no loader) and does NOT steal from sibling apps
    const sharedEntry = await cache.getProjectForDocument('/repo/packages/shared/src/util.ts');
    expect(sharedEntry?.context.packageRoot).toBe('/repo');
    expect(sharedEntry?.context.resolutionReadiness).toBe('unresolved_no_loader');
  });

  it('isolates multi-root workspaces cleanly', async () => {
    const vfs: Record<string, string> = {
      '/ws-a/package.json': JSON.stringify({ name: 'a', scripts: { dev: 'vite' } }),
      '/ws-a/.env': 'TOKEN=token_a',
      '/ws-b/package.json': JSON.stringify({ name: 'b', scripts: { start: 'node --env-file=.env app.js' } }),
      '/ws-b/.env': 'TOKEN=token_b',
    };
    (vscode.workspace as any).workspaceFolders = [
      { uri: vscode.Uri.file('/ws-a'), name: 'ws-a', index: 0 },
      { uri: vscode.Uri.file('/ws-b'), name: 'ws-b', index: 1 },
    ];
    vscode.workspace.findFiles = async (include: any) => {
      const pattern = String(include);
      const keys = Object.keys(vfs);
      if (pattern.includes('.env')) return keys.filter((k) => k.endsWith('.env')).map((k) => vscode.Uri.file(k));
      if (pattern.includes('package.json')) return keys.filter((k) => k.endsWith('package.json')).map((k) => vscode.Uri.file(k));
      return [];
    };
    vscode.workspace.fs.readFile = async (uri: any) => new TextEncoder().encode(vfs[uri.fsPath] ?? '');
    vscode.workspace.fs.stat = async () => ({ mtime: 1000, size: 100 }) as any;

    const result = await scanWorkspaceProjects();
    expect(result.projects).toHaveLength(2);
    const projA = result.projects.find((p) => p.context.packageRoot === '/ws-a')!;
    const projB = result.projects.find((p) => p.context.packageRoot === '/ws-b')!;
    expect(resolveEnvVariableForContext('TOKEN', projA.context, projA.envFiles, true).displayValue).toBe('token_a');
    expect(resolveEnvVariableForContext('TOKEN', projB.context, projB.envFiles, true).displayValue).toBe('token_b');
  });

  it('prevents concurrent callers from seeing empty/partial state while refresh is in flight', async () => {
    let resolveScan!: (val: any) => void;
    const delayedScan = new Promise<any>((resolve) => {
      resolveScan = resolve;
    });

    vi.spyOn(scanner, 'scanWorkspaceProjects').mockReturnValue(delayedScan);

    const cache = new EnvCache();
    // Kick off background refresh (simulating activate() without await)
    const refreshPromise = cache.refresh();
    // Concurrent reader calls getProjects() while scan is still pending
    const readerPromise = cache.getProjects();

    // Finish scan later
    resolveScan({
      projects: [
        {
          context: {
            projectId: '/workspace',
            workspaceRoot: '/workspace',
            packageRoot: '/workspace',
            projectName: 'app',
            framework: 'node',
            resolutionReadiness: 'ready',
            viteRoot: null,
            viteRootCertainty: 'unknown',
            mode: null,
            modeCertainty: 'unknown',
            runProfiles: [],
            contextSource: 'script_inferred',
            detectionNotes: [],
            envDir: '/workspace',
            envDirCertainty: 'confirmed',
            envPrefix: { prefixes: ['VITE_'], certainty: 'inferred', isInvalidEmpty: false, source: 'default' },
          },
          envFiles: [],
        },
      ],
      allEnvFiles: [],
    });

    const [_, projects] = await Promise.all([refreshPromise, readerPromise]);
    expect(projects).toHaveLength(1);
    expect(projects[0].context.projectId).toBe('/workspace');
  });

  it('ignores excluded directories during path checks and watcher events', async () => {
    expect(isExcludedPath('/workspace/node_modules/pkg/.env')).toBe(true);
    expect(isExcludedPath('/workspace/.next/.env')).toBe(true);
    expect(isExcludedPath('/workspace/dist/.env')).toBe(true);
    expect(isExcludedPath('/workspace/apps/web/.env.local')).toBe(false);

    const cache = new EnvCache();
    vi.spyOn(scanner, 'scanWorkspaceProjects').mockResolvedValue({ projects: [], allEnvFiles: [] });
    vi.spyOn(scanner, 'scanWorkspaceEnvFiles').mockResolvedValue([]);
    await cache.refresh();

    const parseSpy = vi.spyOn(scanner, 'parseEnvFileUri');
    await cache.handleFileChange(vscode.Uri.file('/workspace/node_modules/foo/.env') as any);
    expect(parseSpy).not.toHaveBeenCalled();
  });

  it('persists manual project overrides via workspaceState across refreshes', async () => {
    const storage = new Map<string, any>();
    const memento = {
      get: <T>(key: string, def: T) => (storage.has(key) ? storage.get(key) : def),
      update: async (key: string, val: any) => {
        storage.set(key, val);
      },
    } as unknown as vscode.Memento;

    (vscode.workspace as any).workspaceFolders = [
      { uri: vscode.Uri.file('/workspace'), name: 'workspace', index: 0 },
    ];
    vscode.workspace.findFiles = async (include: any) => {
      if (String(include).includes('package.json')) return [vscode.Uri.file('/workspace/package.json')];
      if (String(include).includes('.env')) return [vscode.Uri.file('/workspace/.env')];
      return [];
    };
    vscode.workspace.fs.readFile = async (uri: any) => {
      if (uri.fsPath === '/workspace/package.json') {
        return new TextEncoder().encode(JSON.stringify({ name: 'plain', scripts: { start: 'node index.js' } }));
      }
      return new TextEncoder().encode('FOO=bar');
    };
    vscode.workspace.fs.stat = async () => ({ mtime: 1000, size: 10 }) as any;

    const cache = new EnvCache(memento);
    let proj = await cache.getProjectForDocument('/workspace/index.js');
    expect(proj?.context.resolutionReadiness).toBe('unresolved_no_loader');

    await cache.setProjectOverride('/workspace', { assumedConvention: true });
    proj = await cache.getProjectForDocument('/workspace/index.js');
    expect(proj?.context.contextSource).toBe('manual_assumed_convention');
    expect(proj?.context.resolutionReadiness).toBe('ready');
  });
});
