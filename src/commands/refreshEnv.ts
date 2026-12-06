import * as vscode from 'vscode';
import { EnvCache } from '../env/envCache';

/**
 * Manually forces a refresh of all cached workspace projects and environment files.
 */
export async function refreshEnv(envCache: EnvCache): Promise<void> {
  await envCache.refresh();
  const [projects, files] = await Promise.all([envCache.getProjects(), envCache.getEnvFiles()]);
  vscode.window.showInformationMessage(
    `.env Contextual Peek: Refreshed ${files.length} environment file${files.length === 1 ? '' : 's'} across ${projects.length} project${projects.length === 1 ? '' : 's'}.`
  );
}
