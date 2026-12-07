import * as vscode from 'vscode';
import * as path from 'path';
import { decodeMissingTemplateCode } from '../audit/contractAuditor';
import { EnvCache } from '../env/envCache';
import type { ContractAuditManager } from '../audit/contractAuditManager';

/**
 * Provides safe Quick Fixes for missing-from-template diagnostics.
 * Appends `KEY=` with an empty placeholder; never copies or exposes secret values.
 */
export class EnvContractCodeActionProvider implements vscode.CodeActionProvider {
  public static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  public provideCodeActions(
    _document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];

    for (const diag of context.diagnostics) {
      if (diag.source !== 'env-contextual-peek') {
        continue;
      }

      const decoded = decodeMissingTemplateCode(diag.code);
      if (!decoded) {
        continue;
      }

      const templateUri = vscode.Uri.file(decoded.templatePath);
      if (!vscode.workspace.getWorkspaceFolder(templateUri)) {
        continue;
      }

      const templateName = path.basename(decoded.templatePath);
      if (!templateName.startsWith('.env')) {
        continue;
      }

      const action = new vscode.CodeAction(
        `Add '${decoded.key}=' placeholder to ${templateName}`,
        vscode.CodeActionKind.QuickFix
      );
      action.diagnostics = [diag];
      action.isPreferred = false;

      // Defer building exact line insertion via command or eager WorkspaceEdit if document can be inspected
      action.command = {
        command: 'envContextualPeek.insertTemplatePlaceholder',
        title: `Add '${decoded.key}=' placeholder to ${templateName}`,
        arguments: [{ key: decoded.key, templatePath: decoded.templatePath }],
      };

      actions.push(action);
    }

    return actions;
  }
}

/**
 * Executes a safe placeholder insertion (`KEY=`) into an existing workspace template file.
 * Never creates new files, never deletes entries, and never copies secret values.
 */
export async function insertTemplatePlaceholder(
  args?: unknown,
  deps?: { envCache?: EnvCache; auditManager?: ContractAuditManager }
): Promise<boolean> {
  if (!args || typeof args !== 'object') {
    return false;
  }

  const { key, templatePath } = args as { key?: unknown; templatePath?: unknown };
  if (
    typeof key !== 'string' ||
    !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) ||
    typeof templatePath !== 'string'
  ) {
    return false;
  }

  const templateUri = vscode.Uri.file(templatePath);
  if (!vscode.workspace.getWorkspaceFolder(templateUri)) {
    vscode.window.showWarningMessage('Refusing to modify template outside workspace folders.');
    return false;
  }

  if (!path.basename(templatePath).startsWith('.env')) {
    return false;
  }

  try {
    const doc = await vscode.workspace.openTextDocument(templateUri);
    const fullText = doc.getText();
    // Prevent duplicate insertion if already added
    const existingLineRegex = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`, 'm');
    if (existingLineRegex.test(fullText)) {
      return false;
    }

    const lastLineIdx = Math.max(0, doc.lineCount - 1);
    const lastLineText = doc.lineAt(lastLineIdx).text;
    const insertPos = new vscode.Position(lastLineIdx, lastLineText.length);
    const prefix = fullText.length > 0 && !fullText.endsWith('\n') ? '\n' : '';
    const edit = new vscode.WorkspaceEdit();
    edit.insert(templateUri, insertPos, `${prefix}${key}=\n`);

    const applied = await vscode.workspace.applyEdit(edit);
    if (!applied) {
      return false;
    }

    if (deps?.envCache) {
      const normTemplatePath = path.normalize(templatePath);
      const openDocs = Array.isArray(vscode.workspace.textDocuments)
        ? vscode.workspace.textDocuments
        : [];
      const updatedDoc =
        openDocs.find(
          (d) => d.uri?.scheme === 'file' && path.normalize(d.uri.fsPath) === normTemplatePath
        ) ?? (await vscode.workspace.openTextDocument(templateUri));

      const { projectId } = deps.envCache.handleDocumentBufferChange(updatedDoc);
      if (deps.auditManager) {
        const resolvedProjectId =
          projectId ??
          (await deps.envCache.getProjectForDocument(normTemplatePath))?.context.projectId;
        if (resolvedProjectId) {
          deps.auditManager.scheduleProjectAudit(resolvedProjectId, {
            delayMs: deps.auditManager.getQuickFixDebounceMs(),
            trigger: 'quickfix',
          });
        }
      }
    }

    return true;
  } catch {
    vscode.window.showErrorMessage(`Unable to update template file: ${path.basename(templatePath)}`);
    return false;
  }
}
