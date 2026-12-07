import * as vscode from 'vscode';
import { EnvCache } from './env/envCache';
import { EnvHoverProvider } from './providers/envHoverProvider';
import { EnvDefinitionProvider } from './providers/envDefinitionProvider';
import { EnvCompletionProvider } from './providers/envCompletionProvider';
import {
  EnvContractCodeActionProvider,
  insertTemplatePlaceholder,
} from './providers/envCodeActionProvider';
import { openEnvFile } from './commands/openEnvFile';
import { refreshEnv } from './commands/refreshEnv';
import { openDefinition } from './commands/openDefinition';
import { selectContext } from './commands/selectContext';
import { runContractAudit } from './commands/runContractAudit';
import { ContractAuditManager } from './audit/contractAuditManager';

export const DOCUMENT_SELECTORS: vscode.DocumentSelector = [
  { language: 'javascript', scheme: 'file' },
  { language: 'typescript', scheme: 'file' },
  { language: 'javascriptreact', scheme: 'file' },
  { language: 'typescriptreact', scheme: 'file' },
];

export function activate(context: vscode.ExtensionContext): void {
  const envCache = new EnvCache(context.workspaceState);
  envCache.registerWatchers(context);

  const diagnosticCollection = vscode.languages.createDiagnosticCollection(
    'env-contextual-peek'
  );
  const auditOutputChannel = vscode.window.createOutputChannel(
    '.env Contextual Peek Audit'
  );
  const auditManager = new ContractAuditManager(envCache, diagnosticCollection);
  auditManager.registerListeners(context);
  context.subscriptions.push(diagnosticCollection, auditOutputChannel);

  // Register Hover, Definition, Completion, and Code Action Providers
  const hoverProvider = new EnvHoverProvider(envCache);
  const definitionProvider = new EnvDefinitionProvider(envCache);
  const completionProvider = new EnvCompletionProvider(envCache);
  const codeActionProvider = new EnvContractCodeActionProvider();

  context.subscriptions.push(
    vscode.languages.registerHoverProvider(DOCUMENT_SELECTORS, hoverProvider),
    vscode.languages.registerDefinitionProvider(DOCUMENT_SELECTORS, definitionProvider),
    vscode.languages.registerCompletionItemProvider(
      DOCUMENT_SELECTORS,
      completionProvider,
      '.',
      '"',
      "'",
      '`'
    ),
    vscode.languages.registerCodeActionsProvider(DOCUMENT_SELECTORS, codeActionProvider, {
      providedCodeActionKinds: EnvContractCodeActionProvider.providedCodeActionKinds,
    })
  );

  // Register Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('envContextualPeek.openEnvFile', () =>
      openEnvFile(envCache)
    ),
    vscode.commands.registerCommand('envContextualPeek.refresh', () =>
      refreshEnv(envCache)
    ),
    vscode.commands.registerCommand('envContextualPeek.openDefinition', (args) =>
      openDefinition(args)
    ),
    vscode.commands.registerCommand('envContextualPeek.selectContext', () =>
      selectContext(envCache)
    ),
    vscode.commands.registerCommand('envContextualPeek.runContractAudit', () =>
      runContractAudit(envCache, auditManager, auditOutputChannel)
    ),
    vscode.commands.registerCommand('envContextualPeek.insertTemplatePlaceholder', (args) =>
      insertTemplatePlaceholder(args, { envCache, auditManager })
    )
  );

  // Initial scan in background (safe concurrency handled via refreshPromise)
  envCache.refresh().catch(() => {
    // Non-fatal if initial scan fails (e.g. empty workspace)
  });
}

export function deactivate(): void {
  // Subscriptions registered on context are automatically disposed by VS Code
}
