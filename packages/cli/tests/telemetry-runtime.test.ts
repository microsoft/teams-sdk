import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTelemetryRuntime, type RuntimeOptions } from '../src/telemetry/runtime.js';
import { createTelemetryClient } from '../src/telemetry/sender.js';
import { TelemetryState, type SupportedBoundary } from '../src/telemetry/state.js';
import { logger } from '../src/utils/logger.js';
import { startCollector, type StubCollector } from './helpers/telemetry-collector.js';

const directories: string[] = [];
const collectors: StubCollector[] = [];

async function fixture(
  enroll = true
): Promise<{ state: TelemetryState; collector: StubCollector; options: RuntimeOptions }> {
  const directory = await mkdtemp(join(tmpdir(), 'teams-telemetry-runtime-'));
  directories.push(directory);
  const state = new TelemetryState(directory);
  if (enroll) await state.setPreference('on');
  const collector = await startCollector();
  collectors.push(collector);
  const options: RuntimeOptions = {
    version: '3.0.0',
    state,
    env: {},
    environment: 'int',
    destinations: [
      { boundary: 'commercial', endpointUrl: collector.url, key: `${randomUUID()}-test` },
    ],
    privacyApproved: true,
    accountProvider: async () => null,
    resolver: async () => 'unknown',
  };
  return { state, collector, options };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const collector of collectors.splice(0)) await collector.close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

describe('first-use runtime', () => {
  it('does no telemetry work at all without a destination key', async () => {
    const { state, collector, options } = await fixture(false);
    options.destinations = [];
    const accountProvider = vi.fn(async () => null);
    options.accountProvider = accountProvider;
    const session = vi.spyOn(state, 'session');
    const runtime = await createTelemetryRuntime(options);
    expect(runtime.enabled).toBe(false);
    expect(await runtime.firstUse()).toBe(false);
    await runtime.finalize('succeeded');
    expect(session).not.toHaveBeenCalled();
    expect(accountProvider).not.toHaveBeenCalled();
    expect(collector.state.requests).toEqual([]);
    expect(await readdir(state.directory)).toEqual([]);
  });

  it.each(['DO_NOT_TRACK', 'TEAMS_CLI_TELEMETRY_OPTOUT'])(
    'honors the %s veto before account or SDK initialization',
    async (variable: string) => {
      const { state, collector, options } = await fixture();
      options.env = { [variable]: '1' };
      const accountProvider = vi.fn(async () => null);
      options.accountProvider = accountProvider;
      const runtime = await createTelemetryRuntime(options);
      expect(await runtime.firstUse()).toBe(false);
      await runtime.finalize('succeeded');
      expect(accountProvider).not.toHaveBeenCalled();
      expect(collector.state.requests).toEqual([]);
      const session = await state.session();
      if (!session) throw new Error('The veto must not erase saved consent.');
      expect((await state.read(session))?.queue).toEqual([]);
    }
  );

  it('never enrolls through zero-valued vetoes', async () => {
    const { state, options } = await fixture(false);
    options.env = { DO_NOT_TRACK: '0', TEAMS_CLI_TELEMETRY_OPTOUT: '0' };
    const runtime = await createTelemetryRuntime(options);
    expect(runtime.enabled).toBe(false);
    expect(await state.preference()).toBe('off');
    expect(await readdir(state.directory)).toEqual([]);
  });

  it('queues the first-use pair exactly once without an unresolved-boundary SDK import', async () => {
    const { state, collector, options } = await fixture();
    const createClient = vi.fn(createTelemetryClient);
    options.createClient = createClient;
    const runtime = await createTelemetryRuntime(options);
    expect(await runtime.firstUse()).toBe(true);
    await runtime.finalize('succeeded');
    await runtime.finalize('failed');
    const session = await state.session();
    if (!session) throw new Error('Expected saved consent.');
    const data = await state.read(session);
    expect(data?.queue.map((row) => row.event.data.result)).toEqual(['started', 'succeeded']);
    expect(data?.queue[0].event.data.correlationId).toBe(data?.queue[1].event.data.correlationId);
    expect(data?.queue[0].event.data.invocationId).toBe(data?.queue[1].event.data.invocationId);
    expect(data?.queue[1].event.data.durationMs).toEqual(expect.any(Number));
    expect(data?.installations).toEqual([]);
    expect(createClient).not.toHaveBeenCalled();
    expect(collector.state.requests).toEqual([]);
    const next = await createTelemetryRuntime(options);
    expect(await next.firstUse()).toBe(false);
    await next.finalize('succeeded');
    expect((await state.read(session))?.queue).toHaveLength(2);
  });

  it('records a constant failure category, not the original error', async () => {
    const { state, options } = await fixture();
    const runtime = await createTelemetryRuntime(options);
    await runtime.firstUse();
    runtime.noteFailure(
      Object.assign(new Error('secret@example.invalid C:\\private'), { code: 'ENOENT' })
    );
    await runtime.finalize('failed');
    const session = await state.session();
    if (!session) throw new Error('Expected saved consent.');
    const data = await state.read(session);
    expect(data?.queue[1].event.data.errorCode).toBe('FILESYSTEM');
    expect(JSON.stringify(data?.queue)).not.toMatch(/secret@example|private/);
  });

  it('uses monotonic duration despite a changing wall clock', async () => {
    const { state, options } = await fixture();
    const runtime = await createTelemetryRuntime(options);
    await runtime.firstUse();
    const original = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(original + 86400000);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    clock.mockReturnValue(original - 86400000);
    await runtime.finalize('succeeded');
    clock.mockRestore();
    const session = await state.session();
    if (!session) throw new Error('Expected saved consent.');
    const duration = (await state.read(session))?.queue[1].event.data.durationMs;
    expect(duration).toBeGreaterThanOrEqual(0);
    expect(duration).toBeLessThan(500);
  });

  it('does not commit a late first-use start after finalization has closed its invocation', async () => {
    const { state, options } = await fixture();
    let release: (() => void) | undefined;
    let reached: (() => void) | undefined;
    const pause = new Promise<void>((resolve) => {
      release = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    options.accountProvider = async () => {
      reached?.();
      await pause;
      return null;
    };
    const runtime = await createTelemetryRuntime(options);
    const started = runtime.firstUse();
    await barrier;
    await runtime.finalize('cancelled');
    release?.();
    await started;
    const session = await state.session();
    if (!session) throw new Error('Expected saved consent.');
    expect((await state.read(session))?.queue).toEqual([]);
  });

  it('aborts a pending ordinary state commit when finalization begins', async () => {
    const { state, options } = await fixture();
    let release: (() => void) | undefined;
    let reached: (() => void) | undefined;
    const pause = new Promise<void>((resolve) => {
      release = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    options.state = new TelemetryState(state.directory, {
      beforeCommit: async (): Promise<void> => {
        reached?.();
        await pause;
      },
    });
    const runtime = await createTelemetryRuntime(options);
    const started = runtime.firstUse();
    await barrier;
    const closed = runtime.finalize('cancelled');
    release?.();
    await Promise.all([started, closed]);
    const session = await state.session();
    if (!session) throw new Error('Expected saved consent.');
    expect((await state.read(session))?.queue).toEqual([]);
  });

  it('freezes terminal UTC and monotonic duration before finalization observers run', async () => {
    const { state, options } = await fixture();
    const start = { time: new Date(), monotonic: performance.now() };
    options.start = start;
    const runtime = await createTelemetryRuntime(options);
    await runtime.firstUse();
    runtime.onFinalize(async (): Promise<void> => {
      await new Promise<void>((resolve) => setTimeout(resolve, 150));
    });
    const elapsed = performance.now() - start.monotonic;
    const ended = Date.now();
    await runtime.finalize('succeeded');
    const session = await state.session();
    if (!session) throw new Error('Expected saved consent.');
    const terminal = (await state.read(session))?.queue[1].event;
    expect(terminal?.data.durationMs).toBeLessThan(elapsed + 80);
    expect(Date.parse(terminal?.time ?? '')).toBeLessThan(ended + 80);
  });

  it('finalizes a concurrent debug preview only once', async () => {
    const { options } = await fixture(false);
    options.env = { TEAMS_CLI_TELEMETRY_DEBUG: '1' };
    const output: string[] = [];
    vi.spyOn(logger, 'warn').mockImplementation((text: unknown): void => {
      if (typeof text === 'string') output.push(text);
    });
    const runtime = await createTelemetryRuntime(options);
    await runtime.firstUse();
    runtime.onFinalize(async (): Promise<void> => {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    });
    await Promise.all([runtime.finalize('succeeded'), runtime.finalize('failed')]);
    expect(output.filter((line: string) => line.startsWith('{"name":'))).toHaveLength(2);
  });
});

describe('runtime routing and native finalization', () => {
  it('does not trust a future-dated cached boundary for the signed-in tenant', async () => {
    const { state, collector, options } = await fixture();
    const account = { localAccountId: randomUUID(), tenantId: randomUUID() };
    const session = await state.session();
    if (!session) throw new Error('Expected saved consent.');
    await state.update(session, (data): void => {
      data.lastBoundary = {
        boundary: 'emea',
        tenantId: account.tenantId,
        resolvedAt: new Date(Date.now() + 86400000).toISOString(),
      };
    });
    options.destinations = [
      { boundary: 'commercial', endpointUrl: collector.url, key: `${randomUUID()}-test` },
      { boundary: 'emea', endpointUrl: collector.url, key: `${randomUUID()}-test` },
    ];
    options.accountProvider = async () => account;
    const resolver = vi.fn(async (): Promise<'commercial'> => 'commercial');
    options.resolver = resolver;
    const runtime = await createTelemetryRuntime(options);
    await runtime.firstUse();
    await runtime.resolveCached();
    await runtime.finalize('succeeded');
    expect(resolver).toHaveBeenCalledTimes(1);
    expect((await state.read(session))?.lastBoundary?.boundary).toBe('commercial');
  });

  it.each<SupportedBoundary>(['commercial', 'emea', 'edps', 'gcc'])(
    'sends the real SDK first-use pair to %s only after a cached-account resolution',
    async (boundary: SupportedBoundary) => {
      const { state, collector, options } = await fixture();
      const account = { localAccountId: randomUUID(), tenantId: randomUUID() };
      options.destinations = [
        { boundary, endpointUrl: collector.url, key: `${randomUUID()}-test` },
      ];
      options.accountProvider = async () => account;
      const resolver = vi.fn(async () => boundary);
      options.resolver = resolver;
      const runtime = await createTelemetryRuntime(options);
      await runtime.firstUse();
      expect(collector.state.requests).toEqual([]);
      await runtime.resolveCached();
      await runtime.resolveCached();
      await runtime.onAccount(account);
      await runtime.finalize('succeeded');
      expect(resolver).toHaveBeenCalledTimes(1);
      expect(collector.state.requests).toHaveLength(1);
      expect(collector.state.events).toHaveLength(2);
      for (const event of collector.state.events) {
        expect(event.name).toBe('TeamsSDKCLI');
        expect(event.data?.['AppInfo.Host']).toBe('cli');
        expect(event.data?.['UserInfo.TenantId']).toBe(account.tenantId);
        expect(event.ext?.user?.localId).toBe(`a:${account.localAccountId}`);
      }
      const session = await state.session();
      if (!session) throw new Error('Expected saved consent.');
      expect((await state.read(session))?.queue).toEqual([]);
      expect((await state.read(session))?.lastBoundary?.boundary).toBe(boundary);
    }
  );

  it('retains original queued identity and the saved EU route when signed out', async () => {
    const { state, collector, options } = await fixture();
    const account = { localAccountId: randomUUID(), tenantId: randomUUID() };
    options.destinations = [
      { boundary: 'emea', endpointUrl: collector.url, key: `${randomUUID()}-test` },
    ];
    options.accountProvider = async () => account;
    options.resolver = async () => 'emea';
    collector.reset('503');
    const first = await createTelemetryRuntime(options);
    await first.firstUse();
    await first.resolveCached();
    await first.finalize('succeeded');
    const recorded = collector.state.events[0];
    collector.reset('ok');
    options.accountProvider = async () => null;
    const next = await createTelemetryRuntime(options);
    expect(await next.firstUse()).toBe(false);
    await next.finalize('succeeded');
    expect(collector.state.requests).toHaveLength(1);
    expect(collector.state.events[0].data?.installationId).toBe(recorded.data?.installationId);
    expect(collector.state.events[0].time).toBe(recorded.time);
    expect(collector.state.events[0].ext?.user?.localId).toBe(`a:${account.localAccountId}`);
    const session = await state.session();
    if (!session) throw new Error('Expected saved consent.');
    expect((await state.read(session))?.queue).toEqual([]);
  });

  it('bounds a hanging resolver without importing the sender or assigning IDs', async () => {
    const { state, collector, options } = await fixture();
    options.accountProvider = async () => ({
      localAccountId: randomUUID(),
      tenantId: randomUUID(),
    });
    options.resolver = async () => new Promise<never>(() => {});
    const runtime = await createTelemetryRuntime(options);
    await runtime.firstUse();
    const start = performance.now();
    await runtime.resolveCached();
    await runtime.finalize('succeeded');
    expect(performance.now() - start).toBeLessThan(1000);
    expect(collector.state.requests).toEqual([]);
    const session = await state.session();
    if (!session) throw new Error('Expected saved consent.');
    expect((await state.read(session))?.installations).toEqual([]);
  });

  it('cancels stalled native I/O within the shared finalization budget', async () => {
    const { collector, options } = await fixture();
    collector.reset('stall');
    options.accountProvider = async () => ({
      localAccountId: randomUUID(),
      tenantId: randomUUID(),
    });
    options.resolver = async () => 'commercial';
    const runtime = await createTelemetryRuntime(options);
    await runtime.firstUse();
    await runtime.resolveCached();
    const start = performance.now();
    await runtime.finalize('succeeded');
    expect(performance.now() - start).toBeLessThan(1200);
    expect(collector.state.requests).toHaveLength(1);
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
    expect(collector.openSockets()).toBe(0);
  });

  it('fails open silently when SDK setup fails', async () => {
    const { collector, options } = await fixture();
    options.accountProvider = async () => ({
      localAccountId: randomUUID(),
      tenantId: randomUUID(),
    });
    options.resolver = async () => 'commercial';
    options.createClient = async () => {
      throw new Error('private setup failure');
    };
    const warning = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(logger, 'error').mockImplementation(() => {});
    const runtime = await createTelemetryRuntime(options);
    await runtime.firstUse();
    await runtime.resolveCached();
    await expect(runtime.finalize('succeeded')).resolves.toBeUndefined();
    expect(collector.state.requests).toEqual([]);
    expect(warning).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });
});

describe('not-collected preview', () => {
  it('ignores consent and vetoes only to preview zeroed events, without state, accounts, or SDK loading', async () => {
    const { state, collector, options } = await fixture(false);
    options.destinations = [];
    options.env = { TEAMS_CLI_TELEMETRY_DEBUG: '1', DO_NOT_TRACK: '1' };
    const account = vi.fn(async () => null);
    const createClient = vi.fn(createTelemetryClient);
    options.accountProvider = account;
    options.createClient = createClient;
    const lines: string[] = [];
    vi.spyOn(logger, 'warn').mockImplementation((value: unknown): void => {
      lines.push(String(value));
    });
    const runtime = await createTelemetryRuntime(options);
    await runtime.firstUse();
    await runtime.finalize('succeeded');
    const events = lines
      .filter((line: string) => line.startsWith('{"name":"TeamsSDKCLI"'))
      .map((line: string) => JSON.parse(line));
    expect(events).toHaveLength(2);
    expect(events[0].data.invocationId).toBe('00000000-0000-0000-0000-000000000000');
    expect(events[1].data.correlationId).toBe('00000000-0000-0000-0000-000000000000');
    expect(lines.join('\n')).toContain('not collected');
    expect(await readdir(state.directory)).toEqual([]);
    expect(account).not.toHaveBeenCalled();
    expect(createClient).not.toHaveBeenCalled();
    expect(collector.state.requests).toEqual([]);
  });
});
