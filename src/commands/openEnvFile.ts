import * as vscode from 'vscode';
import { EnvCache } from '../env/envCache';

interface EnvQuickPickItem extends vscode.QuickPickItem {
  filePath: string;
}

/**
 * Shows a QuickPick of all discovered .env* files in the workspace grouped by project and role.
 */
export async function openEnvFile(envCache: EnvCache): Promise<void> {
  const projects = await envCache.getProjects();
  const items: EnvQuickPickItem[] = [];

  if (projects.length > 0) {
    for (const proj of projects) {
      for (const file of proj.envFiles) {
        const roleTag = file.isConventionalTemplate ? 'Template / Contract' : 'Environment file';
        items.push({
          label: `$(file-code) ${file.fileName}`,
          description: `${proj.context.projectName} · ${file.relativePath}`,
          detail: `${roleTag} · ${file.variables.size} variable${file.variables.size === 1 ? '' : 's'} defined`,
          filePath: file.filePath,
        });
      }
    }
  } else {
    const envFiles = await envCache.getEnvFiles();
    for (const file of envFiles) {
      items.push({
        label: `$(file-code) ${file.fileName}`,
        description: file.relativePath,
        detail: `${file.variables.size} variable${file.variables.size === 1 ? '' : 's'} defined`,
        filePath: file.filePath,
      });
    }
  }

  if (items.length === 0) {
    vscode.window.showInformationMessage('No .env files found in the current workspace.');
    return;
  }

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
