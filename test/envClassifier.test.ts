import { describe, it, expect } from 'vitest';
import { isConventionalTemplateFile } from '../src/env/envClassifier';

describe('envClassifier', () => {
  it('identifies conventional template filenames', () => {
    expect(isConventionalTemplateFile('.env.example')).toBe(true);
    expect(isConventionalTemplateFile('.env.sample')).toBe(true);
    expect(isConventionalTemplateFile('.env.template')).toBe(true);
    expect(isConventionalTemplateFile('.env.dist')).toBe(true);
    expect(isConventionalTemplateFile('.env.schema')).toBe(true);
    expect(isConventionalTemplateFile('/workspace/apps/web/.env.local.example')).toBe(true);
    expect(isConventionalTemplateFile('.env.production.template')).toBe(true);
  });

  it('does not classify runtime env files as conventional templates', () => {
    expect(isConventionalTemplateFile('.env')).toBe(false);
    expect(isConventionalTemplateFile('.env.local')).toBe(false);
    expect(isConventionalTemplateFile('.env.development')).toBe(false);
    expect(isConventionalTemplateFile('.env.production.local')).toBe(false);
    expect(isConventionalTemplateFile('.env.test')).toBe(false);
    expect(isConventionalTemplateFile('config.json')).toBe(false);
  });
});
