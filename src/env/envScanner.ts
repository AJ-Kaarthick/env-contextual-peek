import * as vscode from 'vscode';
import * as path from 'path';
import { EnvFile } from '../types';
import { parseEnvContentDetailed } from './envParser';
import { getFilePrecedenceTier } from './envResolver';
import { isConventionalTemplateFile } from './envClassifier';

export const ENV_GLOB_INCLUDE = '**/.env*';
export const ENV_GLOB_EXCLUDE = '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/coverage/**,**/.next/**,**/.nuxt/**,**/.cache/**,**/.turbo/**}';

/**
 * Scans the workspace for .env* files, parsing and returning them as EnvFile records.
 */
export async function scanWorkspaceEnvFiles(): Promise<EnvFile[]> {
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length === 0) {
    return [];
  }

  const uris = await vscode.workspace.findFiles(ENV_GLOB_INCLUDE, ENV_GLOB_EXCLUDE);
  const envFiles: EnvFile[] = [];

  for (const uri of uris) {
    const envFile = await parseEnvFileUri(uri);
    if (envFile) {
      envFiles.push(envFile);
    }
  }

  return envFiles;
}

/**
 * Reads and parses a single .env* file URI into an EnvFile object.
 */
export async function parseEnvFileUri(uri: vscode.Uri): Promise<EnvFile | null> {
  try {
    const stat = await vscode.workspace.fs.stat(uri);
    const rawBytes = await vscode.workspace.fs.readFile(uri);
    const content = new TextDecoder('utf-8').decode(rawBytes);

    const filePath = uri.fsPath;
    const fileName = path.basename(filePath);
    const relativePath = vscode.workspace.asRelativePath(uri, false);
    const tier = getFilePrecedenceTier(fileName);

    const parsed = parseEnvContentDetailed(content, {
      filePath,
      fileName,
      relativePath,
      tier,
    });

    return {
      filePath,
      fileName,
      relativePath,
      tier,
      mtime: stat.mtime,
      isConventionalTemplate: isConventionalTemplateFile(fileName),
      variables: parsed.variables,
      duplicates: parsed.duplicates,
      allOccurrences: parsed.allOccurrences,
    };
  } catch {
    // Malformed or unreadable file: return null gracefully without crashing
    return null;
  }
}
