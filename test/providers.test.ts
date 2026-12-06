import { describe, it, expect, vi } from 'vitest';
import * as vscode from 'vscode';
import { EnvHoverProvider } from '../src/providers/envHoverProvider';
import { EnvDefinitionProvider } from '../src/providers/envDefinitionProvider';
import { EnvCache } from '../src/env/envCache';
import { EnvFile } from '../src/types';

describe('providers', () => {
  const mockEnvFiles: EnvFile[] = [
    {
      filePath: '/workspace/.env.local',
      fileName: '.env.local',
      relativePath: '.env.local',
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

  const mockCache = {
    getEnvFiles: vi.fn().mockResolvedValue(mockEnvFiles),
  } as unknown as EnvCache;

  const createMockDocument = (lineContent: string) =>
    ({
      lineAt: (line: number) => ({ text: lineContent }),
    } as vscode.TextDocument);

  describe('EnvHoverProvider', () => {
    it('returns formatted hover for configured variable with masked value', async () => {
      const provider = new EnvHoverProvider(mockCache);
      const doc = createMockDocument('const db = process.env.DATABASE_URL;');
      // Position cursor on 'DATABASE_URL' (character 25)
      const position = new vscode.Position(0, 25);

      const hover = await provider.provideHover(doc, position);
      expect(hover).toBeDefined();
      expect(hover).not.toBeNull();

      const content = (hover?.contents as unknown as vscode.MarkdownString).value;
      expect(content).toContain('### DATABASE_URL');
      expect(content).toContain('Configured ✓');
      expect(content).toContain('**Source:** `.env.local`');
      expect(content).toContain('**Value:** `••••••••` 🔒');
      expect(content).toContain('**Also defined in:** `.env`');
      expect(content).toContain('command:envContextualPeek.openDefinition?');
    });

    it('returns not configured hover for missing variable', async () => {
      const provider = new EnvHoverProvider(mockCache);
      const doc = createMockDocument('const missing = process.env.UNKNOWN_SECRET;');
      const position = new vscode.Position(0, 30);

      const hover = await provider.provideHover(doc, position);
      expect(hover).toBeDefined();

      const content = (hover?.contents as unknown as vscode.MarkdownString).value;
      expect(content).toContain('### UNKNOWN_SECRET');
      expect(content).toContain('Not configured ⚠');
      expect(content).toContain('No matching definition found in workspace `.env*` files.');
    });

    it('returns null when cursor is not over an env variable', async () => {
      const provider = new EnvHoverProvider(mockCache);
      const doc = createMockDocument('const a = 123;');
      const position = new vscode.Position(0, 2);

      const hover = await provider.provideHover(doc, position);
      expect(hover).toBeNull();
    });
  });

  describe('EnvDefinitionProvider', () => {
    it('returns target location at the correct line in .env file', async () => {
      const provider = new EnvDefinitionProvider(mockCache);
      const doc = createMockDocument('const db = process.env.DATABASE_URL;');
      const position = new vscode.Position(0, 25);

      const location = (await provider.provideDefinition(doc, position)) as vscode.Location;
      expect(location).toBeDefined();
      expect(location.uri.fsPath).toBe('/workspace/.env.local');
      expect(location.range.start.line).toBe(4);
    });

    it('returns null for unconfigured variable', async () => {
      const provider = new EnvDefinitionProvider(mockCache);
      const doc = createMockDocument('const x = process.env.UNCONFIGURED;');
      const position = new vscode.Position(0, 25);

      const location = await provider.provideDefinition(doc, position);
      expect(location).toBeNull();
    });
  });
});
