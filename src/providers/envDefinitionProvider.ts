import * as vscode from 'vscode';
import { EnvCache } from '../env/envCache';
import { resolveEnvVariableForContext } from '../env/envResolver';
import { getEnvMatchAtPositionInText } from '../detection/syntaxDetector';

/**
 * Definition provider allowing F12 / Cmd-Click navigation directly to the winning .env file definition
 * within the document's active project context.
 */
export class EnvDefinitionProvider implements vscode.DefinitionProvider {
  constructor(private readonly envCache: EnvCache) {}

  public async provideDefinition(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<vscode.Definition | null> {
    const docText = typeof document.getText === 'function'
      ? document.getText()
      : document.lineAt(position.line).text;
    const matchLine = typeof document.getText === 'function' ? position.line : 0;

    const match = getEnvMatchAtPositionInText(docText, matchLine, position.character);
    if (!match) {
      return null;
    }

    const projectEntry = await this.envCache.getProjectForDocument(document.uri.fsPath);
    if (!projectEntry || projectEntry.context.resolutionReadiness !== 'ready') {
      return null;
    }

    const resolved = resolveEnvVariableForContext(
      match.key,
      projectEntry.context,
      projectEntry.envFiles,
      false
    );

    if (resolved.status === 'configured' && resolved.primaryDefinition) {
      const def = resolved.primaryDefinition;
      const targetUri = vscode.Uri.file(def.filePath);
      const targetPos = new vscode.Position(def.line, 0);
      return new vscode.Location(targetUri, targetPos);
    }

    return null;
  }
}
