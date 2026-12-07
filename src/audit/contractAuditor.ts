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
import { isPathInside } from '../context/projectDetector';
import { findEnvMatchesInText } from '../detection/syntaxDetector';

export const MAX_AUDIT_SOURCE_FILES = 2000;
export const MAX_AUDIT_FILE_SIZE_BYTES = 1024 * 1024; // 1 MB

export interface SourceReferenceRecord {
  filePath: string;
  relativePath: string;
  match: EnvMatch;
}

export interface CachedSourceFileEntry {
  filePath: string;
  relativePath: string;
  mtime: number;
  size: number;
  matchesSignature: string;
  matches: EnvMatch[];
}

export interface SourceScanResult {
  references: SourceReferenceRecord[];
  scannedFileCount: number;
  skippedLargeFiles: number;
  truncatedByLimit: boolean;
  cancelled: boolean;
  sourceCache: Map<string, CachedSourceFileEntry>;
}

export interface ContractAuditResult {
  findings: AuditFinding[];
  scannedFileCount: number;
  skippedLargeFiles: number;
  truncatedByLimit: boolean;
  templateFilePath?: string;
}

/**
 * Location-aware signature of extracted EnvMatches in a source file.
 * Line/column shifts (e.g. inserting a comment line above a reference) change the signature
 * so diagnostic positions stay accurate, while comment/whitespace edits that don't shift
 * any EnvMatch position keep the identical signature.
 */
export function computeEnvMatchesSignature(matches: EnvMatch[]): string {
  return matches
    .map(
      (m) =>
        `${m.prefix}:${m.accessKind}:${m.key}@${m.startLine}:${m.startCharacter}-${m.endLine}:${m.endCharacter}`
    )
    .join('|');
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

function buildSourceExcludeGlob(packageRoot: string, excludedChildRoots?: string[]): string {
  const baseEntries = ENV_GLOB_EXCLUDE.startsWith('{') && ENV_GLOB_EXCLUDE.endsWith('}')
    ? ENV_GLOB_EXCLUDE.slice(1, -1).split(',')
    : [ENV_GLOB_EXCLUDE];
  const entries = new Set<string>(baseEntries);

  if (excludedChildRoots && excludedChildRoots.length > 0) {
    const normPkg = path.normalize(packageRoot);
    for (const childRoot of excludedChildRoots) {
      const normChild = path.normalize(childRoot);
      if (normChild === normPkg || !isPathInside(normPkg, normChild)) {
        continue;
      }
      const wsFolder =
        typeof vscode.workspace.getWorkspaceFolder === 'function'
          ? vscode.workspace.getWorkspaceFolder(vscode.Uri.file(normChild))
          : undefined;
      const baseRef = wsFolder ? wsFolder.uri.fsPath : normPkg;
      const rel = path.relative(baseRef, normChild).split(path.sep).join('/').replace(/^\/+|\/+$/g, '');
      if (rel && !rel.startsWith('..')) {
        entries.add(wsFolder ? `${rel}/**` : `**/${rel}/**`);
      }
    }
  }

  return `{${Array.from(entries).join(',')}}`;
}

/**
 * Performs a bounded, cancellable scan of JS/TS source files strictly owned by `packageRoot`.
 * Excludes dependency/build directories and known nested child project roots, skips files > MAX_AUDIT_FILE_SIZE_BYTES,
 * skips non-owned files via `shouldIncludeFile` before applying the `maxFiles` cap, and reuses
 * unchanged cached source entries when `existingSourceCache` is supplied and `forceFullRescan` is false.
 */
export async function scanProjectSourceReferences(
  packageRoot: string,
  token?: vscode.CancellationToken,
  options: {
    maxFiles?: number;
    maxFileSizeBytes?: number;
    shouldIncludeFile?: (fsPath: string) => boolean;
    excludedChildRoots?: string[];
    existingSourceCache?: Map<string, CachedSourceFileEntry>;
    forceFullRescan?: boolean;
  } = {}
): Promise<SourceScanResult> {
  const maxFiles = options.maxFiles ?? MAX_AUDIT_SOURCE_FILES;
  const maxFileSizeBytes = options.maxFileSizeBytes ?? MAX_AUDIT_FILE_SIZE_BYTES;
  const shouldIncludeFile = options.shouldIncludeFile;
  const prevCache = options.forceFullRescan ? undefined : options.existingSourceCache;
  const nextSourceCache = new Map<string, CachedSourceFileEntry>();

  const pattern = new vscode.RelativePattern(
    packageRoot,
    '**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts}'
  );
  const excludeGlob = buildSourceExcludeGlob(packageRoot, options.excludedChildRoots);

  const hardRawCap = Math.min(20000, Math.max(maxFiles * 16, MAX_AUDIT_SOURCE_FILES));
  let fetchLimit = maxFiles + 1;
  let ownedUris: vscode.Uri[] = [];

  while (true) {
    if (token?.isCancellationRequested) {
      return {
        references: [],
        scannedFileCount: 0,
        skippedLargeFiles: 0,
        truncatedByLimit: false,
        cancelled: true,
        sourceCache: nextSourceCache,
      };
    }

    const uris = await vscode.workspace.findFiles(
      pattern,
      excludeGlob,
      fetchLimit,
      token
    );

    let rejectedCount = 0;
    const nextOwned: vscode.Uri[] = [];
    const seenOwned = new Set<string>();
    for (const u of uris) {
      const norm = path.normalize(u.fsPath);
      if (seenOwned.has(norm)) {
        continue;
      }
      if (isExcludedPath(u.fsPath) || (shouldIncludeFile && !shouldIncludeFile(u.fsPath))) {
        rejectedCount++;
        continue;
      }
      seenOwned.add(norm);
      nextOwned.push(u);
    }
    ownedUris = nextOwned;

    if (
      ownedUris.length > maxFiles ||
      rejectedCount === 0 ||
      uris.length < fetchLimit ||
      fetchLimit >= hardRawCap
    ) {
      break;
    }

    const nextFetchLimit = Math.min(hardRawCap, fetchLimit * 2);
    if (nextFetchLimit <= fetchLimit) {
      break;
    }
    fetchLimit = nextFetchLimit;
  }

  const truncatedByLimit = ownedUris.length > maxFiles;
  const boundedUris = truncatedByLimit ? ownedUris.slice(0, maxFiles) : ownedUris;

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
        sourceCache: nextSourceCache,
      };
    }

    if (isExcludedPath(uri.fsPath)) {
      continue;
    }

    const normPath = path.normalize(uri.fsPath);

    try {
      const stat = await vscode.workspace.fs.stat(uri);
      if (typeof stat.size === 'number' && stat.size > maxFileSizeBytes) {
        skippedLargeFiles++;
        continue;
      }

      const cached = prevCache?.get(normPath);
      if (
        cached &&
        cached.mtime === stat.mtime &&
        cached.size === stat.size
      ) {
        nextSourceCache.set(normPath, cached);
        scannedFileCount++;
        for (const match of cached.matches) {
          references.push({
            filePath: normPath,
            relativePath: cached.relativePath,
            match,
          });
        }
        continue;
      }

      const bytes = await vscode.workspace.fs.readFile(uri);
      const content = new TextDecoder('utf-8').decode(bytes);
      scannedFileCount++;

      const matches = findEnvMatchesInText(content);
      const relativePath =
        path.relative(packageRoot, normPath) || path.basename(normPath);

      nextSourceCache.set(normPath, {
        filePath: normPath,
        relativePath,
        mtime: stat.mtime,
        size: stat.size ?? bytes.byteLength,
        matchesSignature: computeEnvMatchesSignature(matches),
        matches,
      });

      for (const match of matches) {
        references.push({
          filePath: normPath,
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
    sourceCache: nextSourceCache,
  };
}

/**
 * Pure audit analyzer cleanly separating:
 * 1. Context-independent file-local structural checks (duplicate_in_file, empty_definition)
 * 2. Template-dependent contract checks (missing_from_template, unused_template_key)
 * 3. Precedence-dependent checks (shadowed_definition — ONLY when resolutionReadiness === 'ready')
 *
 * Never emits raw secret values.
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

  // 1. Template-dependent checks (require an unambiguous/selected template)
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

  const participating = getParticipatingEnvFilesForContext(context, projectEnvFiles);

  // 2. Context-independent file-local structural checks (run regardless of resolutionReadiness)
  const filesForDuplicateChecks = new Map<string, EnvFile>();
  const filesForEmptyChecks = new Map<string, EnvFile>();

  for (const file of projectEnvFiles) {
    // Check duplicates on every .env* file owned by the project (including unselected templates)
    filesForDuplicateChecks.set(file.filePath, file);
    // Check empty definitions on non-template .env* files regardless of resolutionReadiness
    if (!file.isConventionalTemplate) {
      filesForEmptyChecks.set(file.filePath, file);
    }
  }
  // Treat explicitly participating runtime-loaded files (including conventional template filenames
  // targeted via statically established Node --env-file or dotenv loaders) as runtime files for empty checks
  for (const part of participating) {
    filesForDuplicateChecks.set(part.file.filePath, part.file);
    if (
      !part.file.isConventionalTemplate ||
      context.framework === 'node' ||
      context.framework === 'dotenv'
    ) {
      filesForEmptyChecks.set(part.file.filePath, part.file);
    }
  }

  for (const file of filesForDuplicateChecks.values()) {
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

  for (const file of filesForEmptyChecks.values()) {
    for (const def of file.variables.values()) {
      if (def.isEmpty) {
        findings.push({
          kind: 'empty_definition',
          key: def.key,
          filePath: file.filePath,
          relativePath: file.relativePath || file.fileName,
          line: def.line,
          startCharacter: 0,
          endCharacter: def.key.length,
          severity: 'information',
          message: `Variable '${def.key}' is defined with an empty value in '${file.relativePath || file.fileName}'.`,
        });
      }
    }
  }

  // 3. Precedence-dependent checks (ONLY when framework/loader precedence is confidently ready)
  if (context.resolutionReadiness === 'ready' && participating.length > 1) {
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
