import * as vscode from 'vscode';
import { EnvCache } from '../env/envCache';
import { resolveEnvVariable } from '../env/envResolver';
import { getEnvMatchAtPosition } from '../detection/syntaxDetector';
import { getExtensionConfig } from '../config/configuration';

export class EnvHoverProvider implements vscode.HoverProvider {
  constructor(private readonly envCache: EnvCache) {}

  public async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<vscode.Hover | null> {
    const lineText = document.lineAt(position.line).text;
    const match = getEnvMatchAtPosition(lineText, position.character);

    if (!match) {
      return null;
    }

    const envFiles = await this.envCache.getEnvFiles();
    const config = getExtensionConfig();
    const resolved = resolveEnvVariable(match.key, envFiles, config.showValues);

    const md = new vscode.MarkdownString();
    md.isTrusted = true;
    md.supportHtml = false;

    // Header with variable name
    md.appendMarkdown(`### ${resolved.key}\n\n`);

    if (resolved.status === 'configured' && resolved.primaryDefinition) {
      const def = resolved.primaryDefinition;
      md.appendMarkdown(`Configured ✓  \n`);
      md.appendMarkdown(`**Source:** \`${def.relativePath || def.fileName}\`  \n`);

      if (config.showValues) {
        md.appendMarkdown(`**Value:** \`${resolved.displayValue ?? ''}\`  \n`);
      } else {
        md.appendMarkdown(`**Value:** \`${resolved.maskedValue}\` 🔒  \n`);
      }

      if (resolved.otherDefinitions.length > 0) {
        const others = resolved.otherDefinitions
          .map((d) => `\`${d.relativePath || d.fileName}\``)
          .join(', ');
        md.appendMarkdown(`**Also defined in:** ${others}  \n`);
      }

      // Safe internal command link to jump to definition line
      const commandArgs = encodeURIComponent(
        JSON.stringify([{ filePath: def.filePath, line: def.line }])
      );
      md.appendMarkdown(`\n[Open definition](command:envContextualPeek.openDefinition?${commandArgs})`);
    } else {
      md.appendMarkdown(`Not configured ⚠  \n`);
      md.appendMarkdown(`No matching definition found in workspace \`.env*\` files.`);
    }

    const range = new vscode.Range(
      position.line,
      match.startCharacter,
      position.line,
      match.endCharacter
    );

    return new vscode.Hover(md, range);
  }
}
