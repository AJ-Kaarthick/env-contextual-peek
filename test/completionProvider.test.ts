import { describe, it, expect } from 'vitest';
import * as vscode from 'vscode';
import { EnvCompletionProvider } from '../src/providers/envCompletionProvider';
import { EnvCache } from '../src/env/envCache';
import { EnvironmentContext, EnvFile } from '../src/types';
import { parseEnvContentDetailed } from '../src/env/envParser';
import { isConventionalTemplateFile } from '../src/env/envClassifier';

function makeFile(filePath: string, content: string): EnvFile {
  const fileName = filePath.split('/').pop()!;
  const parsed = parseEnvContentDetailed(content, { filePath, fileName, relativePath: fileName, tier: 4 });
  return {
    filePath,
    fileName,
    relativePath: fileName,
    projectRoot: '/workspace',
    tier: 4,
    mtime: 1000,
    isConventionalTemplate: isConventionalTemplateFile(fileName),
    variables: parsed.variables,
    duplicates: parsed.duplicates,
    allOccurrences: parsed.allOccurrences,
  };
}

function makeCtx(overrides: Partial<EnvironmentContext> = {}): EnvironmentContext {
  return {
    projectId: '/workspace',
    workspaceRoot: '/workspace',
    packageRoot: '/workspace',
    projectName: 'web',
    framework: 'vite',
    resolutionReadiness: 'ready',
    viteRoot: '/workspace',
    viteRootCertainty: 'confirmed',
    mode: 'development',
    modeCertainty: 'inferred',
    runProfiles: [],
    contextSource: 'script_inferred',
    detectionNotes: [],
    envDir: '/workspace',
    envDirCertainty: 'confirmed',
    envPrefix: { prefixes: ['VITE_'], certainty: 'inferred', isInvalidEmpty: false, source: 'default' },
    ...overrides,
  };
}

describe('EnvCompletionProvider', () => {
  it('provides project-scoped keys from participating runtime files with zero raw values', async () => {
    const context = makeCtx();
    const envFiles = [
      makeFile('/workspace/.env', 'VITE_PUBLIC_URL=https://example.com\nSECRET_TOKEN=super-secret-raw-value'),
      makeFile('/workspace/.env.example', 'TEMPLATE_ONLY_KEY=placeholder'),
    ];

    const cache = {
      getProjectForDocument: async () => ({ context, envFiles }),
    } as unknown as EnvCache;

    const provider = new EnvCompletionProvider(cache);
    const doc = {
      uri: vscode.Uri.file('/workspace/src/main.ts'),
      lineAt: () => ({ text: 'const u = import.meta.env.' }),
    } as unknown as vscode.TextDocument;

    const items = (await provider.provideCompletionItems(
      doc,
      new vscode.Position(0, 'const u = import.meta.env.'.length)
    )) as vscode.CompletionItem[];

    const labels = items.map((i) => i.label);
    expect(labels).toContain('VITE_PUBLIC_URL');
    expect(labels).toContain('SECRET_TOKEN');
    // Templates must NEVER leak into runtime completion items!
    expect(labels).not.toContain('TEMPLATE_ONLY_KEY');

    // Ensure raw values NEVER leak into completion label, detail, or documentation
    const serialized = JSON.stringify(items);
    expect(serialized).not.toContain('super-secret-raw-value');
    expect(serialized).not.toContain('https://example.com');
  });

  it('returns empty completions for plain Node projects without a loader or unresolved ambiguity', async () => {
    const noLoaderCtx = makeCtx({ framework: 'generic', resolutionReadiness: 'unresolved_no_loader' });
    const envFiles = [makeFile('/workspace/.env', 'PORT=3000')];

    const cache = {
      getProjectForDocument: async () => ({ context: noLoaderCtx, envFiles }),
    } as unknown as EnvCache;

    const provider = new EnvCompletionProvider(cache);
    const doc = {
      uri: vscode.Uri.file('/workspace/index.js'),
      lineAt: () => ({ text: 'const p = process.env.' }),
    } as unknown as vscode.TextDocument;

    const items = (await provider.provideCompletionItems(
      doc,
      new vscode.Position(0, 'const p = process.env.'.length)
    )) as vscode.CompletionItem[];

    expect(items).toHaveLength(0);
  });

  it('labels manually assumed convention completions explicitly', async () => {
    const assumedCtx = makeCtx({
      framework: 'generic',
      mode: null,
      contextSource: 'manual_assumed_convention',
      resolutionReadiness: 'ready',
    });
    const envFiles = [makeFile('/workspace/.env.local', 'API_KEY=secret')];
    const cache = {
      getProjectForDocument: async () => ({ context: assumedCtx, envFiles }),
    } as unknown as EnvCache;

    const provider = new EnvCompletionProvider(cache);
    const doc = {
      uri: vscode.Uri.file('/workspace/index.js'),
      lineAt: () => ({ text: 'process.env.' }),
    } as unknown as vscode.TextDocument;

    const items = (await provider.provideCompletionItems(
      doc,
      new vscode.Position(0, 'process.env.'.length)
    )) as vscode.CompletionItem[];

    expect(items).toHaveLength(1);
    expect(items[0].detail).toContain('Assumed convention');
    expect(String(items[0].documentation)).toContain('not confirmed runtime behaviour');
  });
});
