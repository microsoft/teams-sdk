import type { Command, CommanderError } from 'commander';
import { confirm } from '@inquirer/prompts';
import { withFinalizationBudget, type FinalizationScope, type ObservationStart } from './budget.js';
import { errorCategory, type Outcome, type TelemetryErrorCode } from './contract.js';
import {
  getTelemetry,
  NOOP_TELEMETRY,
  setTelemetryTracker,
  type TelemetryTracker,
} from './context.js';
import {
  exitWithTelemetry,
  getCommandLifecycle,
  setCommandLifecycle,
  stopTelemetrySpinners,
  telemetryReadyObservers,
  type TelemetryLifecycle,
} from './lifecycle.js';
import {
  collectionConfigured,
  createTelemetryRuntime,
  telemetryVetoed,
  type RuntimeOptions,
} from './runtime.js';
import { TelemetryState } from './state.js';

export interface ControllerOptions extends RuntimeOptions {
  terminal?: { stdin: boolean; stdout: boolean };
  prompt?: (options: { message: string; default: false }) => Promise<boolean>;
  finalizationBudgetMs?: number;
  initializationBudgetMs?: number;
}

interface AutomationOptions {
  json?: boolean;
  yes?: boolean;
}

function isConfigCommand(command: Command): boolean {
  let parent: Command | null = command;
  while (parent) {
    if (parent.name() === 'config') return true;
    parent = parent.parent;
  }
  return false;
}

function isTelemetryControl(command: Command): boolean {
  return (
    command.parent?.name() === 'config' &&
    (command.name() === 'get' || command.name() === 'set') &&
    command.args[0] === 'telemetry'
  );
}

export class CommandTelemetry implements TelemetryLifecycle {
  private readonly env: NodeJS.ProcessEnv;
  private readonly candidate: boolean;
  private readonly initializationBudget: number;
  private tracker: TelemetryTracker = NOOP_TELEMETRY;
  private state: TelemetryState | undefined;
  private start: ObservationStart;
  private actionCommand: Command | undefined;
  private initialized = false;
  private ready = false;
  private prompted = false;
  private control = false;
  private finished = false;
  private expired = false;
  private failure: TelemetryErrorCode | undefined;
  private cancelled = false;
  private closing: Promise<void> | undefined;
  private readonly operationCancellation = new AbortController();
  private exitStatus: number | undefined;
  private receivedSignal: NodeJS.Signals | undefined;
  private signalStatus: number | undefined;
  private signalClosing: Promise<void> | undefined;
  private listening = false;
  private readonly interrupt = (): void => {
    this.onSignal('SIGINT');
  };
  private readonly terminate = (): void => {
    this.onSignal('SIGTERM');
  };

  constructor(private readonly options: ControllerOptions) {
    this.env = options.env ?? process.env;
    this.candidate =
      this.env.TEAMS_CLI_TELEMETRY_DEBUG === '1' ||
      (collectionConfigured(options) && !telemetryVetoed(this.env));
    this.state = options.state;
    this.start = options.start ?? { time: new Date(), monotonic: performance.now() };
    this.initializationBudget = options.initializationBudgetMs ?? 300;
  }

  get timedOut(): boolean {
    return this.expired;
  }

  get cancellationSignal(): AbortSignal | undefined {
    return getCommandLifecycle() === this ? this.operationCancellation.signal : undefined;
  }

  waitForCancellation(): Promise<void> | undefined {
    return this.operationCancellation.signal.aborted
      ? (this.signalClosing ?? this.closing)
      : undefined;
  }

  onSignal(signal: NodeJS.Signals, spinnerStatus?: number): void {
    if (
      this.finished ||
      getCommandLifecycle() !== this ||
      (signal !== 'SIGINT' && signal !== 'SIGTERM')
    )
      return;
    if (!this.signalClosing) {
      this.receivedSignal = signal;
      // Defer until native prompt/spinner listeners have supplied their exit choice.
      this.signalClosing = Promise.resolve().then(async (): Promise<void> => {
        await this.finalize('cancelled');
        if (this.exitStatus !== undefined) process.exit(this.exitStatus);
        if (this.signalStatus !== undefined) process.exit(this.signalStatus);
        // Windows console Ctrl+C has a different default status from nanospinner.
        if (process.platform === 'win32' && signal === 'SIGINT') process.exit(0xc000013a);
        process.kill(process.pid, signal);
      });
    }
    if (this.receivedSignal === signal && spinnerStatus !== undefined)
      this.signalStatus ??= spinnerStatus;
    this.cancelled = true;
    this.tracker.noteCancelled();
    this.operationCancellation.abort(new DOMException('Command cancelled', 'AbortError'));
  }

  private get active(): boolean {
    return !this.finished && (this.tracker.enabled || this.tracker.debug);
  }

  bind(program: Command): void {
    if (!this.candidate) return;
    const pending: Command[] = [program];
    while (pending.length) {
      const command = pending.pop();
      if (!command) break;
      command.exitOverride((error: CommanderError): never => {
        if (this.finished || (this.initialized && !this.active)) process.exit(error.exitCode);
        this.actionCommand = command;
        throw error;
      });
      pending.push(...command.commands);
    }
  }

  private async initialize(scope?: FinalizationScope, force = false): Promise<void> {
    if ((this.initialized && !force) || !this.candidate || this.finished) return;
    this.initialized = true;
    const initialize = async (owned: FinalizationScope): Promise<void> => {
      const tracker = await createTelemetryRuntime({
        ...this.options,
        state: this.state,
        start: this.start,
        scope: owned,
      });
      if (owned.signal.aborted || this.finished) {
        tracker.dispose();
        return;
      }
      this.tracker = tracker;
      this.state = tracker.state ?? this.state;
      if (this.active) {
        setTelemetryTracker(tracker);
        setCommandLifecycle(this);
        if (!this.listening) {
          this.listening = true;
          process.on('SIGINT', this.interrupt);
          process.on('SIGTERM', this.terminate);
        }
      }
    };
    if (scope) await initialize(scope);
    else
      this.expired =
        (await withFinalizationBudget(initialize, this.initializationBudget)) || this.expired;
  }

  private canOfferConsent(command: Command): boolean {
    const terminal = this.options.terminal ?? {
      stdin: process.stdin.isTTY === true,
      stdout: process.stdout.isTTY === true,
    };
    const options = command.optsWithGlobals<AutomationOptions>();
    return (
      !this.prompted &&
      !this.expired &&
      !this.active &&
      this.env.TEAMS_CLI_TELEMETRY_DEBUG !== '1' &&
      collectionConfigured(this.options) &&
      !telemetryVetoed(this.env) &&
      terminal.stdin &&
      terminal.stdout &&
      this.env.CI === undefined &&
      this.env.TEAMS_NO_INTERACTIVE === undefined &&
      !options.json &&
      !options.yes &&
      !isConfigCommand(command)
    );
  }

  async beforeAction(command: Command): Promise<void> {
    if (this.finished || this.closing || this.control) return;
    this.actionCommand = command;
    if (!this.ready && isTelemetryControl(command)) {
      this.control = true;
      return;
    }
    await this.initialize();
    if (this.canOfferConsent(command)) {
      this.prompted = true;
      const state = (this.state ??= new TelemetryState());
      let eligible = false;
      this.expired =
        (await withFinalizationBudget(async (scope: FinalizationScope): Promise<void> => {
          const result = await state.canPrompt();
          eligible = result && !scope.signal.aborted && !this.finished;
        }, this.initializationBudget)) || this.expired;
      if (eligible) {
        let answer: boolean;
        try {
          answer = await (this.options.prompt ?? confirm)({
            message: 'Help improve Teams CLI by sharing usage telemetry?',
            default: false,
          });
        } catch (error) {
          if (error instanceof Error && error.name === 'ExitPromptError') {
            return exitWithTelemetry(0, 'cancelled');
          }
          return;
        }
        this.start = { time: new Date(), monotonic: performance.now() };
        let saved = false;
        this.expired =
          (await withFinalizationBudget(async (scope: FinalizationScope): Promise<void> => {
            const result = await state.setPreference(answer ? 'on' : 'off');
            saved = result && !scope.signal.aborted && !this.finished;
          }, this.initializationBudget)) || this.expired;
        if (saved && answer) await this.initialize(undefined, true);
      }
    }
    if (this.active) {
      const expired = await withFinalizationBudget(
        (scope: FinalizationScope): Promise<void> => this.prepare(scope),
        this.initializationBudget
      );
      this.expired ||= expired;
      if (expired) this.dispose();
    }
  }

  private async prepare(scope: FinalizationScope): Promise<void> {
    if (this.ready || this.control || !this.active || scope.signal.aborted) return;
    this.ready = true;
    if (this.failure) this.tracker.noteFailure(Object.assign(new Error(), { code: this.failure }));
    if (this.cancelled) this.tracker.noteCancelled();
    for (const observer of telemetryReadyObservers()) {
      try {
        await observer(this.tracker, scope);
      } catch {
        /* Fail open. */
      }
      if (scope.signal.aborted || this.finished) return;
    }
    await this.tracker.firstUse(scope);
    if (scope.signal.aborted || this.finished) return;
    // The actual cached/new login result supplies the single post-success lookup.
    if (this.actionCommand?.name() !== 'login') await this.tracker.resolveCached(scope);
  }

  beforeExit(status: number, outcome: Outcome, error?: unknown): Promise<void> {
    this.exitStatus ??= status;
    if (error !== undefined) {
      this.failure = errorCategory(error);
      this.tracker.noteFailure(error);
    }
    if (outcome === 'cancelled') {
      this.cancelled = true;
      this.tracker.noteCancelled();
      this.operationCancellation.abort(new DOMException('Command cancelled', 'AbortError'));
    }
    return this.finalize(outcome);
  }

  beforeStart(): Promise<void> {
    return this.finalize('succeeded');
  }

  finalize(outcome: Outcome): Promise<void> {
    if (this.closing) return this.closing;
    if (this.finished) return Promise.resolve();
    if (!this.candidate || this.control || (this.initialized && !this.active)) {
      this.dispose();
      return Promise.resolve();
    }
    const ended: ObservationStart = { time: new Date(), monotonic: performance.now() };
    stopTelemetrySpinners();
    this.closing = (async (): Promise<void> => {
      this.expired =
        (await withFinalizationBudget(async (scope: FinalizationScope): Promise<void> => {
          const owned: FinalizationScope = { ...scope, ended };
          await this.initialize(owned);
          await this.prepare(owned);
          if (!owned.signal.aborted) await this.tracker.finalize(outcome, owned);
        }, this.options.finalizationBudgetMs)) || this.expired;
    })().finally((): void => {
      this.dispose();
    });
    return this.closing;
  }

  dispose(): void {
    this.finished = true;
    if (this.listening) {
      process.removeListener('SIGINT', this.interrupt);
      process.removeListener('SIGTERM', this.terminate);
      this.listening = false;
    }
    if (getCommandLifecycle() === this) {
      stopTelemetrySpinners();
      setCommandLifecycle(undefined);
    }
    if (getTelemetry() === this.tracker) setTelemetryTracker(NOOP_TELEMETRY);
    this.tracker.dispose();
  }
}

export async function createCommandTelemetry(
  options: ControllerOptions
): Promise<CommandTelemetry> {
  return new CommandTelemetry(options);
}
