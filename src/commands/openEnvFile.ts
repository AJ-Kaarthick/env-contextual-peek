import * as vscode from 'vscode';
import { EnvCache } from '../env/envCache';

interface EnvQuickPickItem extends vscode.QuickPickItem {
  filePath: string;
}

/**
 * Shows a QuickPick of all discovered .env* files in the workspace and opens the selected one.
 */
export async function openEnvFile(envCache: EnvCache): Promise<void> {
  const envFiles = await envCache.getEnvFiles();

  if (envFiles.length === 0) {
    vscode.window.showInformationMessage('No .env files found in the current workspace.');
    return;
  }

  const items: EnvQuickPickItem[] = envFiles.map((file) => ({
    label: `$(file-code) ${file.fileName}`,
    description: file.relativePath,
    detail: `${file.variables.size} variable${file.variables.size === 1 ? '' : 's'} defined`,
    filePath: file.filePath,
  }));

  const selected = await vscode.window.showQuickPick(items, {
    placeHolder: 'Select an environment file to open',
    matchOnDescription: true,
    matchOnDetail: true,
  });

  if (selected) {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(selected.filePath));
    await vscode.window.showTextDocument(doc);
  }
}
