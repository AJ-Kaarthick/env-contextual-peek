import * as vscode from 'vscode';
import { EnvCache } from '../env/envCache';
import { resolveEnvVariable } from '../env/envResolver';
import { getEnvMatchAtPosition } from '../detection/syntaxDetector';

/**
 * Definition provider allowing F12 / Cmd-Click navigation directly to the .env file definition.
 */
export class EnvDefinitionProvider implements vscode.DefinitionProvider {
  constructor(private readonly envCache: EnvCache) {}

  public async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<vscode.Definition | null> {
    const lineText = document.lineAt(position.line).text;
    const match = getEnvMatchAtPosition(lineText, position.character);

    if (!match) {
      return null;
    }

    const envFiles = await this.envCache.getEnvFiles();
    const resolved = resolveEnvVariable(match.key, envFiles, false);

    if (resolved.status === 'configured' && resolved.primaryDefinition) {
      const def = resolved.primaryDefinition;
      const targetUri = vscode.Uri.file(def.filePath);
      const targetPos = new vscode.Position(def.line, 0);
      return new vscode.Location(targetUri, targetPos);
    }

    return null;
  }
}
