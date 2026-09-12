import * as vscode from 'vscode';
import { EnvCache } from '../env/envCache';

/**
 * Manually forces a refresh of all cached workspace environment files.
 */
export async function refreshEnv(envCache: EnvCache): Promise<void> {
  await envCache.refresh();
  const files = await envCache.getEnvFiles();
  vscode.window.showInformationMessage(
    `.env Contextual Peek: Refreshed ${files.length} environment file${files.length === 1 ? '' : 's'}.`
  );
}
