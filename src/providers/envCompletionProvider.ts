import * as vscode from 'vscode';
import { EnvCache } from '../env/envCache';
import {
  getParticipatingEnvFilesForContext,
} from '../env/envResolver';
import { analyzeClientExposure } from '../security/exposureAnalyzer';
import { EnvMatch } from '../types';

const COMPLETION_TRIGGER_REGEX = /(?:(process\.env)|(import\.meta\.env))(?:\.([A-Za-z0-9_]*)|\[\s*["'`]([A-Za-z0-9_]*))$/;

export class EnvCompletionProvider implements vscode.CompletionItemProvider {
  constructor(private readonly envCache: EnvCache) {}

  public async provideCompletionItems(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<vscode.CompletionItem[] | vscode.CompletionList> {
    const linePrefix = document.lineAt(position.line).text.slice(0, position.character);

    // Quick guard against obvious single-line comments
    const trimmed = linePrefix.trimStart();
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      return [];
    }

    const triggerMatch = COMPLETION_TRIGGER_REGEX.exec(linePrefix);
    if (!triggerMatch) {
      return [];
    }

    const prefixType: 'process.env' | 'import.meta.env' = triggerMatch[1]
      ? 'process.env'
      : 'import.meta.env';

    const entry = await this.envCache.getProjectForDocument(document.uri.fsPath);
    if (!entry) {
      return [];
    }

    const { context, envFiles } = entry;

    // Keep completion empty until a loader/context is ready (never assert candidates on plain Node or unresolved ambiguity)
    if (context.resolutionReadiness !== 'ready') {
      return [];
    }

    const participating = getParticipatingEnvFilesForContext(context, envFiles);
    if (participating.length === 0) {
      return [];
    }

    const seenKeys = new Map<string, { sourceFile: string; reason: string; isAssumed: boolean }>();
    const isAssumed = context.contextSource === 'manual_assumed_convention';

    for (const part of participating) {
      for (const [key] of part.file.variables) {
        if (!seenKeys.has(key)) {
          seenKeys.set(key, {
            sourceFile: part.file.relativePath || part.file.fileName,
            reason: part.inclusionReason,
            isAssumed,
          });
        }
      }
    }

    const items: vscode.CompletionItem[] = [];
    for (const [key, info] of seenKeys.entries()) {
      const item = new vscode.CompletionItem(key, vscode.CompletionItemKind.Variable);
      const modeTag = context.mode ? `${context.framework} · ${context.mode}` : context.framework;

      // Synthetic EnvMatch for exposure classification (never includes raw values!)
      const syntheticMatch: EnvMatch = {
        key,
        fullExpression: `${prefixType}.${key}`,
        prefix: prefixType,
        accessKind: triggerMatch[0].includes('[') ? 'bracket' : 'dot',
        startLine: position.line,
        startCharacter: position.character,
        endLine: position.line,
        endCharacter: position.character,
      };
      const exposure = analyzeClientExposure(syntheticMatch, context);
      const exposureBadge =
        exposure.classification === 'sensitive_name_exposed'
          ? ' ⚠ sensitive-name client exposure'
          : exposure.classification === 'public_variable'
            ? ' (client-exposed)'
            : '';

      item.detail = info.isAssumed
        ? `${info.sourceFile} [Assumed convention]${exposureBadge}`
        : `${info.sourceFile} (${modeTag})${exposureBadge}`;

      const docLines = [
        `Project: ${context.projectName}`,
        `Source file: ${info.sourceFile} (${info.reason})`,
        info.isAssumed
          ? 'Note: Manually assumed convention (.env.local > .env) — not confirmed runtime behaviour.'
          : 'Note: File-defined key; external OS/CI process.env values take precedence at runtime.',
      ];
      if (exposure.reason) {
        docLines.push(`Exposure: ${exposure.reason}`);
      }
      // Strictly NO raw values in completion documentation or detail!
      item.documentation = docLines.join('\n\n');
      items.push(item);
    }

    return items;
  }
}
