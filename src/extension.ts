import * as vscode from 'vscode';
import { EnvCache } from './env/envCache';
import { EnvHoverProvider } from './providers/envHoverProvider';
import { EnvDefinitionProvider } from './providers/envDefinitionProvider';
import { openEnvFile } from './commands/openEnvFile';
import { refreshEnv } from './commands/refreshEnv';
import { openDefinition } from './commands/openDefinition';

export const DOCUMENT_SELECTORS: vscode.DocumentSelector = [
  { language: 'javascript', scheme: 'file' },
  { language: 'typescript', scheme: 'file' },
  { language: 'javascriptreact', scheme: 'file' },
  { language: 'typescriptreact', scheme: 'file' },
];

export function activate(context: vscode.ExtensionContext): void {
  const envCache = new EnvCache();
  envCache.registerWatchers(context);

  // Register Hover and Definition Providers
  const hoverProvider = new EnvHoverProvider(envCache);
  const definitionProvider = new EnvDefinitionProvider(envCache);

  context.subscriptions.push(
    vscode.languages.registerHoverProvider(DOCUMENT_SELECTORS, hoverProvider),
    vscode.languages.registerDefinitionProvider(DOCUMENT_SELECTORS, definitionProvider)
  );

  // Register User-Facing Commands
  context.subscriptions.push(
    vscode.commands.registerCommand('envContextualPeek.openEnvFile', () => openEnvFile(envCache)),
    vscode.commands.registerCommand('envContextualPeek.refresh', () => refreshEnv(envCache)),
    vscode.commands.registerCommand('envContextualPeek.openDefinition', (args) => openDefinition(args))
  );

  // Initial scan in background
  envCache.refresh().catch(() => {
    // Non-fatal if initial scan fails (e.g. empty workspace)
  });
}

export function deactivate(): void {
  // Clean up any remaining resources
}
