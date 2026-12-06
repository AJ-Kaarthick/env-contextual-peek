import * as vscode from 'vscode';
import * as path from 'path';
import { EnvCache } from '../env/envCache';
import { MASKED_VALUE, resolveEnvVariableForContext } from '../env/envResolver';
import { getEnvMatchAtPositionInText } from '../detection/syntaxDetector';
import { getExtensionConfig } from '../config/configuration';
import { analyzeClientExposure } from '../security/exposureAnalyzer';
import { EnvironmentContext } from '../types';

export class EnvHoverProvider implements vscode.HoverProvider {
  constructor(private readonly envCache: EnvCache) {}

  public async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position
  ): Promise<vscode.Hover | null> {
    const hasFullDoc = typeof document.getText === 'function';
    const docText = hasFullDoc
      ? document.getText()
      : document.lineAt(position.line).text;
    const matchLine = hasFullDoc ? position.line : 0;

    const match = getEnvMatchAtPositionInText(docText, matchLine, position.character);
    if (!match) {
      return null;
    }

    const config = getExtensionConfig();
    const projectEntry = await this.envCache.getProjectForDocument(document.uri.fsPath);

    const md = new vscode.MarkdownString();
    md.isTrusted = {
      enabledCommands: ['envContextualPeek.openDefinition', 'envContextualPeek.selectContext'],
    };
    md.supportHtml = false;

    md.appendMarkdown(`### ${escapeMarkdownText(match.key)}\n\n`);

    if (!projectEntry) {
      md.appendMarkdown(`No enclosing project environment context found.  \n`);
      md.appendMarkdown(
        `[Select Environment Context](command:envContextualPeek.selectContext)`
      );
      return new vscode.Hover(md, toVscodeRange(hasFullDoc, position.line, match));
    }

    const { context, envFiles } = projectEntry;
    const resolved = resolveEnvVariableForContext(
      match.key,
      context,
      envFiles,
      config.showValues
    );
    const exposure = analyzeClientExposure(match, context);

    // Context provenance header
    md.appendMarkdown(`**Context:** ${formatContextBadge(context)}  \n`);
    if (context.framework === 'vite' && context.viteRoot) {
      const rootDisp = path.relative(context.workspaceRoot, context.viteRoot) || '.';
      const envDirDisp = context.envDir
        ? path.relative(context.workspaceRoot, context.envDir) || '.'
        : 'disabled';
      md.appendMarkdown(
        `**Vite Root:** \`${escapeInlineCode(rootDisp)}\` · **envDir:** \`${escapeInlineCode(envDirDisp)}\`  \n`
      );
    }

    // Readiness-specific body
    if (context.resolutionReadiness === 'unresolved_no_loader') {
      md.appendMarkdown(`No automatic \`.env\` loader detected ⚠  \n`);
      md.appendMarkdown(
        `Plain Node.js does not automatically load \`.env\` files.  \n`
      );
      if (resolved.candidateDefinitions && resolved.candidateDefinitions.length > 0) {
        const candidates = resolved.candidateDefinitions
          .map((d) => `\`${escapeInlineCode(d.relativePath || d.fileName)}\``)
          .join(', ');
        md.appendMarkdown(`**Candidate files (not confirmed loaded):** ${candidates}  \n`);
        md.appendMarkdown(`**Value:** \`${MASKED_VALUE}\` 🔒  \n`);
      }
      if (resolved.templateDefinitions && resolved.templateDefinitions.length > 0) {
        const templates = resolved.templateDefinitions
          .map((d) => `\`${escapeInlineCode(d.relativePath || d.fileName)}\``)
          .join(', ');
        md.appendMarkdown(`**Declared in template:** ${templates}  \n`);
      }
      md.appendMarkdown(
        `\n[Select Environment Context](command:envContextualPeek.selectContext)`
      );
    } else if (context.resolutionReadiness === 'unresolved_ambiguity') {
      md.appendMarkdown(`Environment context unresolved ⚠  \n`);
      md.appendMarkdown(
        `Multiple candidate modes or loader scripts exist; no single runtime winner is asserted.  \n`
      );
      if (context.suggestedMode) {
        md.appendMarkdown(
          `**Suggested convention:** \`${escapeInlineCode(context.suggestedMode)}\` *(suggestion only — not active)*  \n`
        );
      }
      if (resolved.candidateDefinitions && resolved.candidateDefinitions.length > 0) {
        const candidates = resolved.candidateDefinitions
          .map((d) => `\`${escapeInlineCode(d.relativePath || d.fileName)}\``)
          .join(', ');
        md.appendMarkdown(`**Found in candidate files:** ${candidates}  \n`);
      }
      md.appendMarkdown(
        `\n[Select Environment Context](command:envContextualPeek.selectContext)`
      );
    } else if (context.resolutionReadiness === 'unresolved_dynamic') {
      md.appendMarkdown(`Dynamic or incomplete loader configuration ⚠  \n`);
      for (const note of context.detectionNotes) {
        md.appendMarkdown(`${escapeMarkdownText(note)}  \n`);
      }
      md.appendMarkdown(
        `\n[Select Environment Context](command:envContextualPeek.selectContext)`
      );
    } else if (context.resolutionReadiness === 'disabled') {
      md.appendMarkdown(`Environment file loading is disabled (\`envDir: false\`).  \n`);
    } else if (resolved.status === 'configured' && resolved.primaryDefinition) {
      const def = resolved.primaryDefinition;
      if (context.contextSource === 'manual_assumed_convention') {
        md.appendMarkdown(
          `Assumed convention ✓ *(manually assumed \`.env.local > .env\` — not confirmed runtime behaviour)*  \n`
        );
      } else {
        md.appendMarkdown(
          `File-defined ✓ *(external OS/CI \`process.env\` values take precedence at runtime)*  \n`
        );
      }

      md.appendMarkdown(
        `**Source:** \`${escapeInlineCode(def.relativePath || def.fileName)}\` (line ${def.line + 1})  \n`
      );

      if (config.showValues) {
        md.appendMarkdown(
          `**Value:** \`${escapeInlineCode(resolved.displayValue ?? '')}\`  \n`
        );
      } else {
        md.appendMarkdown(`**Value:** \`${resolved.maskedValue}\` 🔒  \n`);
      }

      if (resolved.otherDefinitions.length > 0) {
        const others = resolved.otherDefinitions
          .map((d) => `\`${escapeInlineCode(d.relativePath || d.fileName)}\``)
          .join(', ');
        md.appendMarkdown(`**Overrides:** ${others}  \n`);
      }

      if (resolved.precedenceReason) {
        md.appendMarkdown(
          `**Precedence:** ${escapeMarkdownText(resolved.precedenceReason)}  \n`
        );
      }

      const commandArgs = encodeURIComponent(
        JSON.stringify([{ filePath: def.filePath, line: def.line }])
      );
      md.appendMarkdown(
        `\n[Open definition](command:envContextualPeek.openDefinition?${commandArgs})`
      );
    } else {
      md.appendMarkdown(`Not defined in participating \`.env*\` files ⚠  \n`);
      if (resolved.templateDefinitions && resolved.templateDefinitions.length > 0) {
        const templates = resolved.templateDefinitions
          .map((d) => `\`${escapeInlineCode(d.relativePath || d.fileName)}\``)
          .join(', ');
        md.appendMarkdown(`**Declared in template:** ${templates}  \n`);
      } else {
        md.appendMarkdown(
          `No matching definition found in active context \`.env*\` files.`
        );
      }
    }

    // Client Exposure Notice
    if (exposure.classification !== 'not_exposed' && exposure.reason) {
      const icon =
        exposure.classification === 'sensitive_name_exposed' ||
        exposure.classification === 'invalid_config'
          ? '⚠'
          : 'ℹ';
      md.appendMarkdown(
        `\n\n**Client Exposure ${icon}:** ${escapeMarkdownText(exposure.reason)}`
      );
    }

    return new vscode.Hover(md, toVscodeRange(hasFullDoc, position.line, match));
  }
}

function toVscodeRange(
  hasFullDoc: boolean,
  fallbackLine: number,
  match: { startLine: number; startCharacter: number; endLine: number; endCharacter: number }
): vscode.Range {
  const startLine = hasFullDoc ? match.startLine : fallbackLine;
  const endLine = hasFullDoc ? match.endLine : fallbackLine;
  return new vscode.Range(startLine, match.startCharacter, endLine, match.endCharacter);
}

function formatContextBadge(context: EnvironmentContext): string {
  const parts: string[] = [escapeMarkdownText(context.projectName)];
  const fw =
    context.framework === 'nextjs'
      ? 'Next.js'
      : context.framework === 'vite'
        ? 'Vite'
        : context.framework === 'node'
          ? 'Node.js'
          : context.framework === 'dotenv'
            ? 'dotenv'
            : 'Generic';

  const modeStr = context.mode ? `${fw} · ${escapeMarkdownText(context.mode)}` : fw;
  parts.push(modeStr);

  const sourceLabel =
    context.contextSource === 'manual'
      ? 'manually selected'
      : context.contextSource === 'manual_assumed_convention'
        ? 'assumed convention'
        : context.contextSource === 'script_selected'
          ? 'inferred from selected script'
          : context.contextSource === 'script_inferred'
            ? 'inferred from script'
            : context.contextSource === 'unresolved'
              ? 'unresolved'
              : 'no loader detected';

  parts.push(sourceLabel);
  return parts.join(' — ');
}

function escapeMarkdownText(text: string): string {
  return text.replace(/([\\`*_{}[\]()#+\-!|<>])/g, '\\$1');
}

function escapeInlineCode(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/`/g, "'");
}
