import * as path from 'path';
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as vscode from 'vscode';
import {
  decodeMissingTemplateCode,
  encodeMissingTemplateCode,
  runContractAuditAnalysis,
  scanProjectSourceReferences,
} from '../src/audit/contractAuditor';
import {
  EnvContractCodeActionProvider,
  insertTemplatePlaceholder,
} from '../src/providers/envCodeActionProvider';
import { parseEnvContentDetailed } from '../src/env/envParser';
import { isConventionalTemplateFile } from '../src/env/envClassifier';
import { findEnvMatchesInText } from '../src/detection/syntaxDetector';
import { EnvironmentContext, EnvFile } from '../src/types';

function makeFile(filePath: string, content: string): EnvFile {
  const fileName = path.basename(filePath);
  const parsed = parseEnvContentDetailed(content, {
    filePath,
    fileName,
    relativePath: fileName,
    tier: 4,
  });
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

const baseContext: EnvironmentContext = {
  projectId: '/workspace',
  workspaceRoot: '/workspace',
  packageRoot: '/workspace',
  projectName: 'app',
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

describe('contractAuditor & safe CodeActions', () => {
  const originalFindFiles = vscode.workspace.findFiles;
  const originalFsStat = vscode.workspace.fs.stat;
  const originalFsReadFile = vscode.workspace.fs.readFile;
  const originalOpenTextDocument = vscode.workspace.openTextDocument;
  const originalApplyEdit = vscode.workspace.applyEdit;

  afterEach(() => {
    vi.restoreAllMocks();
    vscode.workspace.findFiles = originalFindFiles;
    vscode.workspace.fs.stat = originalFsStat;
    vscode.workspace.fs.readFile = originalFsReadFile;
    vscode.workspace.openTextDocument = originalOpenTextDocument;
    vscode.workspace.applyEdit = originalApplyEdit;
  });

  it('detects missing-from-template, unused template keys, duplicates, empty values, and shadowed definitions with zero raw secrets', () => {
    const templateFile = makeFile(
      '/workspace/.env.example',
      'DATABASE_URL=\nUNUSED_TEMPLATE_KEY=\n'
    );
    const localFile = makeFile(
      '/workspace/.env.local',
      'DATABASE_URL=super-secret-db-pass\nEMPTY_LOCAL=\n'
    );
    const baseFile = makeFile(
      '/workspace/.env',
      'DATABASE_URL=fallback-secret-val\nDUP_KEY=one\nDUP_KEY=two\n'
    );

    const sourceCode = [
      'const db = process.env.DATABASE_URL;',
      'const missing = process.env.EXTERNAL_CI_TOKEN;',
    ].join('\n');

    const sourceReferences = findEnvMatchesInText(sourceCode).map((match) => ({
      filePath: '/workspace/src/index.ts',
      relativePath: 'src/index.ts',
      match,
    }));

    const result = runContractAuditAnalysis({
      context: baseContext,
      projectEnvFiles: [templateFile, localFile, baseFile],
      selectedTemplate: templateFile,
      sourceReferences,
      scannedFileCount: 1,
    });

    const kinds = result.findings.map((f) => f.kind);
    expect(kinds).toContain('missing_from_template');
    expect(kinds).toContain('unused_template_key');
    expect(kinds).toContain('duplicate_in_file');
    expect(kinds).toContain('empty_definition');
    expect(kinds).toContain('shadowed_definition');

    const missing = result.findings.find((f) => f.kind === 'missing_from_template')!;
    expect(missing.key).toBe('EXTERNAL_CI_TOKEN');
    expect(missing.message).toContain('CI, shell, or external secrets');

    const unused = result.findings.find((f) => f.kind === 'unused_template_key')!;
    expect(unused.key).toBe('UNUSED_TEMPLATE_KEY');
    expect(unused.message).toContain('dynamically or externally');

    const dup = result.findings.find((f) => f.kind === 'duplicate_in_file')!;
    expect(dup.key).toBe('DUP_KEY');
    expect(dup.line).toBe(1);

    const empty = result.findings.find((f) => f.kind === 'empty_definition')!;
    expect(empty.key).toBe('EMPTY_LOCAL');

    const shadowed = result.findings.find((f) => f.kind === 'shadowed_definition')!;
    expect(shadowed.key).toBe('DATABASE_URL');
    expect(shadowed.filePath).toBe('/workspace/.env');

    // Zero raw secret values in any finding
    const serialized = JSON.stringify(result.findings);
    expect(serialized).not.toContain('super-secret-db-pass');
    expect(serialized).not.toContain('fallback-secret-val');
  });

  it('enforces bounded file-count, file-size, and cancellation limits during source scanning', async () => {
    const vfs: Record<string, { size: number; text: string }> = {
      '/workspace/src/ok.ts': { size: 50, text: 'const a = process.env.OK_VAR;' },
      '/workspace/src/huge.ts': { size: 2 * 1024 * 1024, text: 'const b = process.env.TOO_BIG;' },
      '/workspace/src/third.ts': { size: 50, text: 'const c = process.env.THIRD;' },
    };

    vscode.workspace.findFiles = async () =>
      Object.keys(vfs).map((k) => vscode.Uri.file(k));
    vscode.workspace.fs.stat = async (uri: any) =>
      ({ mtime: 1, size: vfs[uri.fsPath].size }) as any;
    vscode.workspace.fs.readFile = async (uri: any) =>
      new TextEncoder().encode(vfs[uri.fsPath].text);

    // Bounded to 2 files -> truncatedByLimit = true, huge.ts skipped by size limit
    const res = await scanProjectSourceReferences('/workspace', undefined, {
      maxFiles: 2,
      maxFileSizeBytes: 1024 * 1024,
    });
    expect(res.truncatedByLimit).toBe(true);
    expect(res.skippedLargeFiles).toBe(1);
    expect(res.scannedFileCount).toBe(1);
    expect(res.references.map((r) => r.match.key)).toEqual(['OK_VAR']);

    // Cancellation stops immediately
    const cancelledRes = await scanProjectSourceReferences('/workspace', {
      isCancellationRequested: true,
      onCancellationRequested: () => ({ dispose: () => {} }),
    } as any);
    expect(cancelledRes.cancelled).toBe(true);
  });

  it('provides a safe CodeAction to append KEY= placeholder without copying secret values', async () => {
    const provider = new EnvContractCodeActionProvider();
    const diag = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 10),
      'Missing',
      vscode.DiagnosticSeverity.Information
    );
    diag.source = 'env-contextual-peek';
    diag.code = encodeMissingTemplateCode('NEW_KEY', '/workspace/.env.example');

    expect(decodeMissingTemplateCode(diag.code)).toEqual({
      key: 'NEW_KEY',
      templatePath: '/workspace/.env.example',
    });

    const actions = provider.provideCodeActions(
      {} as any,
      new vscode.Range(0, 0, 0, 1),
      { diagnostics: [diag] } as any
    );
    expect(actions).toHaveLength(1);
    expect(actions[0].title).toBe("Add 'NEW_KEY=' placeholder to .env.example");

    let appliedEdit: any;
    vscode.workspace.openTextDocument = async (uri: any) =>
      ({
        uri,
        lineCount: 1,
        getText: () => 'EXISTING=1',
        lineAt: () => ({ text: 'EXISTING=1' }),
      }) as any;
    vscode.workspace.applyEdit = async (edit: any) => {
      appliedEdit = edit;
      return true;
    };

    const ok = await insertTemplatePlaceholder({
      key: 'NEW_KEY',
      templatePath: '/workspace/.env.example',
    });
    expect(ok).toBe(true);
    expect(appliedEdit?.edits).toHaveLength(1);
    expect(appliedEdit?.edits[0].text).toBe('\nNEW_KEY=\n');
  });

  it('enforces maxFiles strictly against project-owned files when child files precede them', async () => {
    const parentVfs: Record<string, string> = {
      '/repo/apps/web/c1.ts': 'export const c1 = process.env.CHILD_1;',
      '/repo/apps/web/c2.ts': 'export const c2 = process.env.CHILD_2;',
      '/repo/apps/web/c3.ts': 'export const c3 = process.env.CHILD_3;',
      '/repo/apps/web/c4.ts': 'export const c4 = process.env.CHILD_4;',
      '/repo/src/p1.ts': 'export const p1 = process.env.PARENT_1;',
      '/repo/src/p2.ts': 'export const p2 = process.env.PARENT_2;',
      '/repo/src/p3.ts': 'export const p3 = process.env.PARENT_3;',
    };

    const recordedExcludes: any[] = [];
    // Mock findFiles returning child-project files BEFORE parent-owned files and honoring maxResults
    vscode.workspace.findFiles = async (_inc: any, exc: any, maxResults?: number) => {
      recordedExcludes.push(exc);
      const all = Object.keys(parentVfs).map((k) => vscode.Uri.file(k));
      return typeof maxResults === 'number' ? all.slice(0, maxResults) : all;
    };
    vscode.workspace.fs.stat = async () => ({ mtime: 1, size: 64 }) as any;
    vscode.workspace.fs.readFile = async (uri: any) =>
      new TextEncoder().encode(parentVfs[uri.fsPath] ?? '');

    const shouldIncludeFile = (fsPath: string) =>
      !path.normalize(fsPath).startsWith('/repo/apps/web/');

    const truncatedRes = await scanProjectSourceReferences('/repo', undefined, {
      maxFiles: 2,
      shouldIncludeFile,
      excludedChildRoots: ['/repo/apps/web'],
    });

    expect(String(recordedExcludes[0])).toContain('apps/web/**');
    expect(truncatedRes.scannedFileCount).toBe(2);
    expect(truncatedRes.truncatedByLimit).toBe(true);
    expect(truncatedRes.references.map((r) => r.match.key)).toEqual(['PARENT_1', 'PARENT_2']);

    // When exactly maxFiles (2) owned files exist after 4 child files, truncatedByLimit MUST be false
    delete parentVfs['/repo/src/p3.ts'];
    const exactRes = await scanProjectSourceReferences('/repo', undefined, {
      maxFiles: 2,
      shouldIncludeFile,
      excludedChildRoots: ['/repo/apps/web'],
    });
    expect(exactRes.scannedFileCount).toBe(2);
    expect(exactRes.truncatedByLimit).toBe(false);
    expect(exactRes.references.map((r) => r.match.key)).toEqual(['PARENT_1', 'PARENT_2']);
  });

  it('detects duplicate_in_file on unselected multiple templates without inventing template contract diffs', () => {
    const tplOne = makeFile(
      '/workspace/.env.example',
      'KEY_A=1\nPLACEHOLDER_ONLY=\nDUPE_ONE=first\nDUPE_ONE=second\n'
    );
    const tplTwo = makeFile(
      '/workspace/.env.staging.example',
      'KEY_B=1\nDUPE_TWO=a\nDUPE_TWO=b\n'
    );
    const srcRefs = findEnvMatchesInText('const x = process.env.UNDECLARED_VAR;').map((match) => ({
      filePath: '/workspace/src/app.ts',
      relativePath: 'src/app.ts',
      match,
    }));

    const res = runContractAuditAnalysis({
      context: { ...baseContext, resolutionReadiness: 'unresolved_ambiguity', mode: null },
      projectEnvFiles: [tplOne, tplTwo],
      selectedTemplate: undefined,
      sourceReferences: srcRefs,
    });

    expect(res.templateFilePath).toBeUndefined();
    const dupKeys = res.findings
      .filter((f) => f.kind === 'duplicate_in_file')
      .map((f) => `${f.filePath}:${f.key}`);
    expect(dupKeys).toContain('/workspace/.env.example:DUPE_ONE');
    expect(dupKeys).toContain('/workspace/.env.staging.example:DUPE_TWO');
    expect(res.findings.some((f) => f.kind === 'missing_from_template')).toBe(false);
    expect(res.findings.some((f) => f.kind === 'unused_template_key')).toBe(false);
    expect(res.findings.some((f) => f.kind === 'empty_definition')).toBe(false);
  });

  it('checks empty_definition on explicitly runtime-loaded Node/dotenv conventional templates while exempting contract-only templates', () => {
    const runtimeTemplate = makeFile(
      '/workspace/.env.example',
      'VALID=1\nEMPTY_RUNTIME=\n'
    );
    const contractOnlyTemplate = makeFile(
      '/workspace/.env.template',
      'INTENTIONAL_PLACEHOLDER=\n'
    );

    const nodeContext: EnvironmentContext = {
      ...baseContext,
      framework: 'node',
      mode: null,
      nodeEnvFiles: [
        {
          rawArg: '.env.example',
          resolvedPath: '/workspace/.env.example',
          optional: false,
          certainty: 'confirmed',
        },
      ],
    };

    const res = runContractAuditAnalysis({
      context: nodeContext,
      projectEnvFiles: [runtimeTemplate, contractOnlyTemplate],
      selectedTemplate: contractOnlyTemplate,
      sourceReferences: [],
    });

    const emptyFindings = res.findings.filter((f) => f.kind === 'empty_definition');
    expect(emptyFindings).toHaveLength(1);
    expect(emptyFindings[0].filePath).toBe('/workspace/.env.example');
    expect(emptyFindings[0].key).toBe('EMPTY_RUNTIME');
  });
});
