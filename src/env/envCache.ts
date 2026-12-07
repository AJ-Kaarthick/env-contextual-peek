import * as vscode from 'vscode';
import * as path from 'path';
import * as crypto from 'crypto';
import { EnvironmentContext, EnvFile } from '../types';
import {
  buildEnvFileFromContent,
  ENV_GLOB_INCLUDE,
  isExcludedPath,
  parseEnvFileUri,
  ScannedProjectEntry,
  scanWorkspaceEnvFiles,
  scanWorkspaceProjects,
} from './envScanner';
import { findNearestProjectForPath } from '../context/projectDetector';
import { PersistedProjectOverride } from '../context/contextManager';

const OVERRIDES_STORAGE_KEY = 'envContextualPeek.projectOverrides.v1';
const WATCHER_DEBOUNCE_MS = 150;

export interface CacheProjectsChangeEvent {
  updatedProjectIds: string[];
  removedProjectIds: string[];
}

/**
 * Computes a location-aware structural signature of a parsed EnvFile.
 * Captures keys, exact line numbers, empty status, duplicate line numbers, and a SHA-256 digest of values
 * (so raw secrets are never stored in signatures, while line shifts like inserting a comment line above
 * an empty key ARE detected).
 */
export function computeEnvFileSignature(file: EnvFile): string {
  const hash = crypto.createHash('sha256');
  hash.update(`tpl:${file.isConventionalTemplate ? '1' : '0'};`);
  for (const occ of file.allOccurrences) {
    hash.update(`occ:${occ.key}@${occ.line}:e=${occ.isEmpty ? '1' : '0'}:v=`);
    hash.update(crypto.createHash('sha256').update(occ.value).digest('hex'));
    hash.update(';');
  }
  return hash.digest('hex');
}

export class EnvCache {
  private cache = new Map<string, EnvFile>();
  private projects = new Map<string, ScannedProjectEntry>();
  private dirtyEnvPaths = new Set<string>();
  private isInitialized = false;
  private refreshPromise: Promise<void> | null = null;
  private refreshNeededAfterCurrent = false;
  private workspaceState?: vscode.Memento;
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private changeListeners = new Set<(event: CacheProjectsChangeEvent) => void>();

  constructor(workspaceState?: vscode.Memento) {
    this.workspaceState = workspaceState;
  }

  public onDidChangeProjects(
    listener: (event: CacheProjectsChangeEvent) => void
  ): vscode.Disposable {
    this.changeListeners.add(listener);
    return {
      dispose: () => {
        this.changeListeners.delete(listener);
      },
    };
  }

  private emitProjectsChanged(event: CacheProjectsChangeEvent): void {
    if (event.updatedProjectIds.length === 0 && event.removedProjectIds.length === 0) {
      return;
    }
    for (const listener of this.changeListeners) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures
      }
    }
  }

  public setWorkspaceState(workspaceState: vscode.Memento): void {
    this.workspaceState = workspaceState;
  }

  public getPersistedOverrides(): Record<string, PersistedProjectOverride> {
    if (!this.workspaceState) {
      return {};
    }
    return this.workspaceState.get<Record<string, PersistedProjectOverride>>(
      OVERRIDES_STORAGE_KEY,
      {}
    );
  }

  public async setProjectOverride(
    projectRoot: string,
    override: PersistedProjectOverride | null
  ): Promise<void> {
    if (this.workspaceState) {
      const current = { ...this.getPersistedOverrides() };
      const normRoot = path.normalize(projectRoot);
      if (override === null) {
        delete current[normRoot];
      } else {
        current[normRoot] = override;
      }
      await this.workspaceState.update(OVERRIDES_STORAGE_KEY, current);
    }
    await this.refresh();
  }

  /**
   * Ensures cache is initialized and any in-flight scan has completed before returning data.
   */
  private async ensureLoaded(): Promise<void> {
    if (this.refreshPromise) {
      await this.refreshPromise;
      return;
    }
    if (!this.isInitialized) {
      await this.refresh();
    }
  }

  /**
   * Returns all cached EnvFiles, awaiting any active scan so incomplete state is never exposed.
   */
  public async getEnvFiles(): Promise<EnvFile[]> {
    await this.ensureLoaded();
    return Array.from(this.cache.values());
  }

  /**
   * Returns all discovered promoted projects and their scoped EnvFiles.
   */
  public async getProjects(): Promise<ScannedProjectEntry[]> {
    await this.ensureLoaded();
    return Array.from(this.projects.values());
  }

  /**
   * Returns the current in-memory snapshot of discovered projects synchronously.
   */
  public getCachedProjects(): ScannedProjectEntry[] {
    return Array.from(this.projects.values());
  }

  /**
   * Resolves the nearest enclosing promoted project entry for a given source or env file path.
   */
  public async getProjectForDocument(filePath: string): Promise<ScannedProjectEntry | undefined> {
    await this.ensureLoaded();
    const contexts = Array.from(this.projects.values()).map((p) => p.context);
    const matched = findNearestProjectForPath(path.normalize(filePath), contexts);
    if (!matched) {
      return undefined;
    }
    return this.projects.get(matched.projectId);
  }

  /**
   * Resets and re-scans workspace projects and .env* files atomically with concurrency protection.
   */
  public async refresh(): Promise<void> {
    if (this.refreshPromise) {
      this.refreshNeededAfterCurrent = true;
      return this.refreshPromise;
    }

    this.refreshPromise = this.performRefresh();
    try {
      await this.refreshPromise;
    } finally {
      this.refreshPromise = null;
      if (this.refreshNeededAfterCurrent) {
        this.refreshNeededAfterCurrent = false;
        await this.refresh();
      }
    }
  }

  private async performRefresh(): Promise<void> {
    const previousProjectIds = new Set(this.projects.keys());
    const overrides = this.getPersistedOverrides();
    const nextCache = new Map<string, EnvFile>();
    const nextProjects = new Map<string, ScannedProjectEntry>();

    const scanResult = await scanWorkspaceProjects(overrides);

    if (scanResult && scanResult.projects.length > 0) {
      for (const proj of scanResult.projects) {
        nextProjects.set(proj.context.projectId, proj);
      }
      for (const file of scanResult.allEnvFiles) {
        nextCache.set(file.filePath, file);
      }
    } else {
      // Fallback for mocked legacy tests that only stub scanWorkspaceEnvFiles
      const fallbackFiles = await scanWorkspaceEnvFiles();
      for (const file of fallbackFiles) {
        nextCache.set(file.filePath, file);
      }
      if (scanResult) {
        for (const file of scanResult.allEnvFiles) {
          nextCache.set(file.filePath, file);
        }
      }
    }

    // Atomic swap after async scan finishes
    this.cache = nextCache;
    this.projects = nextProjects;
    this.isInitialized = true;

    const updatedProjectIds = Array.from(nextProjects.keys());
    const removedProjectIds = Array.from(previousProjectIds).filter(
      (id) => !nextProjects.has(id)
    );
    this.emitProjectsChanged({ updatedProjectIds, removedProjectIds });
  }

  /**
   * Updates the cache from an open in-memory TextDocument buffer (covering unsaved .env* edits & Quick Fixes).
   * Returns whether the parsed structural/location signature actually changed and the owning projectId.
   */
  public handleDocumentBufferChange(
    doc: vscode.TextDocument
  ): { changed: boolean; projectId?: string } {
    if (doc.uri.scheme !== 'file' || isExcludedPath(doc.uri.fsPath)) {
      return { changed: false };
    }
    const baseName = path.basename(doc.uri.fsPath);
    if (!baseName.startsWith('.env')) {
      return { changed: false };
    }

    const normPath = path.normalize(doc.uri.fsPath);
    if (doc.isDirty) {
      this.dirtyEnvPaths.add(normPath);
    }

    const prevFile = this.cache.get(normPath);
    const nextFile = buildEnvFileFromContent(
      doc.uri,
      doc.getText(),
      prevFile?.mtime ?? Date.now()
    );

    const prevSig = prevFile ? computeEnvFileSignature(prevFile) : null;
    const nextSig = computeEnvFileSignature(nextFile);
    if (prevSig === nextSig) {
      return { changed: false, projectId: prevFile?.projectRoot };
    }

    this.cache.set(normPath, nextFile);
    const ownerProjectId = this.syncFileIntoProjects(nextFile);
    if (ownerProjectId) {
      this.emitProjectsChanged({
        updatedProjectIds: [ownerProjectId],
        removedProjectIds: [],
      });
    }
    return { changed: true, projectId: ownerProjectId };
  }

  /**
   * Synchronizes cache with disk when an open .env* document is saved.
   */
  public async handleEnvDocumentSaved(doc: vscode.TextDocument): Promise<void> {
    if (doc.uri.scheme !== 'file' || isExcludedPath(doc.uri.fsPath)) {
      return;
    }
    const baseName = path.basename(doc.uri.fsPath);
    if (!baseName.startsWith('.env')) {
      return;
    }
    this.dirtyEnvPaths.delete(path.normalize(doc.uri.fsPath));
    await this.handleFileChange(doc.uri);
  }

  /**
   * Reloads an .env* file from disk when an unsaved dirty tab is closed without saving,
   * restoring accurate diagnostics.
   */
  public async handleEnvDocumentClosed(doc: vscode.TextDocument): Promise<void> {
    if (doc.uri.scheme !== 'file' || isExcludedPath(doc.uri.fsPath)) {
      return;
    }
    const baseName = path.basename(doc.uri.fsPath);
    if (!baseName.startsWith('.env')) {
      return;
    }
    const normPath = path.normalize(doc.uri.fsPath);
    if (!this.dirtyEnvPaths.has(normPath) && !doc.isDirty) {
      return;
    }
    this.dirtyEnvPaths.delete(normPath);
    await this.handleFileChange(doc.uri);
  }

  /**
   * Handles a file created or updated event incrementally, respecting excluded paths.
   */
  public async handleFileChange(uri: vscode.Uri): Promise<void> {
    if (isExcludedPath(uri.fsPath)) {
      return;
    }
    const normPath = path.normalize(uri.fsPath);
    const prevFile = this.cache.get(normPath);
    const envFile = await parseEnvFileUri(uri);

    if (envFile) {
      const prevSig = prevFile ? computeEnvFileSignature(prevFile) : null;
      const nextSig = computeEnvFileSignature(envFile);
      this.cache.set(envFile.filePath, envFile);
      const ownerId = this.syncFileIntoProjects(envFile);
      if (prevSig !== nextSig && ownerId) {
        this.emitProjectsChanged({ updatedProjectIds: [ownerId], removedProjectIds: [] });
      }
    } else {
      this.cache.delete(normPath);
      const affectedIds = this.removeFileFromProjects(normPath);
      if (affectedIds.length > 0) {
        this.emitProjectsChanged({ updatedProjectIds: affectedIds, removedProjectIds: [] });
      }
    }
  }

  /**
   * Handles a file deleted event incrementally, respecting excluded paths.
   */
  public handleFileDelete(uri: vscode.Uri): void {
    const normPath = path.normalize(uri.fsPath);
    this.dirtyEnvPaths.delete(normPath);
    this.cache.delete(normPath);
    const affectedIds = this.removeFileFromProjects(normPath);
    if (affectedIds.length > 0) {
      this.emitProjectsChanged({ updatedProjectIds: affectedIds, removedProjectIds: [] });
    }
  }

  private syncFileIntoProjects(envFile: EnvFile): string | undefined {
    const contexts = Array.from(this.projects.values()).map((p) => p.context);
    let owner: EnvironmentContext | undefined;
    for (const ctx of contexts) {
      if (ctx.envDir && path.normalize(path.dirname(envFile.filePath)) === path.normalize(ctx.envDir)) {
        owner = ctx;
        break;
      }
    }
    if (!owner) {
      owner = findNearestProjectForPath(envFile.filePath, contexts);
    }
    if (!owner) {
      return undefined;
    }
    envFile.projectRoot = owner.packageRoot;
    const entry = this.projects.get(owner.projectId);
    if (entry) {
      const idx = entry.envFiles.findIndex((f) => f.filePath === envFile.filePath);
      if (idx >= 0) {
        entry.envFiles[idx] = envFile;
      } else {
        entry.envFiles.push(envFile);
      }
      return owner.projectId;
    }
    return undefined;
  }

  private removeFileFromProjects(normFilePath: string): string[] {
    const affectedIds: string[] = [];
    for (const entry of this.projects.values()) {
      const idx = entry.envFiles.findIndex((f) => f.filePath === normFilePath);
      if (idx >= 0) {
        entry.envFiles.splice(idx, 1);
        affectedIds.push(entry.context.projectId);
      }
    }
    return affectedIds;
  }

  private scheduleDebouncedRefresh(key: string): void {
    const existing = this.debounceTimers.get(key);
    if (existing) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.debounceTimers.delete(key);
      void this.refresh();
    }, WATCHER_DEBOUNCE_MS);
    this.debounceTimers.set(key, timer);
  }

  /**
   * Registers targeted filesystem watchers and workspace folder listeners with debouncing and disposal.
   */
  public registerWatchers(context: vscode.ExtensionContext): void {
    const envWatcher = vscode.workspace.createFileSystemWatcher(ENV_GLOB_INCLUDE);
    envWatcher.onDidCreate(
      (uri) => {
        if (!isExcludedPath(uri.fsPath)) {
          this.scheduleDebouncedRefresh(`env:${path.dirname(uri.fsPath)}`);
        }
      },
      this,
      context.subscriptions
    );
    envWatcher.onDidChange(
      (uri) => {
        if (!isExcludedPath(uri.fsPath)) {
          void this.handleFileChange(uri);
        }
      },
      this,
      context.subscriptions
    );
    envWatcher.onDidDelete(
      (uri) => {
        if (!isExcludedPath(uri.fsPath)) {
          this.handleFileDelete(uri);
        }
      },
      this,
      context.subscriptions
    );
    context.subscriptions.push(envWatcher);

    const configWatcher = vscode.workspace.createFileSystemWatcher(
      '**/{package.json,vite.config.*,next.config.*,jest.config.*,vitest.config.*}'
    );
    const onConfigEvent = (uri: vscode.Uri) => {
      if (!isExcludedPath(uri.fsPath)) {
        this.scheduleDebouncedRefresh(`cfg:${path.dirname(uri.fsPath)}`);
      }
    };
    configWatcher.onDidCreate(onConfigEvent, this, context.subscriptions);
    configWatcher.onDidChange(onConfigEvent, this, context.subscriptions);
    configWatcher.onDidDelete(onConfigEvent, this, context.subscriptions);
    context.subscriptions.push(configWatcher);

    vscode.workspace.onDidChangeWorkspaceFolders(
      () => this.scheduleDebouncedRefresh('workspaceFolders'),
      this,
      context.subscriptions
    );

    context.subscriptions.push({
      dispose: () => this.dispose(),
    });
  }

  public dispose(): void {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    this.changeListeners.clear();
  }
}
