import * as vscode from 'vscode';
import { ExtensionConfig } from '../types';

/**
 * Reads the current extension configuration from VS Code settings.
 */
export function getExtensionConfig(): ExtensionConfig {
  const config = vscode.workspace.getConfiguration('envContextualPeek');
  return {
    showValues: config.get<boolean>('showValues', false),
  };
}
