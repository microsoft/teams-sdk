import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const denySdk = new URL('./helpers/telemetry-deny-sdk.mjs', import.meta.url).href;
const fixtures: string[] = [];

interface CliFixture {
  root: string;
  work: string;
  profile: string;
  env: NodeJS.ProcessEnv;
}

interface CliResult {
  stdout: string;
  stderr: string;
  status: number | null;
}

interface ConfigOutput {
  values: { telemetry: 'on' | 'off' };
}

interface PreviewEnvelope {
  name: string;
  time: string;
  data: {
    telemetryMarker: string;
    result: string;
    durationMs?: number;
    invocationId: string;
    correlationId: string;
    installationId: string;
    sequence: number;
  };
}

async function fixture(): Promise<CliFixture> {
  const root = await mkdtemp(join(tmpdir(), 'teams-telemetry-cli-'));
  fixtures.push(root);
  const profile = join(root, 'profile');
  const work = join(root, 'work');
  await mkdir(profile);
  await mkdir(work);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: '1',
    FORCE_COLOR: '0',
    APPDATA: join(profile, 'roaming'),
    LOCALAPPDATA: join(profile, 'local'),
    XDG_CONFIG_HOME: join(profile, 'config'),
    XDG_DATA_HOME: join(profile, 'data'),
    XDG_CACHE_HOME: join(profile, 'cache'),
    HOME: profile,
    USERPROFILE: profile,
  };
  delete env.NO_COLOR;
  delete env.TEAMS_CLI_TELEMETRY_DEBUG;
  delete env.CLIENT_ID;
  delete env.CLIENT_SECRET;
  delete env.TENANT_ID;
  return { root, profile, work, env };
}

function run(test: CliFixture, args: string[], env: NodeJS.ProcessEnv = {}): CliResult {
  const result = spawnSync(
    process.execPath,
    ['--import', denySdk, cli, '--disable-auto-update', ...args],
    {
      cwd: test.work,
      env: { ...test.env, ...env },
      encoding: 'utf8',
      timeout: 15000,
      windowsHide: true,
    }
  );
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

async function files(directory: string): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  const result: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await files(path)));
    else if (entry.isFile()) result.push(path);
  }
  return result.sort();
}

function previews(stderr: string): PreviewEnvelope[] {
  return stderr
    .split(/\r?\n/)
    .filter((line: string) => line.startsWith('{"name":"TeamsSDKCLI"'))
    .map((line: string) => JSON.parse(line) as PreviewEnvelope);
}

afterEach(async () => {
  for (const root of fixtures.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('telemetry configuration and inactive CLI behavior', () => {
  it('reports the default off setting as JSON without creating state or importing the SDK', async () => {
    const test = await fixture();
    const result = run(test, ['config', 'get', 'telemetry', '--json']);
    expect(result.status).toBe(0);
    const output: ConfigOutput = JSON.parse(result.stdout);
    expect(output.values.telemetry).toBe('off');
    expect(await files(test.profile)).toEqual([]);
    expect(result.stderr).toBe('');
  });

  it('persists explicit consent but remains completely inert without configured destinations', async () => {
    const test = await fixture();
    expect(run(test, ['config', 'set', 'telemetry', 'on', '--json']).status).toBe(0);
    const stateFiles = await files(test.profile);
    expect(stateFiles).toHaveLength(1);
    const statePath = stateFiles[0];
    const before = await readFile(statePath, 'utf8');
    expect(run(test, ['--version']).status).toBe(0);
    expect(run(test, ['project', 'new', 'typescript', '--json']).status).toBe(1);
    expect(await files(test.profile)).toEqual(stateFiles);
    expect(await readFile(statePath, 'utf8')).toBe(before);
    const output: ConfigOutput = JSON.parse(
      run(test, ['config', 'get', 'telemetry', '--json']).stdout
    );
    expect(output.values.telemetry).toBe('on');
  });

  it('never treats zero-valued vetoes or --yes as positive consent', async () => {
    const test = await fixture();
    const result = run(test, ['--yes', '--version'], {
      DO_NOT_TRACK: '0',
      TEAMS_CLI_TELEMETRY_OPTOUT: '0',
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(await files(test.profile)).toEqual([]);
  });

  it('rejects invalid telemetry settings without writing ordinary configuration', async () => {
    const test = await fixture();
    const result = run(test, ['config', 'set', 'telemetry', 'yes', '--json']);
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_FORMAT', message: expect.stringMatching(/on.*off|off.*on/) },
    });
    expect(await files(test.profile)).toEqual([]);
  });
});

describe('telemetry dry-run preview', () => {
  it.each([
    ['version', ['--version']],
    ['JSON help', ['--help', '--json']],
    ['parser failure', ['--not-a-command']],
  ])('previews first use on %s without importing the SDK or writing state', async (_name, args) => {
    const test = await fixture();
    const result = run(test, args, { TEAMS_CLI_TELEMETRY_DEBUG: '1' });
    const rows = previews(result.stderr);
    const version = rows.filter((event) => event.data.telemetryMarker === 'cli.version_change');
    expect(version).toHaveLength(1);
    expect(version[0].data.result).toBeUndefined();
    expect(version[0].data.durationMs).toBeUndefined();
    expect(rows).toHaveLength(3);
    const events = rows.filter((event) => event.data.telemetryMarker === 'cli.first_use');
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.data.result)).toEqual([
      'started',
      args[0] === '--not-a-command' ? 'failed' : 'succeeded',
    ]);
    expect(events.every((event) => event.data.telemetryMarker === 'cli.first_use')).toBe(true);
    for (const event of events) {
      expect(event.data.invocationId).toBe('00000000-0000-0000-0000-000000000000');
      expect(event.data.correlationId).toBe('00000000-0000-0000-0000-000000000000');
      expect(event.data.installationId).toBe('00000000-0000-0000-0000-000000000000');
      expect(Number.isFinite(Date.parse(event.time))).toBe(true);
    }
    expect(events[1].data.durationMs).toEqual(expect.any(Number));
    expect(result.stderr).toContain('not collected');
    expect(await files(test.profile)).toEqual([]);
  });

  it('preserves normal JSON help and never prints inherited sensitive values', async () => {
    const test = await fixture();
    const normal = run(test, ['--help', '--json']);
    const debug = run(test, ['--help', '--json'], {
      TEAMS_CLI_TELEMETRY_DEBUG: '1',
      CLIENT_SECRET: 'sensitive-canary-must-not-be-exported',
      OPENAI_API_KEY: 'another-sensitive-canary',
    });
    expect(debug.stdout).toBe(normal.stdout);
    expect(debug.status).toBe(normal.status);
    expect(debug.stderr).not.toContain('sensitive-canary');
    expect(await files(test.profile)).toEqual([]);
  });
});
