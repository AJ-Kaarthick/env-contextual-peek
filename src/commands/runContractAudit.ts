import * as vscode from 'vscode';
import * as path from 'path';
import { EnvCache } from '../env/envCache';
import { ScannedProjectEntry } from '../env/envScanner';
import { ContractAuditManager } from '../audit/contractAuditManager';
import { EnvFile } from '../types';

/**
 * Runs a bounded, cancellable manual Environment Contract Audit (force-refresh)
 * on a selected project. Never clears sibling project diagnostics and never prints raw secret values.
 */
export async function runContractAudit(
  envCache: EnvCache,
  auditManager: ContractAuditManager,
  outputChannel: vscode.OutputChannel
): Promise<void> {
  const projects = await envCache.getProjects();
  if (projects.length === 0) {
    vscode.window.showInformationMessage(
      '.env Contextual Peek: No workspace projects found to audit.'
    );
    return;
  }

  let targetProject: ScannedProjectEntry | undefined;
  const activeUri = vscode.window.activeTextEditor?.document.uri;

  if (projects.length === 1) {
    targetProject = projects[0];
  } else {
    const activeProj = activeUri
      ? await envCache.getProjectForDocument(activeUri.fsPath)
      : undefined;

    const projItems = projects.map((entry) => ({
      label: `${activeProj?.context.projectId === entry.context.projectId ? '$(check) ' : ''}${entry.context.projectName}`,
      description: path.relative(entry.context.workspaceRoot, entry.context.packageRoot) || '.',
      detail: `${entry.context.framework}${entry.context.mode ? ` · ${entry.context.mode}` : ''} · ${entry.envFiles.length} env file(s)`,
      entry,
    }));

    const picked = await vscode.window.showQuickPick(projItems, {
      placeHolder: 'Select project for Environment Contract Audit',
      matchOnDescription: true,
    });
    if (!picked) {
      return;
    }
    targetProject = picked.entry;
  }

  const { context, envFiles } = targetProject;
  const templateFiles = envFiles.filter((f) => f.isConventionalTemplate);

  let selectedTemplate: EnvFile | undefined;
  if (templateFiles.length === 1) {
    selectedTemplate = templateFiles[0];
  } else if (templateFiles.length > 1) {
    const savedNormPath = context.selectedTemplatePath
      ? path.normalize(context.selectedTemplatePath)
      : undefined;

    const templateItems = templateFiles.map((t) => {
      const isCurrent = savedNormPath !== undefined && path.normalize(t.filePath) === savedNormPath;
      return {
        label: `${isCurrent ? '$(check) ' : '$(file-code) '}${t.fileName}`,
        description: t.relativePath,
        detail: `${t.variables.size} key(s)${isCurrent ? ' · Currently selected' : ''}`,
        file: t,
      };
    });

    const pickedTemplate = await vscode.window.showQuickPick(templateItems, {
      placeHolder: `Multiple templates found in ${context.projectName}. Select contract template:`,
      matchOnDescription: true,
    });
    if (!pickedTemplate) {
      return;
    }
    selectedTemplate = pickedTemplate.file;

    if (savedNormPath !== path.normalize(selectedTemplate.filePath)) {
      await envCache.setProjectOverride(context.packageRoot, {
        ...envCache.getPersistedOverrides()[path.normalize(context.packageRoot)],
        selectedTemplatePath: selectedTemplate.filePath,
      });
    }
  }

  const auditResult = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `.env Contextual Peek: Auditing ${context.projectName}...`,
      cancellable: true,
    },
    async (_progress, token) =>
      auditManager.runProjectAudit(context.projectId, {
        mode: 'manual',
        selectedTemplate,
        forceFullRescan: true,
        outputChannel,
        cancellationToken: token,
      })
  );

  if (!auditResult) {
    vscode.window.showInformationMessage('.env Contextual Peek: Contract Audit cancelled.');
    return;
  }

  // Write sanitized summary to OutputChannel (ZERO raw secret values!)
  outputChannel.clear();
  outputChannel.appendLine(`=== .env Contextual Peek — Environment Contract Audit ===`);
  outputChannel.appendLine(`Project: ${context.projectName} (${context.packageRoot})`);
  outputChannel.appendLine(
    `Context: ${context.framework}${context.mode ? ` (${context.mode})` : ''} · ${context.resolutionReadiness}`
  );
  outputChannel.appendLine(
    `Template: ${selectedTemplate ? selectedTemplate.relativePath || selectedTemplate.fileName : 'None found'}`
  );
  outputChannel.appendLine(
    `Source files scanned: ${auditResult.scannedFileCount}${auditResult.truncatedByLimit ? ' (truncated at limit)' : ''}${auditResult.skippedLargeFiles > 0 ? ` · ${auditResult.skippedLargeFiles} large file(s) skipped` : ''}`
  );
  outputChannel.appendLine(`Findings: ${auditResult.findings.length}`);
  outputChannel.appendLine('');

  for (const f of auditResult.findings) {
    outputChannel.appendLine(
      `[${f.severity.toUpperCase()}] ${f.relativePath}:${f.line + 1} (${f.kind}) — ${f.message}`
    );
  }

  if (auditResult.findings.length === 0) {
    vscode.window.showInformationMessage(
      `.env Contextual Peek: Audit passed with 0 findings across ${auditResult.scannedFileCount} source files.`
    );
  } else {
    outputChannel.show(true);
    vscode.window.showInformationMessage(
      `.env Contextual Peek: Contract Audit reported ${auditResult.findings.length} finding(s). See Problems panel or Output channel.`
    );
  }
}
