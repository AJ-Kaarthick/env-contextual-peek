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
  /** Deterministic precedence tier (lower number = higher priority) */
  tier: number;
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
  /** Deterministic precedence tier */
  tier: number;
  /** File modification timestamp in ms */
  mtime: number;
  /** Map of variable name to definition */
  variables: Map<string, EnvVariableDefinition>;
}

/**
 * Result of resolving a variable across discovered .env* files.
 */
export interface ResolvedEnvVariable {
  /** Variable name */
  key: string;
  /** Status indicating whether a definition was found */
  status: 'configured' | 'not_configured';
  /** The winning definition according to deterministic resolution precedence */
  primaryDefinition?: EnvVariableDefinition;
  /** Other definitions found in lower-precedence files */
  otherDefinitions: EnvVariableDefinition[];
  /** Masked value (e.g. ••••••••) */
  maskedValue?: string;
  /** Value to display (masked or unmasked depending on user settings) */
  displayValue?: string;
}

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
  /** Start character column on the line */
  startCharacter: number;
  /** End character column on the line */
  endCharacter: number;
}

/**
 * Configuration options for the extension.
 */
export interface ExtensionConfig {
  /** Whether to show unmasked values in hover */
  showValues: boolean;
}
