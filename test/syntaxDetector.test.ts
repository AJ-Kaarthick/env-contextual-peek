import { describe, it, expect } from 'vitest';
import {
  findEnvMatchesOnLine,
  getEnvMatchAtPosition,
  findEnvMatchesInText,
  getEnvMatchAtPositionInText,
} from '../src/detection/syntaxDetector';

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
      // Dynamic unquoted lookup and mismatched quotes must NOT match
      expect(findEnvMatchesOnLine('const p = process.env[dynamicKey];')).toHaveLength(0);
      expect(findEnvMatchesOnLine('const p = process.env["MISMATCH\'];')).toHaveLength(0);
    });

    it('records accessKind as dot vs bracket', () => {
      const dot = findEnvMatchesOnLine('const a = process.env.NEXT_PUBLIC_URL;');
      expect(dot[0].accessKind).toBe('dot');
      const bracket = findEnvMatchesOnLine('const b = process.env["NEXT_PUBLIC_URL"];');
      expect(bracket[0].accessKind).toBe('bracket');
    });

    it('ignores references inside comments, string literals, and non-interpolated templates', () => {
      expect(findEnvMatchesOnLine('// const x = process.env.IN_COMMENT;')).toHaveLength(0);
      expect(findEnvMatchesOnLine('/* process.env.IN_BLOCK_COMMENT */')).toHaveLength(0);
      expect(findEnvMatchesOnLine('const s = "process.env.IN_DOUBLE_STRING";')).toHaveLength(0);
      expect(findEnvMatchesOnLine("const s = 'process.env.IN_SINGLE_STRING';")).toHaveLength(0);
      expect(findEnvMatchesOnLine('const t = `process.env.IN_TEMPLATE_TEXT`;')).toHaveLength(0);
      expect(findEnvMatchesOnLine('const r = /https?:\\/\\//; const k = process.env.AFTER_REGEX;')).toHaveLength(1);
    });

    it('detects references inside template literal interpolations', () => {
      const line = 'const url = `https://${process.env.API_HOST}/v1/${import.meta.env.VITE_PATH}`;';
      const matches = findEnvMatchesOnLine(line);
      expect(matches).toHaveLength(2);
      expect(matches[0].key).toBe('API_HOST');
      expect(matches[1].key).toBe('VITE_PATH');
    });
  });

  describe('findEnvMatchesInText (multiline)', () => {
    it('ignores multiline block comments and multiline strings while keeping accurate line numbers', () => {
      const code = [
        '/*',
        '  process.env.IGNORED_IN_COMMENT',
        '*/',
        'const msg = `hello',
        '  process.env.IGNORED_IN_TEMPLATE',
        '  ${process.env.REAL_IN_TEMPLATE}',
        '`;',
        'const db = process.env.REAL_DB;',
      ].join('\n');

      const matches = findEnvMatchesInText(code);
      expect(matches).toHaveLength(2);
      expect(matches[0].key).toBe('REAL_IN_TEMPLATE');
      expect(matches[0].startLine).toBe(5);
      expect(matches[1].key).toBe('REAL_DB');
      expect(matches[1].startLine).toBe(7);

      const posMatch = getEnvMatchAtPositionInText(code, 7, 25);
      expect(posMatch?.key).toBe('REAL_DB');
      expect(getEnvMatchAtPositionInText(code, 1, 10)).toBeUndefined();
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
