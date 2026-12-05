import { Command } from 'commander';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCommandTelemetry,
  type CommandTelemetry,
  type ControllerOptions,
} from '../src/telemetry/controller.js';
import { getTelemetry, NOOP_TELEMETRY, setTelemetryTracker } from '../src/telemetry/context.js';
import {
  onTelemetryReady,
  setCommandLifecycle,
  stopTelemetrySpinners,
} from '../src/telemetry/lifecycle.js';
import { TelemetryState } from '../src/telemetry/state.js';
import { CliError, wrapAction } from '../src/utils/errors.js';
import { createSilentSpinner } from '../src/utils/spinner.js';

const directories: string[] = [];
const controllers: CommandTelemetry[] = [];
const unregister: (() => void)[] = [];

afterEach(async (): Promise<void> => {
  for (const controller of controllers.splice(0)) controller.dispose();
  for (const stop of unregister.splice(0)) stop();
  setCommandLifecycle(undefined);
  setTelemetryTracker(NOOP_TELEMETRY);
  vi.restoreAllMocks();
  await Promise.all(
    directories
      .splice(0)
      .map((directory: string) => rm(directory, { recursive: true, force: true }))
  );
});

async function fixture(
  preference?: 'on' | 'off',
  overrides: Partial<ControllerOptions> = {}
): Promise<{ state: TelemetryState; controller: CommandTelemetry; options: ControllerOptions }> {
  const directory = await mkdtemp(join(tmpdir(), 'teams-lifecycle-'));
  directories.push(directory);
  const state = new TelemetryState(directory);
  if (preference) expect(await state.setPreference(preference)).toBe(true);
  const options: ControllerOptions = {
    version: '3.0.0',
    state,
    env: {},
    accountProvider: async () => null,
    destinations: [
      {
        boundary: 'commercial',
        endpointUrl: 'http://127.0.0.1:9/OneCollector/1.0/',
        key: '00000000000000000000000000000000-00000000-0000-0000-0000-000000000000-0000',
      },
    ],
    terminal: { stdin: true, stdout: true },
    prompt: async () => false,
    ...overrides,
  };
  const controller = await createCommandTelemetry(options);
  controllers.push(controller);
  return { state, controller, options };
}

function command(options: { json?: boolean; yes?: boolean } = {}): Command {
  const result = new Command('work').option('--json').option('--yes');
  result.setOptionValue('json', options.json);
  result.setOptionValue('yes', options.yes);
  return result;
}

describe('CLI telemetry lifecycle', () => {
  it('does no preference/account/prompt work when no destination has a key', async (): Promise<void> => {
    const prompt = vi.fn(async () => true);
    const accountProvider = vi.fn(async () => null);
    const { state, controller } = await fixture(undefined, {
      destinations: [],
      prompt,
      accountProvider,
    });
    const read = vi.spyOn(state, 'session');
    const eligible = vi.spyOn(state, 'canPrompt');
    await controller.beforeAction(command());
    await controller.finalize('succeeded');
    expect(read).not.toHaveBeenCalled();
    expect(eligible).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(accountProvider).not.toHaveBeenCalled();
    expect(await readdir(state.directory).catch(() => [])).toEqual([]);
  });

  it('asks once with default No, remembers No, and never claims first use', async (): Promise<void> => {
    const prompt = vi.fn(async () => false);
    const { state, controller, options } = await fixture(undefined, { prompt });
    await controller.beforeAction(command());
    await controller.finalize('succeeded');
    controller.dispose();
    const second = await createCommandTelemetry(options);
    controllers.push(second);
    await second.beforeAction(command());
    await second.finalize('succeeded');
    expect(prompt).toHaveBeenCalledOnce();
    expect(prompt).toHaveBeenCalledWith({ message: expect.any(String), default: false });
    expect(await state.preference()).toBe('off');
    expect(await state.session()).toBeUndefined();
    expect(getTelemetry().enabled).toBe(false);
  });

  it('starts collection after a positive answer, never at pre-consent entry time', async (): Promise<void> => {
    const entered = { time: new Date(), monotonic: performance.now() };
    let answered = 0;
    const { state, controller } = await fixture(undefined, {
      start: entered,
      prompt: async () => {
        await new Promise<void>((resolve): void => {
          setTimeout(resolve, 25);
        });
        answered = Date.now();
        return true;
      },
    });
    await controller.beforeAction(command());
    const session = await state.session();
    expect(session).toBeDefined();
    const data = session ? await state.read(session) : undefined;
    const started = data?.queue.find((row) => row.event.data.result === 'started');
    expect(started).toBeDefined();
    expect(Date.parse(started?.event.time ?? '')).toBeGreaterThanOrEqual(answered);
    expect(Date.parse(started?.event.time ?? '')).toBeGreaterThan(entered.time.getTime());
    await controller.finalize('succeeded');
  });

  it.each([
    { label: 'stdin only', terminal: { stdin: true, stdout: false } },
    { label: 'stdout only', terminal: { stdin: false, stdout: true } },
    { label: 'CI present but empty', env: { CI: '' } },
    { label: 'CI present as zero', env: { CI: '0' } },
    { label: 'interactive override present but empty', env: { TEAMS_NO_INTERACTIVE: '' } },
    { label: 'interactive override present as zero', env: { TEAMS_NO_INTERACTIVE: '0' } },
    { label: 'privacy veto', env: { DO_NOT_TRACK: '1' } },
    { label: 'product veto', env: { TEAMS_CLI_TELEMETRY_OPTOUT: '1' } },
  ])('does not enroll for $label', async ({ label: _label, ...overrides }): Promise<void> => {
    const prompt = vi.fn(async () => true);
    const { state, controller } = await fixture(undefined, { ...overrides, prompt });
    await controller.beforeAction(command());
    await controller.finalize('succeeded');
    expect(prompt).not.toHaveBeenCalled();
    expect(await readdir(state.directory).catch(() => [])).toEqual([]);
  });

  it.each([{ json: true }, { yes: true }])(
    'does not treat recognized $json/$yes automation options as consent',
    async (options): Promise<void> => {
      const prompt = vi.fn(async () => true);
      const { state, controller } = await fixture(undefined, { prompt });
      await controller.beforeAction(command(options));
      await controller.finalize('succeeded');
      expect(prompt).not.toHaveBeenCalled();
      expect(await state.session()).toBeUndefined();
    }
  );

  it('does not consume or drain first use for an explicit telemetry control command', async (): Promise<void> => {
    const { state, controller } = await fixture('on');
    const parent = new Command('config');
    const child = new Command('set');
    child.args = ['telemetry', 'on'];
    parent.addCommand(child);
    await controller.beforeAction(child);
    await controller.finalize('succeeded');
    const session = await state.session();
    const data = session ? await state.read(session) : undefined;
    expect(data?.firstUseClaimed).toBe(false);
    expect(data?.queue).toEqual([]);
  });

  it('does not prompt in config, even if no preference exists', async (): Promise<void> => {
    const prompt = vi.fn(async () => true);
    const { state, controller } = await fixture(undefined, { prompt });
    const parent = new Command('config');
    const child = new Command('get');
    parent.addCommand(child);
    await controller.beforeAction(child);
    await controller.finalize('succeeded');
    expect(prompt).not.toHaveBeenCalled();
    expect(await state.session()).toBeUndefined();
  });

  it('runs shared readiness once and closes before a synchronous child can start', async (): Promise<void> => {
    const ready = vi.fn(async () => {});
    unregister.push(onTelemetryReady(ready));
    const { state, controller } = await fixture('on');
    await controller.beforeAction(command());
    await controller.beforeStart();
    const session = await state.session();
    const data = session ? await state.read(session) : undefined;
    expect(data?.queue.map((row) => row.event.data.result)).toEqual(['started', 'succeeded']);
    expect(getTelemetry().enabled).toBe(false);
    await controller.finalize('succeeded');
    expect(ready).toHaveBeenCalledOnce();
  });

  it('bounds a stalled fallback observer and does not leave an active tracker', async (): Promise<void> => {
    unregister.push(onTelemetryReady(async () => new Promise<void>(() => {})));
    const { controller } = await fixture('on', { finalizationBudgetMs: 50 });
    const start = performance.now();
    await controller.finalize('failed');
    expect(performance.now() - start).toBeLessThan(300);
    expect(controller.timedOut).toBe(true);
    expect(getTelemetry().enabled).toBe(false);
  });

  it('lets all descendant Commander exits reach the awaited owner with their real status', async (): Promise<void> => {
    const { controller } = await fixture('on');
    const parent = new Command('teams').configureOutput({ writeErr: () => {} });
    const child = new Command('nested');
    parent.addCommand(child);
    controller.bind(parent);
    await expect(
      parent.parseAsync(['nested', '--not-an-option'], { from: 'user' })
    ).rejects.toMatchObject({ code: 'commander.unknownOption', exitCode: 1 });
    await controller.finalize('failed');
  });

  it('awaits failure finalization before the unchanged synchronous error renderer exits', async (): Promise<void> => {
    let release: () => void = (): void => {};
    const pending = new Promise<void>((resolve): void => {
      release = resolve;
    });
    const order: string[] = [];
    setCommandLifecycle({
      beforeExit: async () => {
        await pending;
        order.push('finalized');
      },
      beforeStart: async () => {},
    });
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const exit = vi.spyOn(process, 'exit').mockImplementation((): never => {
      order.push('exited');
      throw new Error('Fixture exit');
    });
    const action = wrapAction(async (_options: { json: boolean }): Promise<void> => {
      throw new CliError('VALIDATION_MISSING', 'Sample command failed.');
    });
    const result = action({ json: true });
    await new Promise<void>((resolve): void => {
      setImmediate(resolve);
    });
    expect(exit).not.toHaveBeenCalled();
    release();
    await expect(result).rejects.toThrow('Fixture exit');
    expect(order).toEqual(['finalized', 'exited']);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('preserves native spinner chaining and does not stop already-completed info/chain spinners twice', (): void => {
    const first = createSilentSpinner('Fixture', true);
    const second = createSilentSpinner('Fixture', true);
    try {
      first.start();
      const updated = first.update({ text: 'Updated fixture' });
      expect(updated).toBe(first);
      updated.stop();
      second.start().info({ text: 'Completed fixture' });
      const firstStop = vi.spyOn(first, 'stop');
      const secondStop = vi.spyOn(second, 'stop');
      stopTelemetrySpinners();
      expect(firstStop).not.toHaveBeenCalled();
      expect(secondStop).not.toHaveBeenCalled();
    } finally {
      first.stop();
      second.stop();
      stopTelemetrySpinners();
    }
  });
});
