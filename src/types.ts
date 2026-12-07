export type FrameworkId = 'vite' | 'nextjs' | 'node' | 'dotenv' | 'generic';

export type ContextDetectionSource =
  | 'manual'
  | 'manual_assumed_convention'
  | 'script_selected'
  | 'script_inferred'
  | 'config_static'
  | 'unresolved'
  | 'unknown';

export type FieldCertainty = 'confirmed' | 'inferred' | 'unknown';

export type ResolutionReadiness =
  | 'ready'
  | 'unresolved_no_loader'
  | 'unresolved_ambiguity'
  | 'unresolved_dynamic'
  | 'disabled';

export interface EnvPrefixConfig {
  prefixes: string[];
  certainty: FieldCertainty;
  isInvalidEmpty: boolean;
  source: string;
}

export interface NodeEnvFileEntry {
  rawArg: string;
  resolvedPath: string | null;
  optional: boolean;
  certainty: FieldCertainty;
}

export type DotenvInvocationKind = 'preload' | 'cli' | 'api_config';

export interface DotenvConfigSpec {
  invocationKind: DotenvInvocationKind;
  paths: string[];
  override: boolean;
  customProcessEnv: boolean;
  certainty: FieldCertainty;
  reachability: 'entry_script' | 'package_main' | 'candidate_only' | 'unknown';
  sourceFile: string;
  envOverridesApplied?: {
    hasDotenvConfigPath: boolean;
    hasDotenvConfigOverride: boolean;
    hasDotenvCliPath: boolean;
    hasDotenvCliOverride: boolean;
  };
}

export interface NextEnvLoaderSpec {
  sourceFile: string;
  projectDir: string | null;
  devArgument: boolean | 'omitted' | 'dynamic';
  certainty: FieldCertainty;
  reachability: 'test_setup' | 'entry_script' | 'candidate_only' | 'unknown';
}

export interface RunProfileCandidate {
  id: string;
  label: string;
  framework: FrameworkId;
  mode: string | null;
  cwd: string | null;
  cwdCertainty: FieldCertainty;
  viteCliRoot?: string | null;
  viteCliRootCertainty?: FieldCertainty;
  nodeEnvFiles?: NodeEnvFileEntry[];
  dotenvConfig?: DotenvConfigSpec;
  nextEnvLoader?: NextEnvLoaderSpec;
  uncertaintyReasons: string[];
}

export interface EnvironmentContext {
  projectId: string;
  workspaceRoot: string;
  packageRoot: string;
  projectName: string;
  framework: FrameworkId;
  resolutionReadiness: ResolutionReadiness;

  viteRoot: string | null;
  viteRootCertainty: FieldCertainty;

  mode: string | null;
  modeCertainty: FieldCertainty;
  suggestedMode?: string;
  selectedRunProfileId?: string;
  runProfiles: RunProfileCandidate[];

  contextSource: ContextDetectionSource;
  detectionNotes: string[];

  envDir: string | null;
  envDirCertainty: FieldCertainty;
  envPrefix: EnvPrefixConfig;

  nodeEnvFiles?: NodeEnvFileEntry[];
  dotenvConfig?: DotenvConfigSpec;
  nextEnvLoader?: NextEnvLoaderSpec;
  nextConfigEnvKeys?: string[];
  nextConfigEnvCertainty?: FieldCertainty;

  selectedTemplatePath?: string;
}

/**
 * Definition of a single environment variable extracted from a .env* file.
 */
export interface EnvVariableDefinition {
  /** The variable name, e.g. DATABASE_URL */
  key: string;
  /** The raw unmasked value extracted from the file */
  value: string;
  /** Zero-indexed line number in the source file */
  line: number;
  /** Absolute file path */
  filePath: string;
  /** File name, e.g. .env.local */
  fileName: string;
  /** Path relative to the workspace root */
  relativePath: string;
  /** Deterministic precedence tier (optional legacy/fallback rank) */
  tier: number;
  /** Whether the extracted value is empty */
  isEmpty?: boolean;
}

/**
 * Parsed representation of a .env* file.
 */
export interface EnvFile {
  /** Absolute file path */
  filePath: string;
  /** Base file name */
  fileName: string;
  /** Workspace-relative path */
  relativePath: string;
  /** Enclosing project root (or workspace folder if unattached) */
  projectRoot?: string;
  /** Legacy precedence tier */
  tier: number;
  /** File modification timestamp in ms */
  mtime: number;
  /** Conventional template role (.env.example, .env.sample, .env.template, etc.) */
  isConventionalTemplate: boolean;
  /** Effective map of variable name to definition (last occurrence wins within a file) */
  variables: Map<string, EnvVariableDefinition>;
  /** Overridden duplicate entries within this file */
  duplicates: EnvVariableDefinition[];
  /** Every parsed definition occurrence in file order */
  allOccurrences: EnvVariableDefinition[];
}

export interface ParticipatingEnvFile {
  file: EnvFile;
  precedenceRank: number;
  inclusionReason: string;
}

/**
 * Result of resolving a variable across participating .env* files.
 */
export interface ResolvedEnvVariable {
  /** Variable name */
  key: string;
  /** Status indicating whether a definition was found */
  status: 'configured' | 'not_configured';
  /** The winning definition according to active context resolution */
  primaryDefinition?: EnvVariableDefinition;
  /** Lower-precedence participating definitions */
  otherDefinitions: EnvVariableDefinition[];
  /** Candidate definitions when context readiness prevents asserting a runtime winner */
  candidateDefinitions?: EnvVariableDefinition[];
  /** Matching template definitions (for helpful provenance when missing from runtime) */
  templateDefinitions?: EnvVariableDefinition[];
  /** Masked value (e.g. ••••••••) */
  maskedValue?: string;
  /** Value to display (masked or unmasked depending on user settings) */
  displayValue?: string;
  /** Explanation of why the primary definition won */
  precedenceReason?: string;
}

export type EnvAccessKind = 'dot' | 'bracket';

/**
 * Environment variable reference detected in source code.
 */
export interface EnvMatch {
  /** Variable identifier, e.g. DATABASE_URL */
  key: string;
  /** Full expression as written, e.g. process.env.DATABASE_URL or import.meta.env['API_KEY'] */
  fullExpression: string;
  /** Prefix type, e.g. 'process.env' or 'import.meta.env' */
  prefix: 'process.env' | 'import.meta.env';
  /** Access syntax form */
  accessKind: EnvAccessKind;
  /** Zero-indexed start line (0 for line-only helpers) */
  startLine: number;
  /** Start character column on startLine */
  startCharacter: number;
  /** Zero-indexed end line */
  endLine: number;
  /** End character column on endLine */
  endCharacter: number;
}

export type ExposureClassification =
  | 'not_exposed'
  | 'public_variable'
  | 'sensitive_name_exposed'
  | 'invalid_config'
  | 'unknown_exposure'
  | 'non_inlined_dynamic_access';

export interface ExposureAnalysis {
  classification: ExposureClassification;
  reason?: string;
  matchedRule?: string;
}

export type AuditFindingKind =
  | 'missing_from_template'
  | 'unused_template_key'
  | 'duplicate_in_file'
  | 'empty_definition'
  | 'shadowed_definition';

export interface AuditFinding {
  kind: AuditFindingKind;
  key: string;
  filePath: string;
  relativePath: string;
  line: number;
  startCharacter: number;
  endCharacter: number;
  message: string;
  severity: 'warning' | 'information';
  templatePath?: string;
}

/**
 * Configuration options for the extension.
 */
export interface ExtensionConfig {
  /** Whether to show unmasked values in hover */
  showValues: boolean;
}
