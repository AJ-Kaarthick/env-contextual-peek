import { describe, it, expect } from 'vitest';
import { parseEnvContent, parseEnvContentDetailed } from '../src/env/envParser';

describe('envParser', () => {
  it('parses basic KEY=VALUE pairs', () => {
    const content = `
PORT=3000
HOST=localhost
`;
    const result = parseEnvContent(content, { fileName: '.env' });
    expect(result.size).toBe(2);
    expect(result.get('PORT')?.value).toBe('3000');
    expect(result.get('HOST')?.value).toBe('localhost');
  });

  it('handles optional export prefix', () => {
    const content = `
export API_KEY=secret123
export\tDATABASE_URL=postgres://localhost/db
`;
    const result = parseEnvContent(content);
    expect(result.get('API_KEY')?.value).toBe('secret123');
    expect(result.get('DATABASE_URL')?.value).toBe('postgres://localhost/db');
  });

  it('handles comments and ignores comment-only lines', () => {
    const content = `
# This is a full-line comment
DATABASE_URL=postgres://localhost:5432/mydb # inline comment
API_KEY=abc12345#not-an-inline-comment-no-space
`;
    const result = parseEnvContent(content);
    expect(result.size).toBe(2);
    expect(result.get('DATABASE_URL')?.value).toBe('postgres://localhost:5432/mydb');
    // Without whitespace before #, it is treated as part of the unquoted value
    expect(result.get('API_KEY')?.value).toBe('abc12345#not-an-inline-comment-no-space');
  });

  it('handles quotes containing # without treating as comments', () => {
    const content = `
COLOR="#ff0000" # red color
SPECIAL="value#with#hashes"
SINGLE='hash#in#single'
`;
    const result = parseEnvContent(content);
    expect(result.get('COLOR')?.value).toBe('#ff0000');
    expect(result.get('SPECIAL')?.value).toBe('value#with#hashes');
    expect(result.get('SINGLE')?.value).toBe('hash#in#single');
  });

  it('handles escape sequences in double quotes', () => {
    const content = `
ESCAPED="line1\\nline2\\ttab\\\"quote\\\\slash"
`;
    const result = parseEnvContent(content);
    expect(result.get('ESCAPED')?.value).toBe('line1\nline2\ttab"quote\\slash');
  });

  it('handles single quotes literally', () => {
    const content = `
RAW='hello\\nworld'
`;
    const result = parseEnvContent(content);
    expect(result.get('RAW')?.value).toBe('hello\\nworld');
  });

  it('handles empty values and whitespace', () => {
    const content = `
EMPTY=
EMPTY_QUOTED=""
EMPTY_SINGLE=''
   SPACED_KEY   =   spaced_value   
`;
    const result = parseEnvContent(content);
    expect(result.get('EMPTY')?.value).toBe('');
    expect(result.get('EMPTY_QUOTED')?.value).toBe('');
    expect(result.get('EMPTY_SINGLE')?.value).toBe('');
    expect(result.get('SPACED_KEY')?.value).toBe('spaced_value');
  });

  it('handles multiline values across multiple lines', () => {
    const content = `
MULTI="first line
second line
third line"
AFTER=123
`;
    const result = parseEnvContent(content);
    expect(result.get('MULTI')?.value).toBe('first line\nsecond line\nthird line');
    expect(result.get('AFTER')?.value).toBe('123');
  });

  it('preserves accurate 0-indexed line numbers', () => {
    const content = `# Comment line 0
PORT=3000
# Comment line 2
DATABASE_URL=postgres://localhost
`;
    const result = parseEnvContent(content);
    expect(result.get('PORT')?.line).toBe(1);
    expect(result.get('DATABASE_URL')?.line).toBe(3);
  });

  it('gracefully recovers from malformed lines without crashing', () => {
    const content = `
this is not an env definition
=no_key
123_invalid_key=val
VALID_KEY=valid_val
another bad line without equals
`;
    const result = parseEnvContent(content);
    expect(result.size).toBe(1);
    expect(result.get('VALID_KEY')?.value).toBe('valid_val');
  });

  it('does not execute shell commands or eval arbitrary expressions', () => {
    const content = `
CMD=\`rm -rf /\`
SUB=$(whoami)
`;
    const result = parseEnvContent(content);
    expect(result.get('CMD')?.value).toBe('`rm -rf /`');
    expect(result.get('SUB')?.value).toBe('$(whoami)');
  });

  it('handles values containing multiple equal signs (e.g. connection strings or base64)', () => {
    const content = `
CONN=postgres://user:pass=word@localhost:5432/db?ssl=true&retry=3
BASE64=aGVsbG8gd29ybGQ===
`;
    const result = parseEnvContent(content);
    expect(result.get('CONN')?.value).toBe('postgres://user:pass=word@localhost:5432/db?ssl=true&retry=3');
    expect(result.get('BASE64')?.value).toBe('aGVsbG8gd29ybGQ===');
  });

  it('handles CRLF Windows line endings seamlessly', () => {
    const content = "PORT=5000\r\nHOST=0.0.0.0\r\nDEBUG=true\r\n";
    const result = parseEnvContent(content);
    expect(result.size).toBe(3);
    expect(result.get('PORT')?.value).toBe('5000');
    expect(result.get('HOST')?.value).toBe('0.0.0.0');
    expect(result.get('DEBUG')?.value).toBe('true');
  });

  it('recovers gracefully from unterminated quotes at EOF', () => {
    const content = `
VALID=before
BROKEN="unterminated string at end of file`;
    const result = parseEnvContent(content);
    expect(result.get('VALID')?.value).toBe('before');
    expect(result.get('BROKEN')?.value).toBe('unterminated string at end of file');
  });

  it('returns empty map for empty or whitespace-only content', () => {
    expect(parseEnvContent('').size).toBe(0);
    expect(parseEnvContent('   \n\n\t  \n').size).toBe(0);
  });

  it('records duplicate definitions within the same file with line numbers', () => {
    const content = `
API_KEY=first
PORT=3000
API_KEY=second
API_KEY=third
`;
    const detailed = parseEnvContentDetailed(content, { fileName: '.env.local' });
    expect(detailed.variables.get('API_KEY')?.value).toBe('third');
    expect(detailed.variables.get('API_KEY')?.line).toBe(4);
    expect(detailed.duplicates).toHaveLength(2);
    expect(detailed.duplicates[0].line).toBe(1);
    expect(detailed.duplicates[0].value).toBe('first');
    expect(detailed.duplicates[1].line).toBe(3);
    expect(detailed.duplicates[1].value).toBe('second');
    expect(detailed.allOccurrences).toHaveLength(4);
  });

  it('marks empty values with isEmpty flag', () => {
    const content = `EMPTY=\nNON_EMPTY=val`;
    const detailed = parseEnvContentDetailed(content);
    expect(detailed.variables.get('EMPTY')?.isEmpty).toBe(true);
    expect(detailed.variables.get('NON_EMPTY')?.isEmpty).toBe(false);
  });
});
