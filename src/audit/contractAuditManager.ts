import * as vscode from 'vscode';
import * as path from 'path';
import { EnvCache, CacheProjectsChangeEvent } from '../env/envCache';
import { isExcludedPath, ScannedProjectEntry } from '../env/envScanner';
import {
  computeEnvMatchesSignature,
  ContractAuditResult,
  encodeMissingTemplateCode,
  runContractAuditAnalysis,
  scanProjectSourceReferences,
  CachedSourceFileEntry,
} from './contractAuditor';
import { findNearestProjectForPath, isPathInside } from '../context/projectDetector';
import { findEnvMatchesInText } from '../detection/syntaxDetector';
import { AuditFinding, EnvironmentContext, EnvFile } from '../types';

export const DEFAULT_ENV_DEBOUNCE_MS = 350;
export const DEFAULT_SOURCE_SAVE_DEBOUNCE_MS = 400;
export const DEFAULT_SOURCE_FS_DEBOUNCE_MS = 500;
export const DEFAULT_QUICK_FIX_DEBOUNCE_MS = 50;

const SUPPORTED_SOURCE_LANGUAGES = new Set([
  'javascript',
  'javascriptreact',
  'typescript',
  'typescriptreact',
]);

const SUPPORTED_SOURCE_EXTENSIONS = new Set([
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
]);

export type AuditTrigger =
  | 'initial'
  | 'cache_update'
  | 'env_change'
  | 'source_save'
  | 'source_fs'
  | 'quickfix'
  | 'project_reclaim'
  | 'manual';

export interface ContractAuditManagerOptions {
  envDebounceMs?: number;
  sourceSaveDebounceMs?: number;
  sourceFsDebounceMs?: number;
  quickFixDebounceMs?: number;
}

interface ProjectAuditState {
  generation: number;
  debounceTimer?: ReturnType<typeof setTimeout>;
  pendingTrigger?: AuditTrigger;
  cts?: vscode.CancellationTokenSource;
  sourceCache: Map<string, CachedSourceFileEntry>;
  forceNextRescan: boolean;
}

export interface RunProjectAuditOptions {
  mode: 'auto' | 'manual';
  selectedTemplate?: EnvFile;
  forceFullRescan?: boolean;
  outputChannel?: vscode.OutputChannel;
  cancellationToken?: vscode.CancellationToken;
}

export function isSupportedSourceFilePath(fsPath: string): boolean {
  return SUPPORTED_SOURCE_EXTENSIONS.has(path.extname(fsPath).toLowerCase());
}

function isEnvFilePath(fsPath: string): boolean {
  return path.basename(fsPath).startsWith('.env');
}

/**
 * Coordinates automatic background Environment Contract Auditing and manual force-refresh runs.
 * Maintains isolated per-project debouncing, cancellation, incremental source scanning,
 * unsaved .env* buffer tracking, and canonical URI ownership in DiagnosticCollection.
 */
export class ContractAuditManager implements vscode.Disposable {
  private readonly envDebounceMs: number;
  private readonly sourceSaveDebounceMs: number;
  private readonly sourceFsDebounceMs: number;
  private readonly quickFixDebounceMs: number;

  private projectStates = new Map<string, ProjectAuditState>();
  private publishedUrisByProject = new Map<string, Set<string>>();
  private uriOwnerByPath = new Map<string, string>();
  private knownProjectIds = new Set<string>();
  private disposed = false;

  constructor(
    private readonly envCache: EnvCache,
    private readonly diagnosticCollection: vscode.DiagnosticCollection,
    options: ContractAuditManagerOptions = {}
  ) {
    this.envDebounceMs = options.envDebounceMs ?? DEFAULT_ENV_DEBOUNCE_MS;
    this.sourceSaveDebounceMs = options.sourceSaveDebounceMs ?? DEFAULT_SOURCE_SAVE_DEBOUNCE_MS;
    this.sourceFsDebounceMs = options.sourceFsDebounceMs ?? DEFAULT_SOURCE_FS_DEBOUNCE_MS;
    this.quickFixDebounceMs = options.quickFixDebounceMs ?? DEFAULT_QUICK_FIX_DEBOUNCE_MS;
  }

  public getQuickFixDebounceMs(): number {
    return this.quickFixDebounceMs;
  }

  /**
   * Registers VS Code workspace and EnvCache event subscriptions for automatic contract linting.
   */
  public registerListeners(context: vscode.ExtensionContext): void {
    const cacheSub = this.envCache.onDidChangeProjects((event) => {
      this.handleCacheProjectsChange(event);
    });
    context.subscriptions.push(cacheSub);

    const docChangeSub = vscode.workspace.onDidChangeTextDocument((event) => {
      this.handleTextDocumentChanged(event.document);
    });
    context.subscriptions.push(docChangeSub);

    const docSaveSub = vscode.workspace.onDidSaveTextDocument((doc) => {
      void this.handleDocumentSaved(doc);
    });
    context.subscriptions.push(docSaveSub);

    const docCloseSub = vscode.workspace.onDidCloseTextDocument((doc) => {
      void this.handleDocumentClosed(doc);
    });
    context.subscriptions.push(docCloseSub);

    const fsCreateSub = vscode.workspace.onDidCreateFiles((event) => {
      void this.handleWorkspaceFilesChanged(event.files, 'create');
    });
    context.subscriptions.push(fsCreateSub);

    const fsDeleteSub = vscode.workspace.onDidDeleteFiles((event) => {
      void this.handleWorkspaceFilesChanged(event.files, 'delete');
    });
    context.subscriptions.push(fsDeleteSub);

    const fsRenameSub = vscode.workspace.onDidRenameFiles((event) => {
      void this.handleWorkspaceFilesRenamed(event.files);
    });
    context.subscriptions.push(fsRenameSub);

    const sourceWatcher = vscode.workspace.createFileSystemWatcher(
      '**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'
    );
    sourceWatcher.onDidCreate(
      (uri) => {
        void this.handleExternalSourceFileEvent(uri, false);
      },
      this,
      context.subscriptions
    );
    sourceWatcher.onDidChange(
      (uri) => {
        void this.handleExternalSourceFileEvent(uri, false);
      },
      this,
      context.subscriptions
    );
    sourceWatcher.onDidDelete(
      (uri) => {
        void this.handleExternalSourceFileEvent(uri, true);
      },
      this,
      context.subscriptions
    );
    context.subscriptions.push(sourceWatcher);
    context.subscriptions.push(this);
  }

  /**
   * Determines whether a project has any environment files or active framework/loader context
   * worth auditing automatically (skipping plain shared libraries with no .env* or loader).
   */
  public isProjectEligibleForAutoAudit(entry: ScannedProjectEntry): boolean {
    if (entry.envFiles.length > 0) {
      return true;
    }
    if (entry.context.resolutionReadiness === 'ready') {
      return true;
    }
    if (entry.context.framework !== 'generic') {
      return true;
    }
    return false;
  }

  /**
   * Resolves the active contract template for automatic runs without prompting or guessing.
   */
  public async resolveSelectedTemplateForAuto(entry: ScannedProjectEntry): Promise<EnvFile | undefined> {
    const templateFiles = entry.envFiles.filter((f) => f.isConventionalTemplate);
    if (entry.context.selectedTemplatePath) {
      const normSaved = path.normalize(entry.context.selectedTemplatePath);
      const matched = templateFiles.find((t) => path.normalize(t.filePath) === normSaved);
      if (matched) {
        return matched;
      }

      // Clear stale persisted template path if it was deleted/renamed
      const overrides = this.envCache.getPersistedOverrides();
      const normRoot = path.normalize(entry.context.packageRoot);
      const existingOverride = overrides[normRoot];
      if (existingOverride?.selectedTemplatePath) {
        await this.envCache.setProjectOverride(entry.context.packageRoot, {
          ...existingOverride,
          selectedTemplatePath: undefined,
        });
      }
      return undefined;
    }

    if (templateFiles.length === 1) {
      return templateFiles[0];
    }

    return undefined;
  }

  /**
   * Schedules a debounced background audit for a specific project.
   */
  public scheduleProjectAudit(
    projectId: string,
    options: {
      delayMs?: number;
      trigger?: AuditTrigger;
      forceFullRescan?: boolean;
    } = {}
  ): void {
    if (this.disposed) {
      return;
    }

    const trigger = options.trigger ?? 'env_change';
    const delayMs = options.delayMs ?? this.envDebounceMs;
    const state = this.getOrCreateProjectState(projectId);
    if (options.forceFullRescan) {
      state.forceNextRescan = true;
    }

    // Never push out a fast Quick Fix audit timer with a slower ordinary change timer
    if (state.debounceTimer && state.pendingTrigger === 'quickfix' && trigger !== 'quickfix') {
      return;
    }

    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = undefined;
    }

    state.pendingTrigger = trigger;
    state.debounceTimer = setTimeout(() => {
      state.debounceTimer = undefined;
      state.pendingTrigger = undefined;
      void this.runProjectAudit(projectId, { mode: 'auto' });
    }, delayMs);
  }

  /**
   * Runs a contract audit for a single project (cancelling only that project's prior in-flight run)
   * and updates its owned diagnostics in DiagnosticCollection.
   */
  public async runProjectAudit(
    projectId: string,
    options: RunProjectAuditOptions
  ): Promise<ContractAuditResult | null> {
    if (this.disposed) {
      return null;
    }

    const state = this.getOrCreateProjectState(projectId);

    // Cancel pending timer & previous in-flight run ONLY for this projectId
    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = undefined;
      state.pendingTrigger = undefined;
    }
    if (state.cts) {
      state.cts.cancel();
      state.cts.dispose();
    }

    const cts = new vscode.CancellationTokenSource();
    state.cts = cts;
    const linkedSub = options.cancellationToken?.onCancellationRequested(() => {
      cts.cancel();
    });

    state.generation += 1;
    const runGen = state.generation;

    try {
      const allProjects = await this.envCache.getProjects();
      if (
        this.disposed ||
        this.projectStates.get(projectId) !== state ||
        state.generation !== runGen ||
        cts.token.isCancellationRequested
      ) {
        return null;
      }

      const entry = allProjects.find((p) => p.context.projectId === projectId);
      if (!entry || (options.mode === 'auto' && !this.isProjectEligibleForAutoAudit(entry))) {
        this.clearDiagnosticsOwnedByProject(projectId);
        return {
          findings: [],
          scannedFileCount: 0,
          skippedLargeFiles: 0,
          truncatedByLimit: false,
        };
      }

      const selectedTemplate =
        options.selectedTemplate ??
        (options.mode === 'auto' ? await this.resolveSelectedTemplateForAuto(entry) : undefined);

      if (
        this.disposed ||
        this.projectStates.get(projectId) !== state ||
        state.generation !== runGen ||
        cts.token.isCancellationRequested
      ) {
        return null;
      }

      const allContexts = allProjects.map((p) => p.context);
      const shouldIncludeFile = (fsPath: string): boolean => {
        const owner = findNearestProjectForPath(path.normalize(fsPath), allContexts);
        return owner?.projectId === projectId;
      };
      const normPkgRoot = path.normalize(entry.context.packageRoot);
      const excludedChildRoots: string[] = [];
      for (const other of allContexts) {
        if (other.projectId === projectId) {
          continue;
        }
        const normOtherPkg = path.normalize(other.packageRoot);
        if (normOtherPkg !== normPkgRoot && isPathInside(normPkgRoot, normOtherPkg)) {
          excludedChildRoots.push(normOtherPkg);
        }
        if (other.viteRoot) {
          const normOtherVite = path.normalize(other.viteRoot);
          if (normOtherVite !== normPkgRoot && isPathInside(normPkgRoot, normOtherVite)) {
            excludedChildRoots.push(normOtherVite);
          }
        }
      }

      const scanRes = await scanProjectSourceReferences(entry.context.packageRoot, cts.token, {
        shouldIncludeFile,
        excludedChildRoots,
        existingSourceCache: state.sourceCache,
        forceFullRescan: options.forceFullRescan || state.forceNextRescan,
      });

      if (
        this.disposed ||
        this.projectStates.get(projectId) !== state ||
        state.generation !== runGen ||
        scanRes.cancelled ||
        cts.token.isCancellationRequested
      ) {
        return null;
      }

      state.forceNextRescan = false;
      state.sourceCache = scanRes.sourceCache;

      const auditResult = runContractAuditAnalysis({
        context: entry.context,
        projectEnvFiles: entry.envFiles,
        selectedTemplate,
        sourceReferences: scanRes.references,
        scannedFileCount: scanRes.scannedFileCount,
        skippedLargeFiles: scanRes.skippedLargeFiles,
        truncatedByLimit: scanRes.truncatedByLimit,
      });

      if (
        this.disposed ||
        this.projectStates.get(projectId) !== state ||
        state.generation !== runGen ||
        cts.token.isCancellationRequested
      ) {
        return null;
      }

      this.publishProjectDiagnostics(projectId, auditResult.findings, allContexts);
      return auditResult;
    } finally {
      linkedSub?.dispose();
      if (state.cts === cts) {
        state.cts = undefined;
      }
      cts.dispose();
    }
  }

  /**
   * Cancels pending/in-flight audits for a removed project, invalidates its generation,
   * and clears ONLY diagnostics canonically owned by that project.
   */
  public clearProjectDiagnostics(projectId: string): void {
    const state = this.projectStates.get(projectId);
    if (state) {
      if (state.debounceTimer) {
        clearTimeout(state.debounceTimer);
        state.debounceTimer = undefined;
      }
      state.generation += 1;
      if (state.cts) {
        state.cts.cancel();
        state.cts.dispose();
        state.cts = undefined;
      }
      this.projectStates.delete(projectId);
    }

    this.clearDiagnosticsOwnedByProject(projectId);
  }

  public dispose(): void {
    this.disposed = true;
    for (const state of this.projectStates.values()) {
      if (state.debounceTimer) {
        clearTimeout(state.debounceTimer);
      }
      state.generation += 1;
      state.cts?.cancel();
      state.cts?.dispose();
    }
    this.projectStates.clear();
    this.publishedUrisByProject.clear();
    this.uriOwnerByPath.clear();
    this.knownProjectIds.clear();
  }

  private getOrCreateProjectState(projectId: string): ProjectAuditState {
    let state = this.projectStates.get(projectId);
    if (!state) {
      state = {
        generation: 0,
        sourceCache: new Map<string, CachedSourceFileEntry>(),
        forceNextRescan: false,
      };
      this.projectStates.set(projectId, state);
    }
    return state;
  }

  private clearDiagnosticsOwnedByProject(projectId: string): void {
    const prevSet = this.publishedUrisByProject.get(projectId);
    if (!prevSet) {
      return;
    }
    for (const normPath of prevSet) {
      if (this.uriOwnerByPath.get(normPath) === projectId) {
        this.diagnosticCollection.delete(vscode.Uri.file(normPath));
        this.uriOwnerByPath.delete(normPath);
      }
    }
    this.publishedUrisByProject.delete(projectId);
  }

  private publishProjectDiagnostics(
    projectId: string,
    findings: AuditFinding[],
    allContexts: EnvironmentContext[]
  ): void {
    const diagsByNormPath = new Map<string, vscode.Diagnostic[]>();

    for (const finding of findings) {
      const normPath = path.normalize(finding.filePath);
      const nearestOwner = findNearestProjectForPath(normPath, allContexts);
      if (nearestOwner && nearestOwner.projectId !== projectId) {
        // Never overwrite diagnostics canonically owned by another nested/sibling project
        continue;
      }

      const severity =
        finding.severity === 'warning'
          ? vscode.DiagnosticSeverity.Warning
          : vscode.DiagnosticSeverity.Information;
      const range = new vscode.Range(
        finding.line,
        finding.startCharacter,
        finding.line,
        Math.max(finding.endCharacter, finding.startCharacter + 1)
      );
      const diag = new vscode.Diagnostic(range, finding.message, severity);
      diag.source = 'env-contextual-peek';
      diag.code =
        finding.kind === 'missing_from_template' && finding.templatePath
          ? encodeMissingTemplateCode(finding.key, finding.templatePath)
          : finding.kind;

      const list = diagsByNormPath.get(normPath) ?? [];
      list.push(diag);
      diagsByNormPath.set(normPath, list);
    }

    const prevSet = this.publishedUrisByProject.get(projectId) ?? new Set<string>();
    for (const prevPath of prevSet) {
      if (!diagsByNormPath.has(prevPath) && this.uriOwnerByPath.get(prevPath) === projectId) {
        this.diagnosticCollection.delete(vscode.Uri.file(prevPath));
        this.uriOwnerByPath.delete(prevPath);
      }
    }

    for (const [normPath, diags] of diagsByNormPath.entries()) {
      const prevOwner = this.uriOwnerByPath.get(normPath);
      if (prevOwner && prevOwner !== projectId) {
        this.publishedUrisByProject.get(prevOwner)?.delete(normPath);
      }
      this.uriOwnerByPath.set(normPath, projectId);
      this.diagnosticCollection.set(vscode.Uri.file(normPath), diags);
    }

    this.publishedUrisByProject.set(projectId, new Set(diagsByNormPath.keys()));
  }

  private handleCacheProjectsChange(event: CacheProjectsChangeEvent): void {
    if (this.disposed) {
      return;
    }

    for (const removedId of event.removedProjectIds) {
      this.knownProjectIds.delete(removedId);
      this.clearProjectDiagnostics(removedId);
    }

    const allProjects = this.envCache.getCachedProjects();

    const newlyAddedOrExistingParentsToReaudit = new Set<string>();
    for (const proj of allProjects) {
      const pid = proj.context.projectId;
      const isNewChild = !this.knownProjectIds.has(pid);

      if (isNewChild) {
        // When a new child project appears inside an ancestor project, re-audit ancestor so child ownership narrows
        for (const candidateParent of allProjects) {
          const parentId = candidateParent.context.projectId;
          if (parentId !== pid && isPathInside(candidateParent.context.packageRoot, pid)) {
            newlyAddedOrExistingParentsToReaudit.add(parentId);
          }
        }
      }

      for (const removedId of event.removedProjectIds) {
        // Ownership transfer: removed child's orphaned files must be reclaimed by eligible ancestor
        if (
          isPathInside(proj.context.packageRoot, removedId) ||
          (proj.context.viteRoot && isPathInside(proj.context.viteRoot, removedId))
        ) {
          newlyAddedOrExistingParentsToReaudit.add(pid);
        }
      }

      this.knownProjectIds.add(pid);
    }

    for (const parentId of newlyAddedOrExistingParentsToReaudit) {
      const entry = allProjects.find((p) => p.context.projectId === parentId);
      if (entry && this.isProjectEligibleForAutoAudit(entry)) {
        this.scheduleProjectAudit(parentId, {
          delayMs: this.envDebounceMs,
          trigger: 'project_reclaim',
          forceFullRescan: true,
        });
      }
    }

    for (const projectId of event.updatedProjectIds) {
      if (newlyAddedOrExistingParentsToReaudit.has(projectId)) {
        continue;
      }
      const entry = allProjects.find((p) => p.context.projectId === projectId);
      if (!entry) {
        continue;
      }
      if (!this.isProjectEligibleForAutoAudit(entry)) {
        this.clearDiagnosticsOwnedByProject(projectId);
        continue;
      }
      this.scheduleProjectAudit(projectId, {
        delayMs: this.envDebounceMs,
        trigger: 'cache_update',
      });
    }
  }

  private handleTextDocumentChanged(doc: vscode.TextDocument): void {
    if (this.disposed || doc.uri.scheme !== 'file' || isExcludedPath(doc.uri.fsPath)) {
      return;
    }
    // Strictly inspect open .env* buffers on change (never scan JS/TS source on keystrokes)
    if (!isEnvFilePath(doc.uri.fsPath)) {
      return;
    }

    const { changed, projectId } = this.envCache.handleDocumentBufferChange(doc);
    if (changed && projectId) {
      this.scheduleProjectAudit(projectId, {
        delayMs: this.envDebounceMs,
        trigger: 'env_change',
      });
    }
  }

  private async handleDocumentSaved(doc: vscode.TextDocument): Promise<void> {
    if (this.disposed || doc.uri.scheme !== 'file' || isExcludedPath(doc.uri.fsPath)) {
      return;
    }

    if (isEnvFilePath(doc.uri.fsPath)) {
      await this.envCache.handleEnvDocumentSaved(doc);
      return;
    }

    if (
      SUPPORTED_SOURCE_LANGUAGES.has(doc.languageId) ||
      isSupportedSourceFilePath(doc.uri.fsPath)
    ) {
      await this.handleSourceDocumentSaved(doc);
    }
  }

  private async handleDocumentClosed(doc: vscode.TextDocument): Promise<void> {
    if (this.disposed || doc.uri.scheme !== 'file' || isExcludedPath(doc.uri.fsPath)) {
      return;
    }

    if (isEnvFilePath(doc.uri.fsPath)) {
      await this.envCache.handleEnvDocumentClosed(doc);
    }
  }

  private async handleSourceDocumentSaved(doc: vscode.TextDocument): Promise<void> {
    const allProjects = await this.envCache.getProjects();
    if (this.disposed || allProjects.length === 0) {
      return;
    }

    const normPath = path.normalize(doc.uri.fsPath);
    const owner = findNearestProjectForPath(
      normPath,
      allProjects.map((p) => p.context)
    );
    if (!owner) {
      return;
    }

    const entry = allProjects.find((p) => p.context.projectId === owner.projectId);
    if (!entry || !this.isProjectEligibleForAutoAudit(entry)) {
      return;
    }

    const state = this.getOrCreateProjectState(owner.projectId);
    const text = doc.getText();
    const matches = findEnvMatchesInText(text);
    const matchesSignature = computeEnvMatchesSignature(matches);

    let mtime = Date.now();
    let size = Buffer.byteLength(text, 'utf8');
    try {
      const stat = await vscode.workspace.fs.stat(doc.uri);
      mtime = stat.mtime;
      size = stat.size;
    } catch {
      // Fall back to computed size/time if stat fails
    }

    const prevCached = state.sourceCache.get(normPath);
    if (prevCached && prevCached.matchesSignature === matchesSignature) {
      // Non-reference comment/whitespace save that didn't shift any EnvMatch location: update metadata & skip audit
      state.sourceCache.set(normPath, {
        ...prevCached,
        mtime,
        size,
      });
      return;
    }

    state.sourceCache.set(normPath, {
      filePath: normPath,
      relativePath: path.relative(owner.packageRoot, normPath) || path.basename(normPath),
      mtime,
      size,
      matchesSignature,
      matches,
    });

    this.scheduleProjectAudit(owner.projectId, {
      delayMs: this.sourceSaveDebounceMs,
      trigger: 'source_save',
    });
  }

  private async handleExternalSourceFileEvent(uri: vscode.Uri, deleted: boolean): Promise<void> {
    if (
      this.disposed ||
      uri.scheme !== 'file' ||
      isExcludedPath(uri.fsPath) ||
      !isSupportedSourceFilePath(uri.fsPath)
    ) {
      return;
    }

    const allProjects = await this.envCache.getProjects();
    if (this.disposed || allProjects.length === 0) {
      return;
    }

    const normPath = path.normalize(uri.fsPath);
    const owner = findNearestProjectForPath(
      normPath,
      allProjects.map((p) => p.context)
    );
    if (!owner) {
      return;
    }

    const entry = allProjects.find((p) => p.context.projectId === owner.projectId);
    if (!entry || !this.isProjectEligibleForAutoAudit(entry)) {
      return;
    }

    const state = this.getOrCreateProjectState(owner.projectId);
    const prevCached = state.sourceCache.get(normPath);

    if (deleted) {
      state.sourceCache.delete(normPath);
      if (prevCached && prevCached.matches.length > 0) {
        this.scheduleProjectAudit(owner.projectId, {
          delayMs: this.sourceFsDebounceMs,
          trigger: 'source_fs',
        });
      }
      return;
    }

    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (prevCached && prevCached.mtime === stat.mtime && prevCached.size === stat.size) {
        return;
      }

      const raw = await vscode.workspace.fs.readFile(uri);
      const text = new TextDecoder('utf-8').decode(raw);
      const matches = findEnvMatchesInText(text);
      const matchesSignature = computeEnvMatchesSignature(matches);

      if (prevCached && prevCached.matchesSignature === matchesSignature) {
        state.sourceCache.set(normPath, {
          ...prevCached,
          mtime: stat.mtime,
          size: stat.size,
        });
        return;
      }

      state.sourceCache.set(normPath, {
        filePath: normPath,
        relativePath: path.relative(owner.packageRoot, normPath) || path.basename(normPath),
        mtime: stat.mtime,
        size: stat.size,
        matchesSignature,
        matches,
      });

      this.scheduleProjectAudit(owner.projectId, {
        delayMs: this.sourceFsDebounceMs,
        trigger: 'source_fs',
      });
    } catch {
      // Ignore transient/unreadable files
    }
  }

  private async handleWorkspaceFilesChanged(
    uris: readonly vscode.Uri[],
    kind: 'create' | 'delete'
  ): Promise<void> {
    if (this.disposed) {
      return;
    }

    for (const uri of uris) {
      if (uri.scheme !== 'file' || isExcludedPath(uri.fsPath)) {
        continue;
      }
      if (isEnvFilePath(uri.fsPath)) {
        if (kind === 'delete') {
          this.envCache.handleFileDelete(uri);
        } else {
          await this.envCache.handleFileChange(uri);
        }
      } else if (isSupportedSourceFilePath(uri.fsPath)) {
        await this.handleExternalSourceFileEvent(uri, kind === 'delete');
      }
    }
  }

  private async handleWorkspaceFilesRenamed(
    renames: readonly { readonly oldUri: vscode.Uri; readonly newUri: vscode.Uri }[]
  ): Promise<void> {
    if (this.disposed) {
      return;
    }

    for (const { oldUri, newUri } of renames) {
      if (oldUri.scheme === 'file' && !isExcludedPath(oldUri.fsPath)) {
        if (isEnvFilePath(oldUri.fsPath)) {
          this.envCache.handleFileDelete(oldUri);
        } else if (isSupportedSourceFilePath(oldUri.fsPath)) {
          await this.handleExternalSourceFileEvent(oldUri, true);
        }
      }
      if (newUri.scheme === 'file' && !isExcludedPath(newUri.fsPath)) {
        if (isEnvFilePath(newUri.fsPath)) {
          await this.envCache.handleFileChange(newUri);
        } else if (isSupportedSourceFilePath(newUri.fsPath)) {
          await this.handleExternalSourceFileEvent(newUri, false);
        }
      }
    }
  }
}
