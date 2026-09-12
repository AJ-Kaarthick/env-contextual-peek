import { describe, it, expect } from 'vitest';
import { findEnvMatchesOnLine, getEnvMatchAtPosition } from '../src/detection/syntaxDetector';

describe('syntaxDetector', () => {
  describe('findEnvMatchesOnLine', () => {
    it('detects process.env dot notation', () => {
      const line = 'const db = process.env.DATABASE_URL;';
      const matches = findEnvMatchesOnLine(line);
      expect(matches).toHaveLength(1);
      expect(matches[0].key).toBe('DATABASE_URL');
      expect(matches[0].prefix).toBe('process.env');
      expect(matches[0].fullExpression).toBe('process.env.DATABASE_URL');
    });

    it('detects process.env double bracket notation', () => {
      const line = 'const secret = process.env["API_KEY"];';
      const matches = findEnvMatchesOnLine(line);
      expect(matches).toHaveLength(1);
      expect(matches[0].key).toBe('API_KEY');
      expect(matches[0].prefix).toBe('process.env');
      expect(matches[0].fullExpression).toBe('process.env["API_KEY"]');
    });

    it('detects process.env single bracket notation', () => {
      const line = "const secret = process.env['API_KEY'];";
      const matches = findEnvMatchesOnLine(line);
      expect(matches).toHaveLength(1);
      expect(matches[0].key).toBe('API_KEY');
      expect(matches[0].prefix).toBe('process.env');
      expect(matches[0].fullExpression).toBe("process.env['API_KEY']");
    });

    it('detects import.meta.env dot notation', () => {
      const line = 'const api = import.meta.env.VITE_BASE_URL;';
      const matches = findEnvMatchesOnLine(line);
      expect(matches).toHaveLength(1);
      expect(matches[0].key).toBe('VITE_BASE_URL');
      expect(matches[0].prefix).toBe('import.meta.env');
      expect(matches[0].fullExpression).toBe('import.meta.env.VITE_BASE_URL');
    });

    it('detects import.meta.env double bracket notation', () => {
      const line = 'const api = import.meta.env["VITE_BASE_URL"];';
      const matches = findEnvMatchesOnLine(line);
      expect(matches).toHaveLength(1);
      expect(matches[0].key).toBe('VITE_BASE_URL');
      expect(matches[0].prefix).toBe('import.meta.env');
      expect(matches[0].fullExpression).toBe('import.meta.env["VITE_BASE_URL"]');
    });

    it('detects import.meta.env single bracket notation', () => {
      const line = "const api = import.meta.env['VITE_BASE_URL'];";
      const matches = findEnvMatchesOnLine(line);
      expect(matches).toHaveLength(1);
      expect(matches[0].key).toBe('VITE_BASE_URL');
      expect(matches[0].prefix).toBe('import.meta.env');
      expect(matches[0].fullExpression).toBe("import.meta.env['VITE_BASE_URL']");
    });

    it('detects multiple env expressions on the same line', () => {
      const line = 'const port = process.env.PORT || import.meta.env["DEV_PORT"] || 3000;';
      const matches = findEnvMatchesOnLine(line);
      expect(matches).toHaveLength(2);
      expect(matches[0].key).toBe('PORT');
      expect(matches[1].key).toBe('DEV_PORT');
    });

    it('handles bracket notation with whitespace', () => {
      const line = 'const x = process.env[  "SPACED"  ];';
      const matches = findEnvMatchesOnLine(line);
      expect(matches).toHaveLength(1);
      expect(matches[0].key).toBe('SPACED');
    });

    it('returns empty array when line has no environment variables', () => {
      const line = 'const env = "development";';
      expect(findEnvMatchesOnLine(line)).toHaveLength(0);
    });

    it('ignores incomplete or invalid references', () => {
      expect(findEnvMatchesOnLine('const p = process.env;')).toHaveLength(0);
      expect(findEnvMatchesOnLine('const p = import.meta.env;')).toHaveLength(0);
      expect(findEnvMatchesOnLine('const p = process.env.;')).toHaveLength(0);
      expect(findEnvMatchesOnLine('const p = process.env[""];')).toHaveLength(0);
      expect(findEnvMatchesOnLine('const p = process.env[123];')).toHaveLength(0);
    });
  });

  describe('getEnvMatchAtPosition', () => {
    const line = 'const db = process.env.DATABASE_URL || process.env["BACKUP_URL"];';
    // 'const db = ' is 11 chars
    // 'process.env.DATABASE_URL' starts at 11, ends at 35
    // ' || ' is 4 chars
    // 'process.env["BACKUP_URL"]' starts at 39, ends at 64

    it('matches when cursor is at start of expression', () => {
      const match = getEnvMatchAtPosition(line, 11);
      expect(match).toBeDefined();
      expect(match?.key).toBe('DATABASE_URL');
    });

    it('matches when cursor is in middle of variable name', () => {
      const match = getEnvMatchAtPosition(line, 25);
      expect(match).toBeDefined();
      expect(match?.key).toBe('DATABASE_URL');
    });

    it('matches when cursor is at end of expression', () => {
      const match = getEnvMatchAtPosition(line, 35);
      expect(match).toBeDefined();
      expect(match?.key).toBe('DATABASE_URL');
    });

    it('matches the second expression when cursor is on it', () => {
      const match = getEnvMatchAtPosition(line, 45);
      expect(match).toBeDefined();
      expect(match?.key).toBe('BACKUP_URL');
    });

    it('returns undefined when cursor is outside any expression', () => {
      const match = getEnvMatchAtPosition(line, 3); // on 'const'
      expect(match).toBeUndefined();

      const matchBetween = getEnvMatchAtPosition(line, 37); // on '||'
      expect(matchBetween).toBeUndefined();
    });
  });
});
