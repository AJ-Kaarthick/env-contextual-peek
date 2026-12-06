import * as vscode from 'vscode';
import * as path from 'path';

export interface OpenDefinitionArgs {
  filePath: string;
  line: number;
}

/**
 * Validates and safely opens a .env* definition location.
 * Implements strict security validation to prevent arbitrary execution or opening
 * non-workspace files.
 */
export async function openDefinition(args?: unknown): Promise<void> {
  if (!args || typeof args !== 'object') {
    return;
  }

  const { filePath, line } = args as Partial<OpenDefinitionArgs>;

  if (
    typeof filePath !== 'string' ||
    typeof line !== 'number' ||
    !Number.isInteger(line) ||
    line < 0
  ) {
    return;
  }

  const fileUri = vscode.Uri.file(filePath);

  // Security Check 1: Must belong to one of the current workspace folders
  const workspaceFolder = vscode.workspace.getWorkspaceFolder(fileUri);
  if (!workspaceFolder) {
    vscode.window.showWarningMessage('Refusing to open file outside workspace folders.');
    return;
  }

  // Security Check 2: Must be an environment file (.env*)
  const baseName = path.basename(filePath);
  if (!baseName.startsWith('.env')) {
    vscode.window.showWarningMessage('Refusing to open non-environment file.');
    return;
  }

  try {
    const document = await vscode.workspace.openTextDocument(fileUri);
    const validLine = Math.min(line, Math.max(0, document.lineCount - 1));
    const position = new vscode.Position(validLine, 0);

    const editor = await vscode.window.showTextDocument(document, {
      preview: true,
      selection: new vscode.Range(position, position),
    });

    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
  } catch {
    vscode.window.showErrorMessage(`Unable to open environment file: ${baseName}`);
  }
}
