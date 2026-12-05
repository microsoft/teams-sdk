import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TelemetryState, type ConsentSession, type TelemetryData } from '../src/telemetry/state.js';

const fixtures: string[] = [];

interface LockFault {
  code: 'EPERM' | 'EACCES' | 'EBUSY' | undefined;
  pause:
    | {
        target: 'write.lock' | 'telemetry-consent.lock';
        reached: () => void;
        wait: Promise<void>;
        triggered: boolean;
      }
    | undefined;
}

const fault = vi.hoisted((): LockFault => ({ code: undefined, pause: undefined }));
vi.mock('node:fs/promises', async (importOriginal): Promise<typeof import('node:fs/promises')> => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  const failLock = (file: Parameters<typeof fs.open>[0]): void => {
    if (typeof file === 'string' && file.endsWith('write.lock') && fault.code) {
      const code = fault.code;
      fault.code = undefined;
      throw Object.assign(new Error('Synthetic transient sharing failure.'), { code });
    }
  };
  const pauseCreation = async (file: Parameters<typeof fs.open>[0]): Promise<void> => {
    if (
      typeof file === 'string' &&
      fault.pause &&
      file.endsWith(fault.pause.target) &&
      !fault.pause.triggered
    ) {
      fault.pause.triggered = true;
      fault.pause.reached();
      await fault.pause.wait;
    }
  };
  return {
    ...fs,
    open: async (
      file: Parameters<typeof fs.open>[0],
      flags: Parameters<typeof fs.open>[1],
      mode?: Parameters<typeof fs.open>[2]
    ): ReturnType<typeof fs.open> => {
      if (flags === 'wx') failLock(file);
      const handle = await fs.open(file, flags, mode);
      if (flags === 'wx') await pauseCreation(file);
      return handle;
    },
    link: async (
      source: Parameters<typeof fs.link>[0],
      target: Parameters<typeof fs.link>[1]
    ): ReturnType<typeof fs.link> => {
      failLock(target);
      await fs.link(source, target);
      await pauseCreation(target);
    },
  };
});

async function fixture(): Promise<TelemetryState> {
  const directory = await mkdtemp(join(tmpdir(), 'teams-telemetry-state-'));
  fixtures.push(directory);
  return new TelemetryState(directory, { lockTimeoutMs: 2000, staleLockMs: 1000 });
}

async function enrolled(state: TelemetryState): Promise<ConsentSession> {
  expect(await state.setPreference('on')).toBe(true);
  const session = await state.session();
  if (!session) throw new Error('Expected an opted-in fixture session.');
  return session;
}

afterEach(async () => {
  fault.code = undefined;
  fault.pause = undefined;
  for (const directory of fixtures.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

describe('isolated telemetry consent and state', () => {
  it('does not create any file or directory while reading a missing preference', async () => {
    const state = await fixture();
    expect(await state.preference()).toBe('off');
    expect(await state.canPrompt()).toBe(true);
    expect(await state.session()).toBeUndefined();
    expect(await readdir(state.directory)).toEqual([]);
  });

  it('stores explicit consent separately from ordinary configuration and auth', async () => {
    const state = await fixture();
    const config = join(state.directory, 'config.json');
    const auth = join(state.directory, 'auth-cache.json');
    await writeFile(config, '{"existing":"configuration"}');
    await writeFile(auth, '{"existing":"authentication"}');
    const session = await enrolled(state);
    expect(await state.preference()).toBe('on');
    expect(await state.canPrompt()).toBe(false);
    expect((await state.read(session))?.queue).toEqual([]);
    expect((await state.read(session))?.installations).toEqual([]);
    expect(await readFile(config, 'utf8')).toBe('{"existing":"configuration"}');
    expect(await readFile(auth, 'utf8')).toBe('{"existing":"authentication"}');
    expect(await readFile(state.controlFile, 'utf8')).not.toMatch(
      /installationId|invocationId|attemptId|firstUse|projects|version/
    );
    expect(await readdir(state.generationDirectory(session))).toEqual([]);
  });

  it('remembers a No answer without creating telemetry identifiers', async () => {
    const state = await fixture();
    expect(await state.setPreference('off')).toBe(true);
    expect(await state.preference()).toBe('off');
    expect(await state.canPrompt()).toBe(false);
    expect(await state.session()).toBeUndefined();
    expect(await readFile(state.controlFile, 'utf8')).not.toMatch(
      /epoch|installationId|invocationId|attemptId|queue/
    );
  });

  it('serializes competing state updates without losing sequence allocations', async () => {
    const state = await fixture();
    const session = await enrolled(state);
    const allocations = await Promise.all(
      Array.from(
        { length: 8 },
        async (): Promise<number | undefined> =>
          state.update(session, (data: TelemetryData): number => data.nextSequence++)
      )
    );
    expect(allocations.sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect((await state.read(session))?.nextSequence).toBe(9);
    expect((await readdir(state.generationDirectory(session))).sort()).toEqual(['state.json']);
  });

  it.each(['EPERM', 'EACCES', 'EBUSY'] as const)(
    'retries a transient %s while acquiring the exclusive data lock',
    async (code: 'EPERM' | 'EACCES' | 'EBUSY'): Promise<void> => {
      const state = await fixture();
      const session = await enrolled(state);
      fault.code = code;
      expect(
        await state.update(session, (data: TelemetryData): number => data.nextSequence++)
      ).toBe(1);
      expect((await state.read(session))?.nextSequence).toBe(2);
    }
  );

  it('fails closed on malformed or unsupported control without overwriting it', async () => {
    const state = await fixture();
    for (const control of ['{broken', '{"format":2,"consent":"on"}']) {
      await writeFile(state.controlFile, control);
      expect(await state.preference()).toBe('off');
      expect(await state.canPrompt()).toBe(false);
      expect(await state.session()).toBeUndefined();
      expect(await state.setPreference('on')).toBe(false);
      expect(await readFile(state.controlFile, 'utf8')).toBe(control);
    }
  });

  it('does not rewrite an unsupported data format or treat it as an empty enrollment', async () => {
    const state = await fixture();
    const session = await enrolled(state);
    const future = JSON.stringify({ format: 2, epoch: session.epoch, nextSequence: 300 });
    await writeFile(state.payloadFile(session), future);
    expect(await state.session()).toBeUndefined();
    expect(await state.read(session)).toBeUndefined();
    expect(
      await state.update(session, (data: TelemetryData): number => data.nextSequence++)
    ).toBeUndefined();
    expect(await readFile(state.payloadFile(session), 'utf8')).toBe(future);
  });

  it('recovers a stale malformed lock and atomically replaces the data file', async () => {
    const state = await fixture();
    const session = await enrolled(state);
    const lock = state.lockFile(session);
    await writeFile(lock, '{incomplete');
    const old = new Date(Date.now() - 60000);
    await utimes(lock, old, old);
    expect(await state.update(session, (data: TelemetryData): number => data.nextSequence++)).toBe(
      1
    );
    expect((await state.read(session))?.nextSequence).toBe(2);
    expect(await readdir(state.generationDirectory(session))).toEqual(['state.json']);
  });

  it('bounds contention rather than stealing a live writer lock', async () => {
    const original = await fixture();
    const session = await enrolled(original);
    const state = new TelemetryState(original.directory, { lockTimeoutMs: 40, staleLockMs: 10 });
    const lock = state.lockFile(session);
    const contents = JSON.stringify({ pid: process.pid, token: randomUUID() });
    await writeFile(lock, contents);
    const old = new Date(Date.now() - 60000);
    await utimes(lock, old, old);
    const started = performance.now();
    expect(
      await state.update(session, (data: TelemetryData): number => data.nextSequence++)
    ).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(400);
    expect(await readFile(lock, 'utf8')).toBe(contents);
  });

  it('does not overtake a live consent writer and falsely report a successful off', async () => {
    const original = await fixture();
    await enrolled(original);
    const state = new TelemetryState(original.directory, { lockTimeoutMs: 40 });
    const control = await readFile(state.controlFile, 'utf8');
    const lock = join(state.directory, 'telemetry-consent.lock');
    await writeFile(lock, JSON.stringify({ pid: process.pid, token: randomUUID() }));
    expect(await state.setPreference('off')).toBe(false);
    expect(await readFile(state.controlFile, 'utf8')).toBe(control);
    expect(await state.preference()).toBe('on');
  });

  it('publishes complete ownership before exposing a live consent lock', async () => {
    const original = await fixture();
    let release: (() => void) | undefined;
    let reached: (() => void) | undefined;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    fault.pause = {
      target: 'telemetry-consent.lock',
      wait,
      reached: (): void => {
        reached?.();
      },
      triggered: false,
    };
    const pending = original.setPreference('on');
    let contents: string | undefined;
    let off: boolean | undefined;
    try {
      await barrier;
      const file = join(original.directory, 'telemetry-consent.lock');
      const old = new Date(Date.now() - 60000);
      await utimes(file, old, old);
      const revoker = new TelemetryState(original.directory, {
        lockTimeoutMs: 40,
        staleLockMs: 10,
      });
      off = await revoker.setPreference('off');
      contents = await readFile(file, 'utf8').catch(() => undefined);
    } finally {
      release?.();
      await pending;
    }
    expect(off).toBe(false);
    expect(contents).toContain('"pid"');
    expect(await original.setPreference('off')).toBe(true);
  });

  it.each(['active', 'aborted', 'expired'] as const)(
    'respects the %s caller after an uncontended publication exceeds the contention budget',
    async (owner: 'active' | 'aborted' | 'expired'): Promise<void> => {
      const original = await fixture();
      const session = await enrolled(original);
      const state = new TelemetryState(original.directory, { lockTimeoutMs: 20 });
      let release: (() => void) | undefined;
      let reached: (() => void) | undefined;
      const wait = new Promise<void>((resolve): void => {
        release = resolve;
      });
      const barrier = new Promise<void>((resolve): void => {
        reached = resolve;
      });
      fault.pause = {
        target: 'write.lock',
        wait,
        reached: (): void => {
          reached?.();
        },
        triggered: false,
      };
      const controller = new AbortController();
      const deadline = performance.now() + 500;
      const action = vi.fn((data: TelemetryData): number => data.nextSequence++);
      const pending = state.update(session, action, { signal: controller.signal, deadline });
      try {
        await barrier;
        await new Promise<void>((resolve): void => {
          setTimeout(
            resolve,
            owner === 'expired' ? Math.max(50, deadline - performance.now() + 1) : 50
          );
        });
        if (owner === 'aborted') controller.abort();
      } finally {
        release?.();
      }
      expect(await pending).toBe(owner === 'active' ? 1 : undefined);
      expect(action).toHaveBeenCalledTimes(owner === 'active' ? 1 : 0);
      expect((await state.read(session))?.nextSequence).toBe(owner === 'active' ? 2 : 1);
      expect(await readdir(state.generationDirectory(session))).toEqual(
        owner === 'active' ? ['state.json'] : []
      );
    }
  );

  it('serializes native request admission with explicit revocation', async () => {
    const state = await fixture();
    const session = await enrolled(state);
    let revoked: Promise<boolean> | undefined;
    const observed: string[] = [];
    expect(
      await state.withCurrentConsent(session, (): void => {
        expect(existsSync(join(state.directory, 'telemetry-consent.lock'))).toBe(true);
        observed.push('request');
        revoked = state.setPreference('off');
      })
    ).toBe(true);
    expect(await revoked).toBe(true);
    observed.push('off');
    expect(
      await state.withCurrentConsent(session, (): void => {
        observed.push('late request');
      })
    ).toBe(false);
    expect(observed).toEqual(['request', 'off']);
  });

  it('refuses a state commit after its owning finalization signal is aborted', async () => {
    const state = await fixture();
    const session = await enrolled(state);
    let release: (() => void) | undefined;
    let reached: (() => void) | undefined;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const controller = new AbortController();
    const writer = new TelemetryState(state.directory, {
      beforeCommit: async (): Promise<void> => {
        reached?.();
        await paused;
      },
    });
    const pending = writer.update(session, (data: TelemetryData): number => data.nextSequence++, {
      signal: controller.signal,
      deadline: performance.now() + 500,
    });
    await barrier;
    controller.abort();
    release?.();
    expect(await pending).toBeUndefined();
    expect((await state.read(session))?.nextSequence).toBe(1);
  });

  it('purges malformed state and a live or stale lock on every explicit off', async () => {
    const state = await fixture();
    const session = await enrolled(state);
    await writeFile(state.payloadFile(session), '{"malformed":');
    await writeFile(
      state.lockFile(session),
      JSON.stringify({ pid: process.pid, token: randomUUID() })
    );
    await writeFile(state.controlFile, '{malformed');
    expect(await state.setPreference('off')).toBe(true);
    expect(await state.preference()).toBe('off');
    expect(await state.read(session)).toBeUndefined();
    await expect(readdir(state.generationDirectory(session))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await mkdir(state.generationDirectory(session), { recursive: true });
    await writeFile(state.payloadFile(session), '{"installationId":"purge-this"}');
    expect(await state.setPreference('off')).toBe(true);
    await expect(readdir(state.generationDirectory(session))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('fences a paused writer so it cannot resurrect data after opt-out and re-enrollment', async () => {
    const state = await fixture();
    const session = await enrolled(state);
    let release: (() => void) | undefined;
    let reached: (() => void) | undefined;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const staleWriter = new TelemetryState(state.directory, {
      lockTimeoutMs: 100,
      staleLockMs: 1000,
      beforeCommit: async (): Promise<void> => {
        reached?.();
        await paused;
      },
    });
    const pending = staleWriter.update(session, (data: TelemetryData): number => {
      data.firstUseClaimed = true;
      return data.nextSequence++;
    });
    await barrier;
    expect(await state.setPreference('off')).toBe(true);
    const fresh = await enrolled(state);
    expect(fresh.epoch).not.toBe(session.epoch);
    release?.();
    expect(await pending).toBeUndefined();
    expect(await state.isCurrent(session)).toBe(false);
    expect(await state.isCurrent(fresh)).toBe(true);
    expect((await state.read(fresh))?.firstUseClaimed).toBe(false);
    expect((await state.read(fresh))?.nextSequence).toBe(1);
    await expect(readdir(state.generationDirectory(session))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
