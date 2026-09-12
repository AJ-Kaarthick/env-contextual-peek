import * as vscode from 'vscode';
import { EnvFile } from '../types';
import { ENV_GLOB_INCLUDE, parseEnvFileUri, scanWorkspaceEnvFiles } from './envScanner';

export class EnvCache {
  private cache = new Map<string, EnvFile>();
  private isInitialized = false;
  private isScanning = false;

  /**
   * Returns all cached EnvFiles, initializing the cache if not yet loaded.
   */
  public async getEnvFiles(): Promise<EnvFile[]> {
    if (!this.isInitialized && !this.isScanning) {
      await this.refresh();
    }
    return Array.from(this.cache.values());
  }

  /**
   * Resets and re-scans all .env* files in the workspace.
   */
  public async refresh(): Promise<void> {
    this.isScanning = true;
    try {
      this.cache.clear();
      const files = await scanWorkspaceEnvFiles();
      for (const file of files) {
        this.cache.set(file.filePath, file);
      }
      this.isInitialized = true;
    } finally {
      this.isScanning = false;
    }
  }

  /**
   * Handles a file created or updated event.
   */
  public async handleFileChange(uri: vscode.Uri): Promise<void> {
    const envFile = await parseEnvFileUri(uri);
    if (envFile) {
      this.cache.set(envFile.filePath, envFile);
    } else {
      this.cache.delete(uri.fsPath);
    }
  }

  /**
   * Handles a file deleted event.
   */
  public handleFileDelete(uri: vscode.Uri): void {
    this.cache.delete(uri.fsPath);
  }

  /**
   * Registers filesystem watchers and workspace folder listeners.
   */
  public registerWatchers(context: vscode.ExtensionContext): void {
    const watcher = vscode.workspace.createFileSystemWatcher(ENV_GLOB_INCLUDE);

    watcher.onDidCreate((uri) => this.handleFileChange(uri), this, context.subscriptions);
    watcher.onDidChange((uri) => this.handleFileChange(uri), this, context.subscriptions);
    watcher.onDidDelete((uri) => this.handleFileDelete(uri), this, context.subscriptions);
    context.subscriptions.push(watcher);

    vscode.workspace.onDidChangeWorkspaceFolders(
      () => this.refresh(),
      this,
      context.subscriptions
    );
  }
}
