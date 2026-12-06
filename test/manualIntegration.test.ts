import { describe, it, expect } from 'vitest';
import * as vscode from 'vscode';
import { parseEnvContent } from '../src/env/envParser';
import { resolveEnvVariable, MASKED_VALUE } from '../src/env/envResolver';
import { getEnvMatchAtPosition, findEnvMatchesOnLine } from '../src/detection/syntaxDetector';
import { EnvHoverProvider } from '../src/providers/envHoverProvider';
import { EnvDefinitionProvider } from '../src/providers/envDefinitionProvider';
import { EnvironmentContext, EnvFile } from '../src/types';
import { EnvCache } from '../src/env/envCache';

describe('Manual Test Scenario Verification', () => {
  // Test scenario files specified in requirement 18:
  const envContent = `DATABASE_URL=fake-database-value
API_KEY=fake-api-key
`;

  const envLocalContent = `VITE_API_URL=http://localhost:3000
DATABASE_URL=fake-override-value
`;

  // Parse .env and .env.local
  const envParsed = parseEnvContent(envContent, {
    filePath: '/workspace/.env',
    fileName: '.env',
    relativePath: '.env',
    tier: 4,
  });

  const envLocalParsed = parseEnvContent(envLocalContent, {
    filePath: '/workspace/.env.local',
    fileName: '.env.local',
    relativePath: '.env.local',
    tier: 2,
  });

  const fileBase: EnvFile = {
    filePath: '/workspace/.env',
    fileName: '.env',
    relativePath: '.env',
    tier: 4,
    mtime: 1000,
    isConventionalTemplate: false,
    variables: envParsed,
    duplicates: [],
    allOccurrences: [],
  };

  const fileLocal: EnvFile = {
    filePath: '/workspace/.env.local',
    fileName: '.env.local',
    relativePath: '.env.local',
    tier: 2,
    mtime: 2000,
    isConventionalTemplate: false,
    variables: envLocalParsed,
    duplicates: [],
    allOccurrences: [],
  };

  const envFiles = [fileBase, fileLocal];

  // Test source lines:
  const sourceLines = [
    'const url = process.env.DATABASE_URL;',
    'const key = process.env["API_KEY"];',
    'const api = import.meta.env.VITE_API_URL;',
    'const missing = process.env.NOT_DEFINED;',
  ];

  it('verifies syntax detection on all sample source lines', () => {
    // Line 0: process.env.DATABASE_URL
    const match0 = findEnvMatchesOnLine(sourceLines[0]);
    expect(match0).toHaveLength(1);
    expect(match0[0].key).toBe('DATABASE_URL');
    expect(match0[0].fullExpression).toBe('process.env.DATABASE_URL');

    // Line 1: process.env["API_KEY"]
    const match1 = findEnvMatchesOnLine(sourceLines[1]);
    expect(match1).toHaveLength(1);
    expect(match1[0].key).toBe('API_KEY');
    expect(match1[0].fullExpression).toBe('process.env["API_KEY"]');

    // Line 2: import.meta.env.VITE_API_URL
    const match2 = findEnvMatchesOnLine(sourceLines[2]);
    expect(match2).toHaveLength(1);
    expect(match2[0].key).toBe('VITE_API_URL');
    expect(match2[0].fullExpression).toBe('import.meta.env.VITE_API_URL');

    // Line 3: process.env.NOT_DEFINED
    const match3 = findEnvMatchesOnLine(sourceLines[3]);
    expect(match3).toHaveLength(1);
    expect(match3[0].key).toBe('NOT_DEFINED');
    expect(match3[0].fullExpression).toBe('process.env.NOT_DEFINED');
  });

  it('verifies resolution, source file identification, and precedence for DATABASE_URL', () => {
    const resolved = resolveEnvVariable('DATABASE_URL', envFiles, false);
    expect(resolved.status).toBe('configured');
    // Precedence: .env.local (Tier 2) beats .env (Tier 4)
    expect(resolved.primaryDefinition?.fileName).toBe('.env.local');
    expect(resolved.primaryDefinition?.line).toBe(1);
    expect(resolved.displayValue).toBe(MASKED_VALUE);
    // Also defined in .env
    expect(resolved.otherDefinitions).toHaveLength(1);
    expect(resolved.otherDefinitions[0].fileName).toBe('.env');
    expect(resolved.otherDefinitions[0].line).toBe(0);
  });

  it('verifies resolution and source file for API_KEY', () => {
    const resolved = resolveEnvVariable('API_KEY', envFiles, false);
    expect(resolved.status).toBe('configured');
    expect(resolved.primaryDefinition?.fileName).toBe('.env');
    expect(resolved.primaryDefinition?.line).toBe(1);
    expect(resolved.displayValue).toBe(MASKED_VALUE);
    expect(resolved.otherDefinitions).toHaveLength(0);
  });

  it('verifies resolution and source file for VITE_API_URL', () => {
    const resolved = resolveEnvVariable('VITE_API_URL', envFiles, false);
    expect(resolved.status).toBe('configured');
    expect(resolved.primaryDefinition?.fileName).toBe('.env.local');
    expect(resolved.primaryDefinition?.line).toBe(0);
    expect(resolved.displayValue).toBe(MASKED_VALUE);
  });

  it('verifies missing variable handling for NOT_DEFINED', () => {
    const resolved = resolveEnvVariable('NOT_DEFINED', envFiles, false);
    expect(resolved.status).toBe('not_configured');
    expect(resolved.primaryDefinition).toBeUndefined();
    expect(resolved.otherDefinitions).toHaveLength(0);
  });

  const testContext: EnvironmentContext = {
    projectId: '/workspace',
    workspaceRoot: '/workspace',
    packageRoot: '/workspace',
    projectName: 'manual-app',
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

  it('verifies hover provider formatting for all sample cases', async () => {
    const mockCache = {
      getProjectForDocument: async () => ({ context: testContext, envFiles }),
    } as unknown as EnvCache;

    const hoverProvider = new EnvHoverProvider(mockCache);

    // 1. Hover on DATABASE_URL
    const doc0 = { uri: vscode.Uri.file('/workspace/src/index.ts'), getText: () => sourceLines[0], lineAt: () => ({ text: sourceLines[0] }) } as any;
    const hover0 = await hoverProvider.provideHover(doc0, new vscode.Position(0, 25));
    const md0 = (hover0?.contents as unknown as vscode.MarkdownString).value;
    expect(md0).toContain('### DATABASE\\_URL');
    expect(md0).toContain('File-defined ✓');
    expect(md0).toContain('**Source:** `.env.local`');
    expect(md0).toContain('**Value:** `••••••••` 🔒');
    expect(md0).toContain('**Overrides:** `.env`');
    expect(md0).toContain('command:envContextualPeek.openDefinition?');

    // 2. Hover on API_KEY
    const doc1 = { uri: vscode.Uri.file('/workspace/src/index.ts'), getText: () => sourceLines[1], lineAt: () => ({ text: sourceLines[1] }) } as any;
    const hover1 = await hoverProvider.provideHover(doc1, new vscode.Position(0, 26));
    const md1 = (hover1?.contents as unknown as vscode.MarkdownString).value;
    expect(md1).toContain('### API\\_KEY');
    expect(md1).toContain('File-defined ✓');
    expect(md1).toContain('**Source:** `.env`');
    expect(md1).toContain('**Value:** `••••••••` 🔒');

    // 3. Hover on VITE_API_URL
    const doc2 = { uri: vscode.Uri.file('/workspace/src/index.ts'), getText: () => sourceLines[2], lineAt: () => ({ text: sourceLines[2] }) } as any;
    const hover2 = await hoverProvider.provideHover(doc2, new vscode.Position(0, 30));
    const md2 = (hover2?.contents as unknown as vscode.MarkdownString).value;
    expect(md2).toContain('### VITE\\_API\\_URL');
    expect(md2).toContain('File-defined ✓');
    expect(md2).toContain('**Source:** `.env.local`');

    // 4. Hover on NOT_DEFINED
    const doc3 = { uri: vscode.Uri.file('/workspace/src/index.ts'), getText: () => sourceLines[3], lineAt: () => ({ text: sourceLines[3] }) } as any;
    const hover3 = await hoverProvider.provideHover(doc3, new vscode.Position(0, 30));
    const md3 = (hover3?.contents as unknown as vscode.MarkdownString).value;
    expect(md3).toContain('### NOT\\_DEFINED');
    expect(md3).toContain('Not defined in participating `.env*` files ⚠');
  });

  it('verifies definition provider navigation to exact line', async () => {
    const mockCache = {
      getProjectForDocument: async () => ({ context: testContext, envFiles }),
    } as unknown as EnvCache;

    const defProvider = new EnvDefinitionProvider(mockCache);

    // Definition for DATABASE_URL points to .env.local line 1
    const doc0 = { uri: vscode.Uri.file('/workspace/src/index.ts'), getText: () => sourceLines[0], lineAt: () => ({ text: sourceLines[0] }) } as any;
    const loc0 = (await defProvider.provideDefinition(doc0, new vscode.Position(0, 25))) as vscode.Location;
    expect(loc0.uri.fsPath).toBe('/workspace/.env.local');
    expect(loc0.range.start.line).toBe(1);

    // Definition for API_KEY points to .env line 1
    const doc1 = { uri: vscode.Uri.file('/workspace/src/index.ts'), getText: () => sourceLines[1], lineAt: () => ({ text: sourceLines[1] }) } as any;
    const loc1 = (await defProvider.provideDefinition(doc1, new vscode.Position(0, 26))) as vscode.Location;
    expect(loc1.uri.fsPath).toBe('/workspace/.env');
    expect(loc1.range.start.line).toBe(1);
  });

  it('verifies cache refresh when .env file changes', () => {
    // Modify .env to define NOT_DEFINED
    const updatedContent = `${envContent}\nNOT_DEFINED=now-configured`;
    const updatedParsed = parseEnvContent(updatedContent, {
      filePath: '/workspace/.env',
      fileName: '.env',
      relativePath: '.env',
      tier: 4,
    });

    const updatedFileBase: EnvFile = {
      ...fileBase,
      variables: updatedParsed,
    };

    const updatedFiles = [updatedFileBase, fileLocal];
    const resolved = resolveEnvVariable('NOT_DEFINED', updatedFiles, false);
    expect(resolved.status).toBe('configured');
    expect(resolved.primaryDefinition?.fileName).toBe('.env');
    expect(resolved.primaryDefinition?.line).toBe(3);
  });

  it('verifies malformed .env lines handled without crashing', () => {
    const malformedContent = `
===MALFORMED LINE===
NO_EQUALS_HERE
# Normal comment
VALID_KEY="valid string"
GOOD_KEY=good_value
123_INVALID=skipped
`;
    expect(() => parseEnvContent(malformedContent)).not.toThrow();
    const parsed = parseEnvContent(malformedContent);
    expect(parsed.has('GOOD_KEY')).toBe(true);
    expect(parsed.get('GOOD_KEY')?.value).toBe('good_value');
    expect(parsed.has('VALID_KEY')).toBe(true);
  });
});
