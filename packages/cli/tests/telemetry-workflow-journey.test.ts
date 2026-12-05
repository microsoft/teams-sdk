import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  startCollector,
  type StubCollector,
  type WireEvent,
} from './helpers/telemetry-collector.js';
import type { TelemetryData } from '../src/telemetry/state.js';

interface Journey {
  root: string;
  work: string;
  profile: string;
  project: string;
  productLog: string;
  env: NodeJS.ProcessEnv;
  commercial: StubCollector;
  gcc: StubCollector;
}
interface CliResult {
  status: number | null;
  stdout: string;
  stderr: string;
}
interface CreationOutput {
  teamsAppId: string;
  botId: string;
  credentialsFile: string;
}
const fixtures: Journey[] = [];
const cli = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const bindings = new URL('./helpers/workflow-test-bindings.mjs', import.meta.url).href;
const guard = new URL('./helpers/network-guard.mjs', import.meta.url).href;

async function setup(overrides: NodeJS.ProcessEnv = {}): Promise<Journey> {
  const root = await mkdtemp(join(tmpdir(), 'teams-workflow-journey-'));
  const work = join(root, 'work');
  const profile = join(root, 'profile');
  await mkdir(work);
  await mkdir(profile);
  const productLog = join(profile, 'fixture-product.jsonl');
  const commercial = await startCollector();
  const gcc = await startCollector();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI: '1',
    NO_COLOR: '1',
    APPDATA: join(profile, 'roaming'),
    LOCALAPPDATA: join(profile, 'local'),
    XDG_CONFIG_HOME: join(profile, 'config'),
    XDG_DATA_HOME: join(profile, 'data'),
    XDG_CACHE_HOME: join(profile, 'cache'),
    HOME: profile,
    USERPROFILE: profile,
    WORKFLOW_TEST_ACCOUNT_FILE: join(profile, 'fixture-account.json'),
    WORKFLOW_TEST_PRODUCT_LOG: productLog,
    WORKFLOW_TEST_COMMERCIAL: commercial.url,
    WORKFLOW_TEST_GCC: gcc.url,
    WORKFLOW_TEST_KEY: `${randomUUID()}-test`,
    WORKFLOW_TEST_USER: randomUUID(),
    WORKFLOW_TEST_TENANT: randomUUID(),
    WORKFLOW_TEST_GCC_USER: randomUUID(),
    WORKFLOW_TEST_GCC_TENANT: randomUUID(),
    WORKFLOW_TEST_APP_ID: randomUUID(),
    WORKFLOW_TEST_GRAPH_ID: randomUUID(),
    WORKFLOW_TEST_TEAMS_APP_ID: randomUUID(),
    CLI_TEST_NETWORK_GUARD_LOG: join(profile, 'guard.jsonl'),
  };
  for (const key of [
    'FORCE_COLOR',
    'NODE_PATH',
    'NODE_OPTIONS',
    'RUN_INTEGRATION',
    'CLIENT_ID',
    'CLIENT_SECRET',
    'TENANT_ID',
    'DO_NOT_TRACK',
    'TEAMS_CLI_TELEMETRY_OPTOUT',
    'TEAMS_CLI_TELEMETRY_DEBUG',
    'WORKFLOW_TEST_GATE',
    'WORKFLOW_TEST_KEYS',
    'WORKFLOW_TEST_LOGIN_BOUNDARY',
  ])
    delete env[key];
  Object.assign(env, overrides);
  const fixture = {
    root,
    work,
    profile,
    project: join(work, 'journey-agent-canary'),
    productLog,
    env,
    commercial,
    gcc,
  };
  fixtures.push(fixture);
  return fixture;
}

async function run(
  fixture: Journey,
  args: string[],
  inside = false,
  overrides: NodeJS.ProcessEnv = {}
): Promise<CliResult> {
  const child = spawn(
    process.execPath,
    ['--import', guard, '--import', bindings, cli, '--disable-auto-update', ...args],
    {
      cwd: inside ? fixture.project : fixture.work,
      env: { ...fixture.env, ...overrides },
      windowsHide: true,
    }
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer): void => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer): void => {
    stderr += chunk.toString();
  });
  const timer = setTimeout((): void => {
    child.kill();
  }, 15000);
  try {
    const status = await new Promise<number | null>((resolve, reject): void => {
      child.once('error', reject);
      child.once('close', (code: number | null): void => {
        resolve(code);
      });
    });
    expect(status).toBe(0);
    expect(stderr).toBe(
      args[0] === 'logout' ? '- Logging out...\n\u2714 Logged out of fixture-account\n' : ''
    );
    return { status, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

async function findState(directory: string): Promise<TelemetryData | undefined> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      const state = await findState(path);
      if (state) return state;
    } else if (entry.name === 'state.json') {
      return JSON.parse(await readFile(path, 'utf8')) as TelemetryData;
    }
  }
  return undefined;
}

async function start(fixture: Journey): Promise<void> {
  await run(fixture, ['config', 'set', 'telemetry', 'on', '--json']);
  await run(fixture, ['--help', '--json']);
  await run(fixture, [
    'project',
    'new',
    'typescript',
    'journey-agent-canary',
    '--template',
    'echo',
    '--json',
  ]);
}

async function register(fixture: Journey): Promise<CreationOutput> {
  const result = await run(
    fixture,
    [
      'app',
      'create',
      '--name',
      'journey-app-canary',
      '--teams-managed',
      '--no-secret',
      '--messaging-mode',
      'socket',
      '--env',
      '.env',
      '--json',
    ],
    true
  );
  return JSON.parse(result.stdout) as CreationOutput;
}

function rows(events: WireEvent[], marker: string): WireEvent[] {
  return events.filter((event: WireEvent): boolean => event.data?.telemetryMarker === marker);
}
afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.commercial.close();
    await fixture.gcc.close();
    let blocked = '';
    try {
      blocked = await readFile(join(fixture.profile, 'guard.jsonl'), 'utf8');
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
    await rm(fixture.root, { recursive: true, force: true });
    expect(blocked).toBe('');
  }
});

describe('built CLI workflow journey on localhost', () => {
  it('releases the original deferred journey only after sign-in and links confirmed registration', async () => {
    const fixture = await setup();
    await start(fixture);
    expect(fixture.commercial.state.requests).toHaveLength(0);
    expect(fixture.gcc.state.requests).toHaveLength(0);
    const queued = (await findState(fixture.profile))?.queue ?? [];
    expect(queued.length).toBeGreaterThanOrEqual(5);
    const original = new Map(queued.map((row) => [row.sequence, row.event.time]));
    const lastDeferredTime = Math.max(...queued.map((row) => Date.parse(row.event.time)));
    await new Promise<void>((resolve): void => {
      setTimeout(resolve, 30);
    });
    await run(fixture, ['login', '--device-code'], true);
    const created = await register(fixture);
    expect(created).toMatchObject({
      botId: fixture.env.WORKFLOW_TEST_APP_ID,
      teamsAppId: fixture.env.WORKFLOW_TEST_TEAMS_APP_ID,
      credentialsFile: '.env',
    });
    const events = fixture.commercial.state.events;
    expect(new Set(events.map((event) => event.data?.installationId)).size).toBe(1);
    const sequence = events.map((event) => event.data?.sequence);
    expect(sequence).toEqual([...sequence].sort((a, b) => (a ?? 0) - (b ?? 0)));
    const projectStart = events.findIndex(
      (event) => event.data?.telemetryMarker === 'project.create'
    );
    expect(projectStart).toBeGreaterThanOrEqual(0);
    const attemptIds = new Set(events.slice(projectStart).map((event) => event.data?.attemptId));
    expect(attemptIds.size).toBe(1);
    expect(attemptIds.has(undefined)).toBe(false);
    for (const event of events) {
      if (event.data?.sequence && original.has(event.data.sequence)) {
        expect(event.time).toBe(original.get(event.data.sequence));
      }
      if (['succeeded', 'failed', 'cancelled'].includes(event.data?.result ?? '')) {
        expect(event.data?.durationMs).toEqual(expect.any(Number));
        expect(Number.isInteger(event.data?.durationMs)).toBe(true);
      }
    }
    expect(Date.parse(fixture.commercial.state.requests[0].receivedAt)).toBeGreaterThan(
      lastDeferredTime
    );
    const link = rows(events, 'app.register').find((event) => event.data?.source === 'link');
    expect(
      link?.data,
      JSON.stringify({
        events,
        state: await findState(fixture.profile),
        product: await readFile(fixture.productLog, 'utf8'),
      })
    ).toMatchObject({ appId: created.botId, teamsAppId: created.teamsAppId });
    expect(link?.data?.result).toBeUndefined();
    expect(link?.data?.durationMs).toBeUndefined();
    expect(link?.data?.errorCode).toBeUndefined();
    expect((await findState(fixture.profile))?.queue).toHaveLength(0);
    const payload = JSON.stringify(events);
    expect(payload).not.toContain('journey-agent-canary');
    expect(payload).not.toContain('journey-app-canary');
    expect(payload).not.toContain(fixture.root);
    expect(payload).not.toContain('fixture-not-a-real-token');
    expect(payload).not.toContain(fixture.env.WORKFLOW_TEST_GRAPH_ID);
  }, 60000);

  it('rekeys the same project after logout and sign-in to a different boundary without cross-boundary IDs', async () => {
    const fixture = await setup();
    await start(fixture);
    await run(fixture, ['login', '--device-code'], true);
    await register(fixture);
    const old = fixture.commercial.state.events;
    const oldAttempt = rows(old, 'project.create')[0].data?.attemptId;
    await run(fixture, ['logout'], true);
    await run(fixture, ['login', '--device-code'], true, { WORKFLOW_TEST_LOGIN_BOUNDARY: 'gcc' });
    const next = fixture.gcc.state.events;
    expect(next.length).toBeGreaterThan(0);
    const ids = new Set(next.map((event) => event.data?.attemptId));
    expect(ids.size).toBe(1);
    expect(ids.has(undefined)).toBe(false);
    expect(ids.has(oldAttempt)).toBe(false);
    expect(next.every((event) => event.data?.attemptOrigin === 'boundary_change')).toBe(true);
    for (const field of ['installationId', 'attemptId', 'invocationId', 'correlationId'] as const) {
      const previous = new Set(old.map((event) => event.data?.[field]).filter(Boolean));
      for (const event of next) expect(previous.has(event.data?.[field])).toBe(false);
    }
  }, 60000);

  it('keeps first-use behavior but writes no workflow state when only the workflow gate is off', async () => {
    const fixture = await setup({ WORKFLOW_TEST_GATE: 'off' });
    await start(fixture);
    await run(fixture, ['login', '--device-code'], true);
    await register(fixture);
    expect(
      new Set(fixture.commercial.state.events.map((event) => event.data?.telemetryMarker))
    ).toEqual(new Set(['cli.first_use']));
    const data = await findState(fixture.profile);
    expect(data?.version).toBeUndefined();
    expect(data?.projects).toBeUndefined();
    expect(
      fixture.commercial.state.events.every((event) => event.data?.attemptId === undefined)
    ).toBe(true);
  }, 60000);
});
