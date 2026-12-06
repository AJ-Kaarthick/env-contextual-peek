import * as vscode from 'vscode';
import * as path from 'path';
import { EnvCache } from '../env/envCache';
import { ScannedProjectEntry } from '../env/envScanner';
import {
  encodeMissingTemplateCode,
  runContractAuditAnalysis,
  scanProjectSourceReferences,
} from '../audit/contractAuditor';
import { EnvFile } from '../types';

/**
 * Runs a bounded, cancellable Environment Contract Audit on a selected project.
 * Never logs or prints raw secret values.
 */
export async function runContractAudit(
  envCache: EnvCache,
  diagnosticCollection: vscode.DiagnosticCollection,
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
    if (context.selectedTemplatePath) {
      selectedTemplate = templateFiles.find(
        (t) => t.filePath === context.selectedTemplatePath
      );
    }

    const templateItems = templateFiles.map((t) => ({
      label: `$(file-code) ${t.fileName}`,
      description: t.relativePath,
      detail: `${t.variables.size} key(s)`,
      file: t,
    }));

    const pickedTemplate = await vscode.window.showQuickPick(templateItems, {
      placeHolder: `Multiple templates found in ${context.projectName}. Select contract template:`,
      matchOnDescription: true,
    });
    if (!pickedTemplate) {
      return;
    }
    selectedTemplate = pickedTemplate.file;

    await envCache.setProjectOverride(context.packageRoot, {
      ...envCache.getPersistedOverrides()[path.normalize(context.packageRoot)],
      selectedTemplatePath: selectedTemplate.filePath,
    });
  }

  const auditResult = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: `.env Contextual Peek: Auditing ${context.projectName}...`,
      cancellable: true,
    },
    async (_progress, token) => {
      const scanRes = await scanProjectSourceReferences(context.packageRoot, token);
      if (scanRes.cancelled) {
        return null;
      }

      return runContractAuditAnalysis({
        context,
        projectEnvFiles: envFiles,
        selectedTemplate,
        sourceReferences: scanRes.references,
        scannedFileCount: scanRes.scannedFileCount,
        skippedLargeFiles: scanRes.skippedLargeFiles,
        truncatedByLimit: scanRes.truncatedByLimit,
      });
    }
  );

  if (!auditResult) {
    vscode.window.showInformationMessage('.env Contextual Peek: Contract Audit cancelled.');
    return;
  }

  // Publish findings to DiagnosticCollection grouped by file URI
  diagnosticCollection.clear();
  const diagsByPath = new Map<string, vscode.Diagnostic[]>();

  for (const finding of auditResult.findings) {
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

    const list = diagsByPath.get(finding.filePath) ?? [];
    list.push(diag);
    diagsByPath.set(finding.filePath, list);
  }

  for (const [filePath, diags] of diagsByPath.entries()) {
    diagnosticCollection.set(vscode.Uri.file(filePath), diags);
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
