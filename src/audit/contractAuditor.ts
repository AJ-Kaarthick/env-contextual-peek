import * as vscode from 'vscode';
import * as path from 'path';
import {
  AuditFinding,
  EnvironmentContext,
  EnvFile,
  EnvMatch,
  EnvVariableDefinition,
} from '../types';
import { ENV_GLOB_EXCLUDE, isExcludedPath } from '../env/envScanner';
import { getParticipatingEnvFilesForContext } from '../env/envResolver';
import { findEnvMatchesInText } from '../detection/syntaxDetector';

export const MAX_AUDIT_SOURCE_FILES = 2000;
export const MAX_AUDIT_FILE_SIZE_BYTES = 1024 * 1024; // 1 MB

export interface SourceReferenceRecord {
  filePath: string;
  relativePath: string;
  match: EnvMatch;
}

export interface SourceScanResult {
  references: SourceReferenceRecord[];
  scannedFileCount: number;
  skippedLargeFiles: number;
  truncatedByLimit: boolean;
  cancelled: boolean;
}

export interface ContractAuditResult {
  findings: AuditFinding[];
  scannedFileCount: number;
  skippedLargeFiles: number;
  truncatedByLimit: boolean;
  templateFilePath?: string;
}

export function encodeMissingTemplateCode(key: string, templatePath: string): string {
  return `missing_from_template::${key}::${templatePath}`;
}

export function decodeMissingTemplateCode(
  code: unknown
): { key: string; templatePath: string } | null {
  if (typeof code !== 'string' || !code.startsWith('missing_from_template::')) {
    return null;
  }
  const rest = code.slice('missing_from_template::'.length);
  const sep = rest.indexOf('::');
  if (sep <= 0) {
    return null;
  }
  const key = rest.slice(0, sep);
  const templatePath = rest.slice(sep + 2);
  if (!key || !templatePath) {
    return null;
  }
  return { key, templatePath };
}

/**
 * Performs a bounded, cancellable scan of JS/TS source files strictly within `packageRoot`.
 * Excludes dependency and build directories and skips files exceeding MAX_AUDIT_FILE_SIZE_BYTES.
 */
export async function scanProjectSourceReferences(
  packageRoot: string,
  token?: vscode.CancellationToken,
  options: { maxFiles?: number; maxFileSizeBytes?: number } = {}
): Promise<SourceScanResult> {
  const maxFiles = options.maxFiles ?? MAX_AUDIT_SOURCE_FILES;
  const maxFileSizeBytes = options.maxFileSizeBytes ?? MAX_AUDIT_FILE_SIZE_BYTES;

  const pattern = new vscode.RelativePattern(
    packageRoot,
    '**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'
  );

  // Request maxFiles + 1 to detect whether the scan hit the upper bound
  const uris = await vscode.workspace.findFiles(
    pattern,
    ENV_GLOB_EXCLUDE,
    maxFiles + 1,
    token
  );

  const truncatedByLimit = uris.length > maxFiles;
  const boundedUris = truncatedByLimit ? uris.slice(0, maxFiles) : uris;

  const references: SourceReferenceRecord[] = [];
  let scannedFileCount = 0;
  let skippedLargeFiles = 0;

  for (const uri of boundedUris) {
    if (token?.isCancellationRequested) {
      return {
        references,
        scannedFileCount,
        skippedLargeFiles,
        truncatedByLimit,
        cancelled: true,
      };
    }

    if (isExcludedPath(uri.fsPath)) {
      continue;
    }

    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (typeof stat.size === 'number' && stat.size > maxFileSizeBytes) {
        skippedLargeFiles++;
        continue;
      }

      const bytes = await vscode.workspace.fs.readFile(uri);
      const content = new TextDecoder('utf-8').decode(bytes);
      scannedFileCount++;

      const matches = findEnvMatchesInText(content);
      const relativePath =
        path.relative(packageRoot, uri.fsPath) || path.basename(uri.fsPath);

      for (const match of matches) {
        references.push({
          filePath: uri.fsPath,
          relativePath,
          match,
        });
      }
    } catch {
      // Skip unreadable file safely
    }
  }

  return {
    references,
    scannedFileCount,
    skippedLargeFiles,
    truncatedByLimit,
    cancelled: false,
  };
}

/**
 * Pure audit analyzer comparing statically discovered source references, runtime participating files,
 * and an optional selected template file. Never emits raw secret values.
 */
export function runContractAuditAnalysis(params: {
  context: EnvironmentContext;
  projectEnvFiles: EnvFile[];
  selectedTemplate?: EnvFile;
  sourceReferences: SourceReferenceRecord[];
  scannedFileCount?: number;
  skippedLargeFiles?: number;
  truncatedByLimit?: boolean;
}): ContractAuditResult {
  const {
    context,
    projectEnvFiles,
    selectedTemplate,
    sourceReferences,
    scannedFileCount = 0,
    skippedLargeFiles = 0,
    truncatedByLimit = false,
  } = params;

  const findings: AuditFinding[] = [];
  const referencedKeys = new Set<string>();

  for (const ref of sourceReferences) {
    referencedKeys.add(ref.match.key);
  }

  // 1. Source references missing from selected template
  if (selectedTemplate) {
    for (const ref of sourceReferences) {
      if (!selectedTemplate.variables.has(ref.match.key)) {
        findings.push({
          kind: 'missing_from_template',
          key: ref.match.key,
          filePath: ref.filePath,
          relativePath: ref.relativePath,
          line: ref.match.startLine,
          startCharacter: ref.match.startCharacter,
          endCharacter: ref.match.endCharacter,
          templatePath: selectedTemplate.filePath,
          severity: 'information',
          message: `Variable '${ref.match.key}' is not declared in template '${selectedTemplate.relativePath || selectedTemplate.fileName}'. It may still be supplied at runtime via CI, shell, or external secrets.`,
        });
      }
    }

    // 2. Template variables with no statically identifiable source references
    for (const [key, def] of selectedTemplate.variables.entries()) {
      if (!referencedKeys.has(key)) {
        findings.push({
          kind: 'unused_template_key',
          key,
          filePath: selectedTemplate.filePath,
          relativePath: selectedTemplate.relativePath || selectedTemplate.fileName,
          line: def.line,
          startCharacter: 0,
          endCharacter: key.length,
          severity: 'information',
          message: `Template variable '${key}' has no static process.env/import.meta.env reference in this project. It may be consumed dynamically or externally.`,
        });
      }
    }
  }

  // Determine which env files to inspect for duplicates, empty values, and shadowing
  const participating = getParticipatingEnvFilesForContext(context, projectEnvFiles);
  const envFilesToInspect = new Map<string, EnvFile>();

  for (const part of participating) {
    envFilesToInspect.set(part.file.filePath, part.file);
  }
  if (selectedTemplate) {
    envFilesToInspect.set(selectedTemplate.filePath, selectedTemplate);
  }

  // 3. Duplicate definitions within the same environment file
  for (const file of envFilesToInspect.values()) {
    for (const dup of file.duplicates) {
      findings.push({
        kind: 'duplicate_in_file',
        key: dup.key,
        filePath: file.filePath,
        relativePath: file.relativePath || file.fileName,
        line: dup.line,
        startCharacter: 0,
        endCharacter: dup.key.length,
        severity: 'warning',
        message: `Duplicate definition of '${dup.key}' in '${file.relativePath || file.fileName}' (overridden by a later entry in the same file).`,
      });
    }
  }

  // 4. Empty definitions in participating runtime files
  for (const part of participating) {
    for (const def of part.file.variables.values()) {
      if (def.isEmpty) {
        findings.push({
          kind: 'empty_definition',
          key: def.key,
          filePath: part.file.filePath,
          relativePath: part.file.relativePath || part.file.fileName,
          line: def.line,
          startCharacter: 0,
          endCharacter: def.key.length,
          severity: 'information',
          message: `Variable '${def.key}' is defined with an empty value in '${part.file.relativePath || part.file.fileName}'.`,
        });
      }
    }
  }

  // 5 & 6. Multiple definitions and shadowed definitions under selected profile
  if (participating.length > 1) {
    const winningByKey = new Map<string, EnvVariableDefinition>();
    for (const part of participating) {
      for (const [key, def] of part.file.variables.entries()) {
        const winner = winningByKey.get(key);
        if (!winner) {
          winningByKey.set(key, def);
        } else {
          const modeLabel = context.mode ? `${context.framework} (${context.mode})` : context.framework;
          findings.push({
            kind: 'shadowed_definition',
            key,
            filePath: part.file.filePath,
            relativePath: part.file.relativePath || part.file.fileName,
            line: def.line,
            startCharacter: 0,
            endCharacter: key.length,
            severity: 'information',
            message: `Definition of '${key}' in '${part.file.relativePath || part.file.fileName}' is shadowed by '${winner.relativePath || winner.fileName}' under ${modeLabel} resolution.`,
          });
        }
      }
    }
  }

  return {
    findings,
    scannedFileCount,
    skippedLargeFiles,
    truncatedByLimit,
    templateFilePath: selectedTemplate?.filePath,
  };
}
