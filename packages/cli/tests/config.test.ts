import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let directory: string;
let config: typeof import('../src/utils/config.js');
describe('CLI configuration', () => {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'teams-config-'));
    vi.resetModules();
    vi.doMock('../src/auth/config.js', () => ({ paths: { config: directory } }));
    config = await import('../src/utils/config.js');
  });

  afterEach(async () => {
    vi.doUnmock('../src/auth/config.js');
    vi.resetModules();
    await rm(directory, { recursive: true, force: true });
  });

  it('persists preferences across module reloads without leaving temporary files', async () => {
    expect(await config.getConfig('default-bot-location')).toBeUndefined();
    await config.setConfig('default-bot-location', 'azure');
    vi.resetModules();
    config = await import('../src/utils/config.js');
    expect(await config.getConfig('default-bot-location')).toBe('azure');
    expect(await readdir(directory)).toEqual(['config.json']);
    if (process.platform !== 'win32') {
      expect((await stat(join(directory, 'config.json'))).mode & 0o777).toBe(0o600);
    }
    expect(JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'))).toEqual({
      'default-bot-location': 'azure',
    });
  });

  it('preserves unrecognized entries without exposing them as settings', async () => {
    const existing = { 'default-bot-location': 'azure', unusedInternalEntry: { value: true } };
    await writeFile(join(directory, 'config.json'), JSON.stringify(existing));
    await config.setConfig('default-bot-location', 'tm');
    expect(await config.getConfig('default-bot-location')).toBe('tm');
    expect(await config.getConfig('unusedInternalEntry')).toBeUndefined();
    await expect(config.setConfig('unusedInternalEntry', 'manual-override')).rejects.toMatchObject({
      code: 'VALIDATION_FORMAT',
    });
    expect(JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'))).toEqual({
      ...existing, 'default-bot-location': 'tm',
    });
  });

  it('persists all Agent 365 defaults alongside bot preferences across reloads', async () => {
    const settings = {
      'default-bot-location': 'azure',
      'agent-default-usage-location': 'US',
      'agent-default-license': 'TEST_SKU',
      'agent-default-permissions': 'Mail.ReadWrite,Chat.ReadWrite',
    };
    for (const [key, value] of Object.entries(settings)) {
      expect(config.validateConfig(key, value)).toBeUndefined();
      await config.setConfig(key, value);
    }
    vi.resetModules();
    config = await import('../src/utils/config.js');
    for (const [key, value] of Object.entries(settings)) {
      expect(await config.getConfig(key)).toBe(value);
    }
    expect(JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'))).toEqual(settings);
    expect(await readdir(directory)).toEqual(['config.json']);
  });

  it.each([
    ['agent-default-usage-location', 'USA'],
    ['agent-default-license', ''],
    ['agent-default-permissions', '   '],
  ])('retains the validator for %s when writing settings', async (key, value) => {
    expect(config.validateConfig(key, value)).toEqual(expect.any(String));
    await expect(config.setConfig(key, value)).rejects.toMatchObject({ code: 'VALIDATION_FORMAT' });
    expect(await readdir(directory)).toEqual([]);
  });

  it.each([
    '{invalid', '[]', 'null', '{"default-bot-location":123}',
    '{"agent-default-usage-location":123}', '{"agent-default-license":false}',
    '{"agent-default-permissions":[]}',
  ])('does not overwrite invalid configuration: %s', async text => {
    await writeFile(join(directory, 'config.json'), text);
    await expect(config.getConfig('default-bot-location')).rejects.toMatchObject({ code: 'API_ERROR' });
    await expect(config.setConfig('default-bot-location', 'tm')).rejects.toMatchObject({ code: 'API_ERROR' });
    expect(await readFile(join(directory, 'config.json'), 'utf8')).toBe(text);
  });
});
