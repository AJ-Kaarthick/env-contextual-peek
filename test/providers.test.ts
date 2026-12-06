import { describe, it, expect, vi } from 'vitest';
import * as vscode from 'vscode';
import { EnvHoverProvider } from '../src/providers/envHoverProvider';
import { EnvDefinitionProvider } from '../src/providers/envDefinitionProvider';
import { EnvCache } from '../src/env/envCache';
import { EnvironmentContext, EnvFile } from '../src/types';

describe('providers', () => {
  const baseContext: EnvironmentContext = {
    projectId: '/workspace',
    workspaceRoot: '/workspace',
    packageRoot: '/workspace',
    projectName: 'web',
    framework: 'nextjs',
    resolutionReadiness: 'ready',
    viteRoot: null,
    viteRootCertainty: 'unknown',
    mode: 'development',
    modeCertainty: 'inferred',
    runProfiles: [],
    contextSource: 'script_inferred',
    detectionNotes: [],
    envDir: '/workspace',
    envDirCertainty: 'confirmed',
    envPrefix: { prefixes: ['VITE_'], certainty: 'inferred', isInvalidEmpty: false, source: 'default' },
  };

  const mockEnvFiles: EnvFile[] = [
    {
      filePath: '/workspace/.env.local',
      fileName: '.env.local',
      relativePath: '.env.local',
      projectRoot: '/workspace',
      tier: 2,
      mtime: 100,
      isConventionalTemplate: false,
      variables: new Map([
        [
          'DATABASE_URL',
          {
            key: 'DATABASE_URL',
            value: 'postgres://localhost:5432/db',
            line: 4,
            filePath: '/workspace/.env.local',
            fileName: '.env.local',
            relativePath: '.env.local',
            tier: 2,
          },
        ],
      ]),
      duplicates: [],
      allOccurrences: [],
    },
    {
      filePath: '/workspace/.env',
      fileName: '.env',
      relativePath: '.env',
      projectRoot: '/workspace',
      tier: 4,
      mtime: 100,
      isConventionalTemplate: false,
      variables: new Map([
        [
          'DATABASE_URL',
          {
            key: 'DATABASE_URL',
            value: 'postgres://fallback:5432/db',
            line: 10,
            filePath: '/workspace/.env',
            fileName: '.env',
            relativePath: '.env',
            tier: 4,
          },
        ],
      ]),
      duplicates: [],
      allOccurrences: [],
    },
  ];

  const makeCache = (ctx: EnvironmentContext = baseContext, files: EnvFile[] = mockEnvFiles) =>
    ({
      getProjectForDocument: vi.fn().mockResolvedValue({ context: ctx, envFiles: files }),
    } as unknown as EnvCache);

  const createMockDocument = (lineContent: string, fsPath = '/workspace/src/app.ts') =>
    ({
      uri: vscode.Uri.file(fsPath),
      getText: () => lineContent,
      lineAt: (_line: number) => ({ text: lineContent }),
    } as unknown as vscode.TextDocument);

  describe('EnvHoverProvider', () => {
    it('returns formatted hover with context, masked value, restricted isTrusted, and precedence', async () => {
      const provider = new EnvHoverProvider(makeCache());
      const doc = createMockDocument('const db = process.env.DATABASE_URL;');
      const position = new vscode.Position(0, 25);

      const hover = await provider.provideHover(doc, position);
      expect(hover).toBeDefined();
      expect(hover).not.toBeNull();

      const md = hover?.contents as unknown as vscode.MarkdownString;
      expect(md.isTrusted).toEqual({
        enabledCommands: ['envContextualPeek.openDefinition', 'envContextualPeek.selectContext'],
      });

      const content = md.value;
      expect(content).toContain('### DATABASE\\_URL');
      expect(content).toContain('File-defined ✓');
      expect(content).toContain('**Source:** `.env.local` (line 5)');
      expect(content).toContain('**Value:** `••••••••` 🔒');
      expect(content).toContain('**Overrides:** `.env`');
      expect(content).toContain('command:envContextualPeek.openDefinition?');
      expect(content).not.toContain('postgres://localhost:5432/db');
    });

    it('returns not configured hover for missing variable', async () => {
      const provider = new EnvHoverProvider(makeCache());
      const doc = createMockDocument('const missing = process.env.UNKNOWN_SECRET;');
      const position = new vscode.Position(0, 30);

      const hover = await provider.provideHover(doc, position);
      expect(hover).toBeDefined();

      const content = (hover?.contents as unknown as vscode.MarkdownString).value;
      expect(content).toContain('### UNKNOWN\\_SECRET');
      expect(content).toContain('Not defined in participating `.env*` files ⚠');
    });

    it('shows candidate-only warning without Configured ✓ for plain Node project with no loader', async () => {
      const noLoaderCtx: EnvironmentContext = {
        ...baseContext,
        framework: 'generic',
        mode: null,
        contextSource: 'unknown',
        resolutionReadiness: 'unresolved_no_loader',
      };
      const provider = new EnvHoverProvider(makeCache(noLoaderCtx));
      const doc = createMockDocument('const db = process.env.DATABASE_URL;');
      const hover = await provider.provideHover(doc, new vscode.Position(0, 25));
      const content = (hover?.contents as unknown as vscode.MarkdownString).value;

      expect(content).toContain('No automatic `.env` loader detected ⚠');
      expect(content).not.toContain('Configured ✓');
      expect(content).not.toContain('File-defined ✓');
      expect(content).toContain('Candidate files (not confirmed loaded)');
      expect(content).toContain('command:envContextualPeek.selectContext');
    });

    it('returns null when cursor is not over an env variable or is inside a comment', async () => {
      const provider = new EnvHoverProvider(makeCache());
      expect(await provider.provideHover(createMockDocument('const a = 123;'), new vscode.Position(0, 2))).toBeNull();
      expect(
        await provider.provideHover(
          createMockDocument('// process.env.DATABASE_URL'),
          new vscode.Position(0, 18)
        )
      ).toBeNull();
    });
  });

  describe('EnvDefinitionProvider', () => {
    it('returns target location at the correct line in .env file', async () => {
      const provider = new EnvDefinitionProvider(makeCache());
      const doc = createMockDocument('const db = process.env.DATABASE_URL;');
      const position = new vscode.Position(0, 25);

      const location = (await provider.provideDefinition(doc, position)) as vscode.Location;
      expect(location).toBeDefined();
      expect(location.uri.fsPath).toBe('/workspace/.env.local');
      expect(location.range.start.line).toBe(4);
    });

    it('returns null for unconfigured variable or unresolved context', async () => {
      const provider = new EnvDefinitionProvider(makeCache());
      const doc = createMockDocument('const x = process.env.UNCONFIGURED;');
      expect(await provider.provideDefinition(doc, new vscode.Position(0, 25))).toBeNull();

      const unresolvedProvider = new EnvDefinitionProvider(
        makeCache({ ...baseContext, resolutionReadiness: 'unresolved_ambiguity' })
      );
      expect(
        await unresolvedProvider.provideDefinition(
          createMockDocument('const db = process.env.DATABASE_URL;'),
          new vscode.Position(0, 25)
        )
      ).toBeNull();
    });
  });
});
