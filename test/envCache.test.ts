import { describe, it, expect, vi } from 'vitest';
import { EnvCache } from '../src/env/envCache';
import * as scanner from '../src/env/envScanner';
import { EnvFile } from '../src/types';

describe('envCache', () => {
  it('loads and caches workspace files on initial call', async () => {
    const mockFile: EnvFile = {
      filePath: '/workspace/.env',
      fileName: '.env',
      relativePath: '.env',
      tier: 4,
      mtime: 12345,
      isConventionalTemplate: false,
      variables: new Map([
        ['API_KEY', { key: 'API_KEY', value: 'secret', line: 0, filePath: '/workspace/.env', fileName: '.env', relativePath: '.env', tier: 4 }]
      ]),
      duplicates: [],
      allOccurrences: [],
    };

    vi.spyOn(scanner, 'scanWorkspaceEnvFiles').mockResolvedValue([mockFile]);

    const cache = new EnvCache();
    const files = await cache.getEnvFiles();

    expect(files).toHaveLength(1);
    expect(files[0].fileName).toBe('.env');
    expect(files[0].variables.get('API_KEY')?.value).toBe('secret');

    // Second call should return cached files without calling scanWorkspaceEnvFiles again
    const spy = vi.spyOn(scanner, 'scanWorkspaceEnvFiles');
    const cachedFiles = await cache.getEnvFiles();
    expect(cachedFiles).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
  });

  it('deletes file from cache on delete event', async () => {
    const mockFile: EnvFile = {
      filePath: '/workspace/.env.local',
      fileName: '.env.local',
      relativePath: '.env.local',
      tier: 2,
      mtime: 12345,
      isConventionalTemplate: false,
      variables: new Map(),
      duplicates: [],
      allOccurrences: [],
    };

    vi.spyOn(scanner, 'scanWorkspaceEnvFiles').mockResolvedValue([mockFile]);

    const cache = new EnvCache();
    await cache.getEnvFiles();

    // Delete file
    cache.handleFileDelete({ fsPath: '/workspace/.env.local' } as any);

    const remaining = await cache.getEnvFiles();
    expect(remaining).toHaveLength(0);
  });
});
