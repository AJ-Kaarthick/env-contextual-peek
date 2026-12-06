import { describe, it, expect } from 'vitest';
import {
  getFilePrecedenceTier,
  compareEnvFiles,
  resolveEnvVariable,
  MASKED_VALUE,
} from '../src/env/envResolver';
import { EnvFile } from '../src/types';

describe('envResolver', () => {
  describe('getFilePrecedenceTier', () => {
    it('ranks .env.*.local highest (Tier 1)', () => {
      expect(getFilePrecedenceTier('.env.development.local')).toBe(1);
      expect(getFilePrecedenceTier('.env.test.local')).toBe(1);
      expect(getFilePrecedenceTier('.env.production.local')).toBe(1);
    });

    it('ranks .env.local as Tier 2', () => {
      expect(getFilePrecedenceTier('.env.local')).toBe(2);
    });

    it('ranks .env.* defaults as Tier 3', () => {
      expect(getFilePrecedenceTier('.env.development')).toBe(3);
      expect(getFilePrecedenceTier('.env.production')).toBe(3);
      expect(getFilePrecedenceTier('.env.staging')).toBe(3);
    });

    it('ranks base .env as Tier 4', () => {
      expect(getFilePrecedenceTier('.env')).toBe(4);
    });

    it('ranks templates as Tier 5', () => {
      expect(getFilePrecedenceTier('.env.example')).toBe(5);
      expect(getFilePrecedenceTier('.env.sample')).toBe(5);
      expect(getFilePrecedenceTier('.env.template')).toBe(5);
    });

    it('ranks unknown .env variants as Tier 6', () => {
      expect(getFilePrecedenceTier('.env.custom.foo')).toBe(6);
    });
  });

  describe('compareEnvFiles', () => {
    it('sorts files by tier first', () => {
      const fileLocal: EnvFile = {
        filePath: '/workspace/.env.local',
        fileName: '.env.local',
        relativePath: '.env.local',
        tier: 2,
        mtime: 0,
        isConventionalTemplate: false,
        variables: new Map(),
        duplicates: [],
        allOccurrences: [],
      };
      const fileBase: EnvFile = {
        filePath: '/workspace/.env',
        fileName: '.env',
        relativePath: '.env',
        tier: 4,
        mtime: 0,
        isConventionalTemplate: false,
        variables: new Map(),
        duplicates: [],
        allOccurrences: [],
      };
      expect(compareEnvFiles(fileLocal, fileBase)).toBeLessThan(0);
      expect(compareEnvFiles(fileBase, fileLocal)).toBeGreaterThan(0);
    });
  });

  describe('resolveEnvVariable', () => {
    const createMockEnvFile = (
      fileName: string,
      tier: number,
      entries: Record<string, { value: string; line: number }>
    ): EnvFile => {
      const vars = new Map();
      for (const [key, { value, line }] of Object.entries(entries)) {
        vars.set(key, {
          key,
          value,
          line,
          filePath: `/workspace/${fileName}`,
          fileName,
          relativePath: fileName,
          tier,
        });
      }
      return {
        filePath: `/workspace/${fileName}`,
        fileName,
        relativePath: fileName,
        tier,
        mtime: 100,
        isConventionalTemplate: false,
        variables: vars,
        duplicates: [],
        allOccurrences: [],
      };
    };

    const fileDevLocal = createMockEnvFile('.env.development.local', 1, {
      PORT: { value: '8080', line: 1 },
      DEV_ONLY: { value: 'true', line: 2 },
    });

    const fileLocal = createMockEnvFile('.env.local', 2, {
      DATABASE_URL: { value: 'postgres://local-host:5432/db', line: 0 },
      PORT: { value: '4000', line: 1 },
    });

    const fileBase = createMockEnvFile('.env', 4, {
      DATABASE_URL: { value: 'postgres://default-host:5432/db', line: 3 },
      PORT: { value: '3000', line: 4 },
      APP_NAME: { value: 'My App', line: 5 },
    });

    const envFiles = [fileBase, fileDevLocal, fileLocal];

    it('resolves variable taking winning definition according to precedence', () => {
      // PORT is defined in all three files. Tier 1 (.env.development.local) should win.
      const resolved = resolveEnvVariable('PORT', envFiles, false);
      expect(resolved.status).toBe('configured');
      expect(resolved.primaryDefinition?.fileName).toBe('.env.development.local');
      expect(resolved.primaryDefinition?.value).toBe('8080');
      expect(resolved.primaryDefinition?.line).toBe(1);

      // Should track secondary definitions
      expect(resolved.otherDefinitions).toHaveLength(2);
      expect(resolved.otherDefinitions[0].fileName).toBe('.env.local');
      expect(resolved.otherDefinitions[1].fileName).toBe('.env');
    });

    it('resolves variable defined in lower-tier file when not in higher tier', () => {
      // DATABASE_URL is in .env.local (Tier 2) and .env (Tier 4)
      const resolved = resolveEnvVariable('DATABASE_URL', envFiles, false);
      expect(resolved.status).toBe('configured');
      expect(resolved.primaryDefinition?.fileName).toBe('.env.local');
      expect(resolved.otherDefinitions).toHaveLength(1);
      expect(resolved.otherDefinitions[0].fileName).toBe('.env');
    });

    it('resolves variable only in base .env', () => {
      const resolved = resolveEnvVariable('APP_NAME', envFiles, false);
      expect(resolved.status).toBe('configured');
      expect(resolved.primaryDefinition?.fileName).toBe('.env');
      expect(resolved.otherDefinitions).toHaveLength(0);
    });

    it('returns not_configured for missing variable', () => {
      const resolved = resolveEnvVariable('NON_EXISTENT_VAR', envFiles, false);
      expect(resolved.status).toBe('not_configured');
      expect(resolved.primaryDefinition).toBeUndefined();
      expect(resolved.otherDefinitions).toHaveLength(0);
    });

    it('masks values by default', () => {
      const resolved = resolveEnvVariable('DATABASE_URL', envFiles, false);
      expect(resolved.displayValue).toBe(MASKED_VALUE);
      expect(resolved.maskedValue).toBe(MASKED_VALUE);
    });

    it('shows unmasked values when showValues is true', () => {
      const resolved = resolveEnvVariable('DATABASE_URL', envFiles, true);
      expect(resolved.displayValue).toBe('postgres://local-host:5432/db');
    });

    it('handles empty env files collection gracefully', () => {
      const resolved = resolveEnvVariable('ANY_VAR', [], false);
      expect(resolved.status).toBe('not_configured');
    });

    it('breaks ties alphabetically within the same tier', () => {
      const fileA = createMockEnvFile('.env.alpha', 3, {
        VAR: { value: 'from-alpha', line: 0 },
      });
      const fileZ = createMockEnvFile('.env.zebra', 3, {
        VAR: { value: 'from-zebra', line: 0 },
      });
      // Both are Tier 3. fileA should win over fileZ alphabetically.
      const resolved = resolveEnvVariable('VAR', [fileZ, fileA], true);
      expect(resolved.primaryDefinition?.fileName).toBe('.env.alpha');
      expect(resolved.displayValue).toBe('from-alpha');
      expect(resolved.otherDefinitions[0].fileName).toBe('.env.zebra');
    });

    it('handles empty string values correctly for masked and unmasked display', () => {
      const fileWithEmpty = createMockEnvFile('.env.local', 2, {
        EMPTY_VAR: { value: '', line: 0 },
      });
      const resolvedMasked = resolveEnvVariable('EMPTY_VAR', [fileWithEmpty], false);
      expect(resolvedMasked.displayValue).toBe(MASKED_VALUE);

      const resolvedUnmasked = resolveEnvVariable('EMPTY_VAR', [fileWithEmpty], true);
      expect(resolvedUnmasked.displayValue).toBe('(empty)');
    });
  });
});
