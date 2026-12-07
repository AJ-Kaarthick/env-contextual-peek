import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as path from 'path';
import * as vscode from 'vscode';
import { EnvCache } from '../src/env/envCache';
import * as contractAuditor from '../src/audit/contractAuditor';
import { ContractAuditManager } from '../src/audit/contractAuditManager';
import { insertTemplatePlaceholder } from '../src/providers/envCodeActionProvider';
import { runContractAudit } from '../src/commands/runContractAudit';
import { buildEnvFileFromContent } from '../src/env/envScanner';
import { EnvironmentContext } from '../src/types';

const SOURCE_EXTS = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts']);

interface VfsEntry {
  content: string;
  mtime: number;
}

function createMemoryMemento(): vscode.Memento {
  const store = new Map<string, any>();
  return {
    keys: () => Array.from(store.keys()),
    get: <T>(key: string, defaultValue?: T): T =>
      store.has(key) ? store.get(key) : (defaultValue as T),
    update: async (key: string, value: any) => {
      store.set(key, value);
    },
  } as unknown as vscode.Memento;
}

function createTextDocumentMock(
  fsPath: string,
  getContent: () => string,
  setContent: (next: string) => void,
  options: { isDirty?: boolean; languageId?: string } = {}
): vscode.TextDocument & { __setDirty: (d: boolean) => void; __setContent: (s: string) => void } {
  let isDirty = options.isDirty ?? false;
  const uri = vscode.Uri.file(fsPath);
  const ext = path.extname(fsPath).toLowerCase();
  const languageId =
    options.languageId ??
    (ext === '.tsx'
      ? 'typescriptreact'
      : ext === '.ts' || ext === '.mts' || ext === '.cts'
      ? 'typescript'
      : ext === '.jsx'
      ? 'javascriptreact'
      : ext === '.js' || ext === '.mjs' || ext === '.cjs'
      ? 'javascript'
      : 'dotenv');

  return {
    uri,
    fileName: fsPath,
    languageId,
    get isDirty() {
      return isDirty;
    },
    __setDirty(d: boolean) {
      isDirty = d;
    },
    __setContent(next: string) {
      setContent(next);
    },
    get lineCount() {
      return getContent().split('\n').length;
    },
    getText: () => getContent(),
    lineAt: (line: number) => {
      const lines = getContent().split('\n');
      const text = lines[line] ?? '';
      return { text, lineNumber: line } as any;
    },
  } as any;
}

function setupVfsHarness(initialFiles: Record<string, string>, workspaceRoots = ['/ws']) {
  const vfs = new Map<string, VfsEntry>();
  for (const [k, v] of Object.entries(initialFiles)) {
    vfs.set(path.normalize(k), { content: v, mtime: 1000 });
  }

  const openBuffers = new Map<
    string,
    { content: string; isDirty: boolean; doc: ReturnType<typeof createTextDocumentMock> }
  >();

  const watcherListeners = {
    sourceCreate: new Set<(u: vscode.Uri) => void>(),
    sourceChange: new Set<(u: vscode.Uri) => void>(),
    sourceDelete: new Set<(u: vscode.Uri) => void>(),
    envCreate: new Set<(u: vscode.Uri) => void>(),
    envChange: new Set<(u: vscode.Uri) => void>(),
    envDelete: new Set<(u: vscode.Uri) => void>(),
    cfgCreate: new Set<(u: vscode.Uri) => void>(),
    cfgChange: new Set<(u: vscode.Uri) => void>(),
    cfgDelete: new Set<(u: vscode.Uri) => void>(),
  };

  let applyEditShouldFail = false;
  let emitChangeEventOnApplyEdit = true;

  const syncTextDocumentsArray = () => {
    (vscode.workspace as any).textDocuments = Array.from(openBuffers.values()).map((b) => b.doc);
  };

  const openOrGetDoc = (fsPath: string, languageId?: string) => {
    const norm = path.normalize(fsPath);
    const existing = openBuffers.get(norm);
    if (existing) {
      return existing.doc;
    }
    const disk = vfs.get(norm)?.content ?? '';
    const state = {
      content: disk,
      isDirty: false,
      doc: undefined as any,
    };
    state.doc = createTextDocumentMock(
      norm,
      () => state.content,
      (next) => {
        state.content = next;
      },
      { isDirty: false, languageId }
    );
    openBuffers.set(norm, state);
    syncTextDocumentsArray();
    return state.doc;
  };

  (vscode.workspace as any).workspaceFolders = workspaceRoots.map((r, i) => ({
    uri: vscode.Uri.file(r),
    name: path.basename(r),
    index: i,
  }));

  syncTextDocumentsArray();

  vscode.workspace.findFiles = async (include: any, _exclude?: any, maxResults?: number) => {
    const allPaths = Array.from(vfs.keys()).filter(
      (p) => !p.includes('/node_modules/') && !p.includes('/dist/') && !p.includes('/.git/')
    );

    let matched: string[] = [];
    if (include && typeof include === 'object' && 'base' in include) {
      const baseDir = path.normalize(
        typeof include.base === 'string' ? include.base : include.base.fsPath
      );
      matched = allPaths.filter((p) => {
        const rel = path.relative(baseDir, p);
        const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
        return inside && SOURCE_EXTS.has(path.extname(p).toLowerCase());
      });
    } else {
      const pat = String(include);
      if (pat.includes('.env')) {
        matched = allPaths.filter((p) => path.basename(p).startsWith('.env'));
      } else if (pat.includes('package.json')) {
        matched = allPaths.filter((p) => path.basename(p) === 'package.json');
      } else if (pat.includes('vite.config')) {
        matched = allPaths.filter((p) => /^vite\.config\./.test(path.basename(p)));
      } else if (pat.includes('next.config')) {
        matched = allPaths.filter((p) => /^next\.config\./.test(path.basename(p)));
      } else if (pat.includes('jest')) {
        matched = allPaths.filter((p) => /^(jest|vitest)\.config\./.test(path.basename(p)));
      }
    }

    const sliced = typeof maxResults === 'number' ? matched.slice(0, maxResults) : matched;
    return sliced.map((p) => vscode.Uri.file(p));
  };

  vscode.workspace.fs.stat = async (uri: vscode.Uri) => {
    const entry = vfs.get(path.normalize(uri.fsPath));
    if (!entry) {
      throw new Error(`ENOENT: ${uri.fsPath}`);
    }
    return { mtime: entry.mtime, size: Buffer.byteLength(entry.content, 'utf8') } as any;
  };

  vscode.workspace.fs.readFile = async (uri: vscode.Uri) => {
    const entry = vfs.get(path.normalize(uri.fsPath));
    if (!entry) {
      throw new Error(`ENOENT: ${uri.fsPath}`);
    }
    return new TextEncoder().encode(entry.content);
  };

  (vscode.workspace as any).createFileSystemWatcher = (globPattern: string) => {
    const pat = String(globPattern);
    const isEnv = pat.includes('.env');
    const isCfg = pat.includes('package.json');
    return {
      onDidCreate: (cb: any, thisArgs?: any) => {
        const fn = thisArgs ? cb.bind(thisArgs) : cb;
        const set = isEnv
          ? watcherListeners.envCreate
          : isCfg
          ? watcherListeners.cfgCreate
          : watcherListeners.sourceCreate;
        set.add(fn);
        return { dispose: () => set.delete(fn) };
      },
      onDidChange: (cb: any, thisArgs?: any) => {
        const fn = thisArgs ? cb.bind(thisArgs) : cb;
        const set = isEnv
          ? watcherListeners.envChange
          : isCfg
          ? watcherListeners.cfgChange
          : watcherListeners.sourceChange;
        set.add(fn);
        return { dispose: () => set.delete(fn) };
      },
      onDidDelete: (cb: any, thisArgs?: any) => {
        const fn = thisArgs ? cb.bind(thisArgs) : cb;
        const set = isEnv
          ? watcherListeners.envDelete
          : isCfg
          ? watcherListeners.cfgDelete
          : watcherListeners.sourceDelete;
        set.add(fn);
        return { dispose: () => set.delete(fn) };
      },
      dispose: () => {},
    };
  };

  (vscode.workspace as any).openTextDocument = async (uri: vscode.Uri) => {
    return openOrGetDoc(uri.fsPath);
  };

  (vscode.workspace as any).applyEdit = async (edit: any) => {
    if (applyEditShouldFail) {
      return false;
    }
    for (const item of edit.edits ?? []) {
      const norm = path.normalize(item.uri.fsPath);
      const doc = openOrGetDoc(norm);
      const buf = openBuffers.get(norm)!;
      const lines = buf.content.split('\n');
      const lineIdx = Math.min(item.position.line, Math.max(0, lines.length - 1));
      const lineText = lines[lineIdx] ?? '';
      const before = lineText.slice(0, item.position.character);
      const after = lineText.slice(item.position.character);
      lines[lineIdx] = before + item.text + after;
      buf.content = lines.join('\n');
      buf.isDirty = true;
      doc.__setDirty(true);
      if (emitChangeEventOnApplyEdit) {
        (vscode.workspace as any).__emitDidChangeTextDocument({ document: doc });
      }
    }
    return true;
  };

  return {
    vfs,
    openBuffers,
    watcherListeners,
    setApplyEditShouldFail(fail: boolean) {
      applyEditShouldFail = fail;
    },
    setEmitChangeEventOnApplyEdit(emit: boolean) {
      emitChangeEventOnApplyEdit = emit;
    },
    editBufferUnsaved(fsPath: string, nextContent: string) {
      const doc = openOrGetDoc(fsPath);
      const buf = openBuffers.get(path.normalize(fsPath))!;
      buf.content = nextContent;
      buf.isDirty = true;
      doc.__setDirty(true);
      (vscode.workspace as any).__emitDidChangeTextDocument({ document: doc });
      return doc;
    },
    saveDocument(fsPath: string, nextContent?: string) {
      const norm = path.normalize(fsPath);
      const doc = openOrGetDoc(norm);
      const buf = openBuffers.get(norm)!;
      if (nextContent !== undefined) {
        buf.content = nextContent;
      }
      const prev = vfs.get(norm);
      vfs.set(norm, { content: buf.content, mtime: (prev?.mtime ?? 1000) + 10 });
      buf.isDirty = false;
      doc.__setDirty(false);
      (vscode.workspace as any).__emitDidSaveTextDocument(doc);
      return doc;
    },
    closeDocumentWithoutSaving(fsPath: string) {
      const norm = path.normalize(fsPath);
      const buf = openBuffers.get(norm);
      if (!buf) {
        return;
      }
      openBuffers.delete(norm);
      syncTextDocumentsArray();
      (vscode.workspace as any).__emitDidCloseTextDocument(buf.doc);
    },
    writeDiskFile(fsPath: string, nextContent: string) {
      const norm = path.normalize(fsPath);
      const existed = vfs.has(norm);
      const prev = vfs.get(norm);
      vfs.set(norm, { content: nextContent, mtime: (prev?.mtime ?? 1000) + 10 });
      const uri = vscode.Uri.file(norm);
      if (path.basename(norm).startsWith('.env')) {
        for (const cb of existed ? watcherListeners.envChange : watcherListeners.envCreate) {
          cb(uri);
        }
      } else if (SOURCE_EXTS.has(path.extname(norm).toLowerCase())) {
        for (const cb of existed ? watcherListeners.sourceChange : watcherListeners.sourceCreate) {
          cb(uri);
        }
      }
    },
    deleteDiskFile(fsPath: string) {
      const norm = path.normalize(fsPath);
      vfs.delete(norm);
      const uri = vscode.Uri.file(norm);
      if (path.basename(norm).startsWith('.env')) {
        for (const cb of watcherListeners.envDelete) {
          cb(uri);
        }
      } else if (SOURCE_EXTS.has(path.extname(norm).toLowerCase())) {
        for (const cb of watcherListeners.sourceDelete) {
          cb(uri);
        }
      }
    },
  };
}

async function waitMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 1500
): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for condition after ${timeoutMs}ms`);
    }
    await waitMs(10);
  }
}

function getDiags(collection: vscode.DiagnosticCollection, fsPath: string): readonly vscode.Diagnostic[] {
  return collection.get(vscode.Uri.file(fsPath)) ?? [];
}

describe('Automatic Environment Contract Auditing & Three-Tier Checks', () => {
  const origWorkspaceFolders = vscode.workspace.workspaceFolders;
  const origFindFiles = vscode.workspace.findFiles;
  const origFsStat = vscode.workspace.fs.stat;
  const origFsReadFile = vscode.workspace.fs.readFile;
  const origCreateWatcher = vscode.workspace.createFileSystemWatcher;
  const origOpenDoc = vscode.workspace.openTextDocument;
  const origApplyEdit = vscode.workspace.applyEdit;
  const origQuickPick = vscode.window.showQuickPick;
  const origShowInfo = vscode.window.showInformationMessage;

  const disposables: vscode.Disposable[] = [];
  const makeExtContext = (memento = createMemoryMemento()): vscode.ExtensionContext =>
    ({
      subscriptions: disposables,
      workspaceState: memento,
    } as unknown as vscode.ExtensionContext);

  beforeEach(() => {
    vi.restoreAllMocks();
    (vscode.workspace as any).__resetEmitters();
  });

  afterEach(() => {
    while (disposables.length > 0) {
      disposables.pop()?.dispose();
    }
    (vscode.workspace as any).workspaceFolders = origWorkspaceFolders;
    (vscode.workspace as any).textDocuments = [];
    vscode.workspace.findFiles = origFindFiles;
    vscode.workspace.fs.stat = origFsStat;
    vscode.workspace.fs.readFile = origFsReadFile;
    vscode.workspace.createFileSystemWatcher = origCreateWatcher;
    vscode.workspace.openTextDocument = origOpenDoc;
    vscode.workspace.applyEdit = origApplyEdit;
    vscode.window.showQuickPick = origQuickPick;
    vscode.window.showInformationMessage = origShowInfo;
  });

  it('decouples structural checks (duplicate_in_file, empty_definition) from resolutionReadiness while strictly gating shadowed_definition', () => {
    const unresolvedCtx: EnvironmentContext = {
      projectId: '/node-app',
      projectName: 'node-app',
      workspaceRoot: '/node-app',
      packageRoot: '/node-app',
      framework: 'generic',
      viteRoot: null,
      viteRootCertainty: 'unknown',
      mode: null,
      modeCertainty: 'unknown',
      runProfiles: [],
      contextSource: 'unknown',
      detectionNotes: [],
      envDir: '/node-app',
      envDirCertainty: 'unknown',
      envPrefix: {
        prefixes: [],
        certainty: 'unknown',
        isInvalidEmpty: false,
        source: 'unknown',
      },
      resolutionReadiness: 'unresolved_no_loader',
    };

    const dotEnv = buildEnvFileFromContent(
      vscode.Uri.file('/node-app/.env'),
      'API_URL=https://a.com\nAPI_URL=https://b.com\nEMPTY_KEY=\n',
      1000
    );
    const dotEnvLocal = buildEnvFileFromContent(
      vscode.Uri.file('/node-app/.env.local'),
      'API_URL=https://local.com\n',
      1000
    );
    const templateEnv = buildEnvFileFromContent(
      vscode.Uri.file('/node-app/.env.example'),
      'TEMPLATE_ONLY=\nDUPE_TPL=1\nDUPE_TPL=2\n',
      1000
    );

    const res = contractAuditor.runContractAuditAnalysis({
      context: unresolvedCtx,
      projectEnvFiles: [dotEnv, dotEnvLocal, templateEnv],
      selectedTemplate: templateEnv,
      sourceReferences: [],
    });

    const kinds = res.findings.map((f) => `${f.kind}:${f.key}@${f.relativePath || path.basename(f.filePath)}`);
    expect(kinds.some((k) => k.startsWith('duplicate_in_file:API_URL'))).toBe(true);
    expect(kinds.some((k) => k.startsWith('duplicate_in_file:DUPE_TPL'))).toBe(true);
    expect(kinds.some((k) => k.startsWith('empty_definition:EMPTY_KEY'))).toBe(true);
    // Template placeholders MUST NOT trigger empty_definition!
    expect(kinds.some((k) => k.startsWith('empty_definition:TEMPLATE_ONLY'))).toBe(false);
    // Precedence-dependent shadowing MUST NOT be emitted on unresolved/generic Node project!
    expect(res.findings.some((f) => f.kind === 'shadowed_definition')).toBe(false);
  });

  it('runs initial automatic audit quietly without QuickPick/OutputChannel/toasts and skips plain shared libs', async () => {
    setupVfsHarness({
      '/ws/package.json': JSON.stringify({
        name: 'my-vite-app',
        dependencies: { vite: '^5.0.0' },
        scripts: { dev: 'vite' },
      }),
      '/ws/.env.example': 'VITE_API_URL=\nVITE_UNUSED=\n',
      '/ws/.env': 'VITE_EMPTY=\n',
      '/ws/src/main.ts': 'const a = import.meta.env.VITE_API_URL;\nconst b = import.meta.env.VITE_MISSING;\n',
      '/ws/packages/shared/package.json': JSON.stringify({ name: '@repo/shared', scripts: { build: 'tsc' } }),
      '/ws/packages/shared/index.ts': 'export const shared = 1;\n',
    });

    const quickPickSpy = vi.fn();
    const infoSpy = vi.fn();
    vscode.window.showQuickPick = quickPickSpy;
    vscode.window.showInformationMessage = infoSpy;

    const extCtx = makeExtContext();
    const cache = new EnvCache(extCtx.workspaceState);
    cache.registerWatchers(extCtx);
    const collection = vscode.languages.createDiagnosticCollection('env-contextual-peek');
    const manager = new ContractAuditManager(cache, collection, {
      envDebounceMs: 15,
      sourceSaveDebounceMs: 15,
      sourceFsDebounceMs: 15,
      quickFixDebounceMs: 10,
    });
    manager.registerListeners(extCtx);

    const scanSpy = vi.spyOn(contractAuditor, 'scanProjectSourceReferences');
    await cache.refresh();

    await waitForCondition(() => getDiags(collection, '/ws/src/main.ts').length > 0);

    // Silent: zero prompts or notifications
    expect(quickPickSpy).not.toHaveBeenCalled();
    expect(infoSpy).not.toHaveBeenCalled();

    const mainDiags = getDiags(collection, '/ws/src/main.ts');
    expect(mainDiags).toHaveLength(1);
    expect(mainDiags[0].message).toContain('VITE_MISSING');
    expect(mainDiags[0].message).toContain('may still be supplied at runtime');

    const tplDiags = getDiags(collection, '/ws/.env.example');
    expect(tplDiags.some((d) => d.code === 'unused_template_key')).toBe(true);

    const envDiags = getDiags(collection, '/ws/.env');
    expect(envDiags.some((d) => d.code === 'empty_definition')).toBe(true);

    // Shared library was never promoted or scanned
    expect(scanSpy).toHaveBeenCalledTimes(1);
    expect(scanSpy.mock.calls[0][0]).toBe('/ws');
  });

  it('never guesses when multiple templates exist without selection, persists per project, and ignores stale deleted selection', async () => {
    const vfs = setupVfsHarness({
      '/ws/package.json': JSON.stringify({
        name: 'multi-tpl',
        dependencies: { vite: '^5.0.0' },
        scripts: { dev: 'vite' },
      }),
      '/ws/.env.example': 'VITE_A=\n',
      '/ws/.env.staging.example': 'VITE_A=\nVITE_B=\nDUP_UNSELECTED=1\nDUP_UNSELECTED=2\n',
      '/ws/.env': 'VITE_EMPTY=\n',
      '/ws/src/app.ts': 'console.log(import.meta.env.VITE_A, import.meta.env.VITE_B);\n',
    });

    const extCtx = makeExtContext();
    const cache = new EnvCache(extCtx.workspaceState);
    cache.registerWatchers(extCtx);
    const collection = vscode.languages.createDiagnosticCollection('env-contextual-peek');
    const manager = new ContractAuditManager(cache, collection, {
      envDebounceMs: 15,
      sourceSaveDebounceMs: 15,
      sourceFsDebounceMs: 15,
    });
    manager.registerListeners(extCtx);

    await cache.refresh();
    await waitForCondition(() => getDiags(collection, '/ws/.env').length > 0);

    // Tier 1 structural checks ran on .env AND unselected templates, while Tier 2 template checks skipped (ambiguous 2 templates)
    expect(getDiags(collection, '/ws/src/app.ts')).toHaveLength(0);
    expect(getDiags(collection, '/ws/.env')[0].code).toBe('empty_definition');
    expect(getDiags(collection, '/ws/.env.staging.example').some((d) => d.code === 'duplicate_in_file')).toBe(true);
    expect(getDiags(collection, '/ws/.env.staging.example').some((d) => d.code === 'empty_definition')).toBe(false);

    // Selecting .env.example persists per project and reports VITE_B missing
    await cache.setProjectOverride('/ws', { selectedTemplatePath: '/ws/.env.example' });
    await waitForCondition(() => getDiags(collection, '/ws/src/app.ts').length === 1);
    expect(getDiags(collection, '/ws/src/app.ts')[0].message).toContain('VITE_B');

    // Deleting the saved .env.example ignores stale selection & removes missing_from_template cleanly
    vfs.deleteDiskFile('/ws/.env.example');
    await waitForCondition(() => getDiags(collection, '/ws/src/app.ts').length === 0);
  });

  it('tracks unsaved .env* edits (line shifts update diagnostic positions, neutral edits skip audits), save syncs, and close-without-saving reverts', async () => {
    const vfs = setupVfsHarness({
      '/ws/package.json': JSON.stringify({
        name: 'dirty-env-app',
        dependencies: { vite: '^5.0.0' },
        scripts: { dev: 'vite' },
      }),
      '/ws/.env.example': 'VITE_KNOWN=\n',
      '/ws/.env': 'EMPTY_ONE=\n',
      '/ws/src/index.ts': 'const a = import.meta.env.VITE_KNOWN;\nconst b = import.meta.env.VITE_NEW;\n',
    });

    const extCtx = makeExtContext();
    const cache = new EnvCache(extCtx.workspaceState);
    cache.registerWatchers(extCtx);
    const collection = vscode.languages.createDiagnosticCollection('env-contextual-peek');
    const manager = new ContractAuditManager(cache, collection, {
      envDebounceMs: 20,
      sourceSaveDebounceMs: 20,
      sourceFsDebounceMs: 20,
    });
    manager.registerListeners(extCtx);

    await cache.refresh();
    await waitForCondition(() => getDiags(collection, '/ws/.env').length === 1);
    expect(getDiags(collection, '/ws/.env')[0].range.start.line).toBe(0);
    expect(getDiags(collection, '/ws/src/index.ts')).toHaveLength(1);

    // 1. Inserting comment line above EMPTY_ONE= updates diagnostic position from line 0 -> line 1 without saving
    vfs.editBufferUnsaved('/ws/.env', '# comment shifted line\nEMPTY_ONE=\n');
    await waitForCondition(() => getDiags(collection, '/ws/.env')[0]?.range.start.line === 1);

    // 2. Trailing comment at bottom of .env leaves line numbers & semantics identical -> zero extra scan!
    const scanSpy = vi.spyOn(contractAuditor, 'scanProjectSourceReferences');
    vfs.editBufferUnsaved('/ws/.env', '# comment shifted line\nEMPTY_ONE=\n# trailing neutral comment\n');
    await waitMs(50);
    expect(scanSpy).not.toHaveBeenCalled();

    // 3. Unsaved edit to .env.example clears VITE_NEW missing diagnostic (and survives cache.refresh!)
    vfs.editBufferUnsaved('/ws/.env.example', 'VITE_KNOWN=\nVITE_NEW=\n');
    await waitForCondition(() => getDiags(collection, '/ws/src/index.ts').length === 0);

    // cache.refresh() reads dirty open buffer rather than stale disk bytes!
    await cache.refresh();
    await waitMs(50);
    expect(getDiags(collection, '/ws/src/index.ts')).toHaveLength(0);

    // 4. Close .env.example WITHOUT saving -> reloads from disk and restores VITE_NEW diagnostic!
    vfs.closeDocumentWithoutSaving('/ws/.env.example');
    await waitForCondition(() => getDiags(collection, '/ws/src/index.ts').length === 1);
    expect(getDiags(collection, '/ws/src/index.ts')[0].message).toContain('VITE_NEW');

    // 5. Save .env cleanly syncs with disk
    vfs.saveDocument('/ws/.env', '# saved header\nEMPTY_ONE=\n');
    await waitMs(50);
    expect(getDiags(collection, '/ws/.env')[0].range.start.line).toBe(1);
  });

  it('coalesces Quick Fix + onDidChangeTextDocument into ONE audit scan and leaves cache untouched when applyEdit fails', async () => {
    const vfs = setupVfsHarness({
      '/ws/package.json': JSON.stringify({
        name: 'quickfix-app',
        dependencies: { vite: '^5.0.0' },
        scripts: { dev: 'vite' },
      }),
      '/ws/.env.example': 'VITE_A=\n',
      '/ws/src/index.ts': 'console.log(import.meta.env.VITE_A, import.meta.env.VITE_FIX_ME);\n',
    });

    const extCtx = makeExtContext();
    const cache = new EnvCache(extCtx.workspaceState);
    cache.registerWatchers(extCtx);
    const collection = vscode.languages.createDiagnosticCollection('env-contextual-peek');
    const manager = new ContractAuditManager(cache, collection, {
      envDebounceMs: 60,
      sourceSaveDebounceMs: 60,
      quickFixDebounceMs: 15,
    });
    manager.registerListeners(extCtx);

    await cache.refresh();
    await waitForCondition(() => getDiags(collection, '/ws/src/index.ts').length === 1);

    const scanSpy = vi.spyOn(contractAuditor, 'scanProjectSourceReferences');
    scanSpy.mockClear();

    // Case A: applyEdit FAILS -> returns false, zero scans, diagnostic stays!
    vfs.setApplyEditShouldFail(true);
    const failedOk = await insertTemplatePlaceholder(
      { key: 'VITE_FIX_ME', templatePath: '/ws/.env.example' },
      { envCache: cache, auditManager: manager }
    );
    expect(failedOk).toBe(false);
    await waitMs(40);
    expect(scanSpy).not.toHaveBeenCalled();
    expect(getDiags(collection, '/ws/src/index.ts')).toHaveLength(1);

    // Case B: applyEdit SUCCEEDS (and emits onDidChangeTextDocument) -> strictly ONE scan, diagnostic cleared!
    vfs.setApplyEditShouldFail(false);
    vfs.setEmitChangeEventOnApplyEdit(true);
    const ok = await insertTemplatePlaceholder(
      { key: 'VITE_FIX_ME', templatePath: '/ws/.env.example' },
      { envCache: cache, auditManager: manager }
    );
    expect(ok).toBe(true);
    await waitForCondition(() => getDiags(collection, '/ws/src/index.ts').length === 0);
    await waitMs(80);
    expect(scanSpy).toHaveBeenCalledTimes(1);

    // Case C: Headless applyEdit (without onDidChangeTextDocument event) still updates buffer and runs ONE audit
    vfs.saveDocument('/ws/src/index.ts', 'console.log(import.meta.env.VITE_A, import.meta.env.VITE_FIX_ME, import.meta.env.VITE_FIX_TWO);\n');
    await waitForCondition(() => getDiags(collection, '/ws/src/index.ts').length === 1);
    scanSpy.mockClear();
    vfs.setEmitChangeEventOnApplyEdit(false);
    const okHeadless = await insertTemplatePlaceholder(
      { key: 'VITE_FIX_TWO', templatePath: '/ws/.env.example' },
      { envCache: cache, auditManager: manager }
    );
    expect(okHeadless).toBe(true);
    await waitForCondition(() => getDiags(collection, '/ws/src/index.ts').length === 0);
    await waitMs(80);
    expect(scanSpy).toHaveBeenCalledTimes(1);
  });

  it('skips scans on comment-only JS/TS saves, re-audits on saved reference shift/change, and ignores unrelated files', async () => {
    const vfs = setupVfsHarness({
      '/ws/package.json': JSON.stringify({
        name: 'src-save-app',
        dependencies: { vite: '^5.0.0' },
        scripts: { dev: 'vite' },
      }),
      '/ws/.env.example': 'VITE_OK=\n',
      '/ws/src/app.ts': 'const a = import.meta.env.VITE_OK;\n',
      '/ws/README.md': '# Hello',
      '/ws/node_modules/pkg/index.js': 'process.env.SHOULD_IGNORE;\n',
    });

    const extCtx = makeExtContext();
    const cache = new EnvCache(extCtx.workspaceState);
    cache.registerWatchers(extCtx);
    const collection = vscode.languages.createDiagnosticCollection('env-contextual-peek');
    const manager = new ContractAuditManager(cache, collection, {
      envDebounceMs: 15,
      sourceSaveDebounceMs: 15,
      sourceFsDebounceMs: 15,
    });
    manager.registerListeners(extCtx);

    await cache.refresh();
    await waitForCondition(async () => (await cache.getProjects()).length === 1);
    await waitMs(40);

    const scanSpy = vi.spyOn(contractAuditor, 'scanProjectSourceReferences');
    scanSpy.mockClear();

    // Saving comment-only edit in src/app.ts -> zero scan!
    vfs.saveDocument('/ws/src/app.ts', 'const a = import.meta.env.VITE_OK;\n// harmless trailing comment\n');
    // Unrelated markdown / node_modules disk edits -> zero scan!
    vfs.writeDiskFile('/ws/README.md', '# Updated');
    vfs.writeDiskFile('/ws/node_modules/pkg/index.js', 'process.env.OTHER_IGNORE;\n');
    await waitMs(50);
    expect(scanSpy).not.toHaveBeenCalled();

    // Saving a new missing env ref -> diagnostic appears
    vfs.saveDocument('/ws/src/app.ts', 'const a = import.meta.env.VITE_OK;\nconst b = import.meta.env.VITE_MISSING;\n');
    await waitForCondition(() => getDiags(collection, '/ws/src/app.ts').length === 1);
    expect(getDiags(collection, '/ws/src/app.ts')[0].range.start.line).toBe(1);

    // Inserting comment line above VITE_MISSING shifts diagnostic to line 2
    vfs.saveDocument(
      '/ws/src/app.ts',
      '// line shift\nconst a = import.meta.env.VITE_OK;\nconst b = import.meta.env.VITE_MISSING;\n'
    );
    await waitForCondition(() => getDiags(collection, '/ws/src/app.ts')[0]?.range.start.line === 2);
  });

  it('debounces rapid events and discards cancelled/superseded out-of-order audit runs', async () => {
    const vfs = setupVfsHarness({
      '/ws/package.json': JSON.stringify({
        name: 'cancel-app',
        dependencies: { vite: '^5.0.0' },
        scripts: { dev: 'vite' },
      }),
      '/ws/.env.example': 'VITE_A=\n',
      '/ws/src/app.ts': 'const a = import.meta.env.VITE_A;\n',
    });

    const extCtx = makeExtContext();
    const cache = new EnvCache(extCtx.workspaceState);
    cache.registerWatchers(extCtx);
    const collection = vscode.languages.createDiagnosticCollection('env-contextual-peek');
    const manager = new ContractAuditManager(cache, collection, {
      envDebounceMs: 30,
      sourceSaveDebounceMs: 30,
    });
    manager.registerListeners(extCtx);

    await cache.refresh();
    await waitForCondition(async () => (await cache.getProjects()).length === 1);
    await waitMs(60);

    // 1. Rapid successive edits debounce into ONE audit scan
    const realScan = contractAuditor.scanProjectSourceReferences;
    const debounceSpy = vi.spyOn(contractAuditor, 'scanProjectSourceReferences');
    debounceSpy.mockClear();

    vfs.editBufferUnsaved('/ws/.env.example', 'VITE_1=\n');
    vfs.editBufferUnsaved('/ws/.env.example', 'VITE_2=\n');
    vfs.editBufferUnsaved('/ws/.env.example', 'VITE_3=\n');
    vfs.editBufferUnsaved('/ws/.env.example', 'VITE_A=\nVITE_4=\n');

    await waitForCondition(() =>
      getDiags(collection, '/ws/.env.example').some((d) => d.message.includes('VITE_4'))
    );
    await waitMs(40);
    expect(debounceSpy).toHaveBeenCalledTimes(1);

    // 2. Cancelled / superseded out-of-order run is discarded cleanly
    let releaseFirst: (() => void) | undefined;
    let firstTokenCancelled = false;
    let callCount = 0;
    debounceSpy.mockImplementation(async (root, token, opts) => {
      callCount += 1;
      if (callCount === 1) {
        token?.onCancellationRequested(() => {
          firstTokenCancelled = true;
        });
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return realScan(root, token, opts);
    });

    const firstPromise = manager.runProjectAudit('/ws', { mode: 'auto' });
    await waitForCondition(() => Boolean(releaseFirst));

    vfs.saveDocument('/ws/src/app.ts', 'const a = import.meta.env.VITE_SECOND;\n');
    const secondPromise = manager.runProjectAudit('/ws', { mode: 'auto' });

    const secondResult = await secondPromise;
    expect(firstTokenCancelled).toBe(true);
    expect(secondResult?.findings.some((f) => f.key === 'VITE_SECOND')).toBe(true);

    // Release first run after second run already finished -> first run MUST be ignored!
    releaseFirst!();
    const firstResult = await firstPromise;
    expect(firstResult).toBeNull();
    const currentDiags = getDiags(collection, '/ws/src/app.ts');
    expect(currentDiags).toHaveLength(1);
    expect(currentDiags[0].message).toContain('VITE_SECOND');
  });

  it('isolates overlapping parent/child monorepo diagnostics and transfers ownership to parent when child project is removed', async () => {
    const vfs = setupVfsHarness(
      {
        '/repo/package.json': JSON.stringify({
          name: 'monorepo-root',
          private: true,
          workspaces: ['apps/*'],
          dependencies: { dotenv: '^16.0.0' },
          scripts: { start: 'node -r dotenv/config scripts/rootTask.js' },
        }),
        '/repo/.env': 'ROOT_EMPTY=\n',
        '/repo/scripts/rootTask.js': 'console.log(process.env.ROOT_VAR);\n',
        '/repo/apps/web/package.json': JSON.stringify({
          name: '@repo/web',
          dependencies: { vite: '^5.0.0' },
          scripts: { dev: 'vite' },
        }),
        '/repo/apps/web/.env.example': 'VITE_WEB_OK=\n',
        '/repo/apps/web/src/App.tsx': 'const x = import.meta.env.VITE_WEB_MISSING;\n',
        '/repo/apps/api/package.json': JSON.stringify({
          name: '@repo/api',
          scripts: { start: 'node --env-file=.env server.js' },
        }),
        '/repo/apps/api/.env.example': 'API_OK=\n',
        '/repo/apps/api/server.js': 'const y = process.env.API_MISSING;\n',
      },
      ['/repo']
    );

    const extCtx = makeExtContext();
    const cache = new EnvCache(extCtx.workspaceState);
    cache.registerWatchers(extCtx);
    const collection = vscode.languages.createDiagnosticCollection('env-contextual-peek');
    const manager = new ContractAuditManager(cache, collection, {
      envDebounceMs: 15,
      sourceSaveDebounceMs: 15,
      sourceFsDebounceMs: 15,
    });
    manager.registerListeners(extCtx);

    await cache.refresh();
    await waitForCondition(
      () =>
        getDiags(collection, '/repo/.env').length === 1 &&
        getDiags(collection, '/repo/apps/web/src/App.tsx').length === 1 &&
        getDiags(collection, '/repo/apps/api/server.js').length === 1
    );

    // Updating parent /repo/.env never clears or overwrites apps/web or apps/api!
    vfs.editBufferUnsaved('/repo/.env', '# comment\nROOT_EMPTY=\n');
    await waitForCondition(() => getDiags(collection, '/repo/.env')[0]?.range.start.line === 1);
    expect(getDiags(collection, '/repo/apps/web/src/App.tsx')).toHaveLength(1);
    expect(getDiags(collection, '/repo/apps/api/server.js')).toHaveLength(1);

    // Manual force-refresh on parent /repo also preserves child diagnostics!
    const output = vscode.window.createOutputChannel('Audit');
    await manager.runProjectAudit('/repo', {
      mode: 'manual',
      forceFullRescan: true,
      outputChannel: output,
    });
    expect(getDiags(collection, '/repo/apps/web/src/App.tsx')).toHaveLength(1);
    expect(getDiags(collection, '/repo/apps/api/server.js')).toHaveLength(1);

    // Removing child project /repo/apps/web (and adding .env.example at root to observe parent reclaim)
    vfs.writeDiskFile('/repo/.env.example', 'ROOT_KEY=\n');
    vfs.deleteDiskFile('/repo/apps/web/package.json');
    vfs.deleteDiskFile('/repo/apps/web/.env.example');
    await cache.refresh();

    // Child's App.tsx is reclaimed by parent /repo (.env.example), while apps/api remains intact!
    await waitForCondition(
      () =>
        getDiags(collection, '/repo/apps/web/src/App.tsx').some((d) =>
          d.message.includes('VITE_WEB_MISSING')
        ) && getDiags(collection, '/repo/apps/api/server.js').length === 1
    );

    // Completely deleting /repo/apps/api cleans only apps/api diagnostics
    vfs.deleteDiskFile('/repo/apps/api/package.json');
    vfs.deleteDiskFile('/repo/apps/api/.env.example');
    await cache.refresh();
    await waitForCondition(() => getDiags(collection, '/repo/apps/api/server.js').length === 0);
    expect(getDiags(collection, '/repo/.env')).toHaveLength(1);
  });

  it('refreshes shadowed_definition when runtime .env.local changes and supports manual runContractAudit force-refresh without clearing siblings', async () => {
    const vfs = setupVfsHarness(
      {
        '/ws/app-a/package.json': JSON.stringify({
          name: 'app-a',
          dependencies: { vite: '^5.0.0' },
          scripts: { dev: 'vite' },
        }),
        '/ws/app-a/.env': 'VITE_SHARED=from_base\n',
        '/ws/app-a/.env.local': 'VITE_LOCAL_ONLY=abc\n',
        '/ws/app-a/.env.example': 'VITE_SHARED=\n',
        '/ws/app-a/.env.staging.example': 'VITE_STAGING_ONLY=\n',
        '/ws/app-a/src/main.ts': 'console.log(import.meta.env.VITE_SHARED);\n',
        '/ws/app-b/package.json': JSON.stringify({
          name: 'app-b',
          dependencies: { vite: '^5.0.0' },
          scripts: { dev: 'vite' },
        }),
        '/ws/app-b/.env': 'EMPTY_B=\n',
      },
      ['/ws']
    );

    const extCtx = makeExtContext();
    const cache = new EnvCache(extCtx.workspaceState);
    cache.registerWatchers(extCtx);
    const collection = vscode.languages.createDiagnosticCollection('env-contextual-peek');
    const manager = new ContractAuditManager(cache, collection, {
      envDebounceMs: 15,
      sourceSaveDebounceMs: 15,
    });
    manager.registerListeners(extCtx);

    await cache.refresh();
    await waitForCondition(() => getDiags(collection, '/ws/app-b/.env').length === 1);
    expect(getDiags(collection, '/ws/app-a/.env')).toHaveLength(0);

    // Override VITE_SHARED inside .env.local -> shadowed_definition appears on .env!
    vfs.editBufferUnsaved('/ws/app-a/.env.local', 'VITE_LOCAL_ONLY=abc\nVITE_SHARED=override-secret\n');
    await waitForCondition(() =>
      getDiags(collection, '/ws/app-a/.env').some((d) => d.code === 'shadowed_definition')
    );

    // Run manual audit on app-a picking .env.staging.example -> forces fresh scan & preserves app-b diagnostics
    (vscode.window as any).showQuickPick = async (items: any[]) => {
      if (items[0]?.entry) {
        return items.find((i) => i.entry.context.packageRoot === '/ws/app-a');
      }
      return items.find((i) => i.file?.fileName === '.env.staging.example');
    };
    const infoSpy = vi.fn();
    vscode.window.showInformationMessage = infoSpy;
    const output = vscode.window.createOutputChannel('.env Contextual Peek Audit') as any;

    await runContractAudit(cache, manager, output);

    // app-a now uses .env.staging.example -> VITE_SHARED missing, VITE_STAGING_ONLY unused
    expect(
      getDiags(collection, '/ws/app-a/src/main.ts').some((d) => d.message.includes('VITE_SHARED'))
    ).toBe(true);
    // Sibling app-b diagnostic MUST still be intact!
    expect(getDiags(collection, '/ws/app-b/.env')).toHaveLength(1);
    // Output channel must NEVER leak secret values!
    const allOutput = output.lines.join('\n');
    expect(allOutput).not.toContain('override-secret');
    expect(allOutput).not.toContain('from_base');
    expect(infoSpy).toHaveBeenCalled();
  });
});
