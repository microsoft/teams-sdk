import { getTelemetry, type TelemetryTracker } from './context.js';
import type { FinalizationScope } from './budget.js';
import type { Outcome } from './contract.js';

export interface TelemetryLifecycle {
  readonly cancellationSignal?: AbortSignal;
  beforeExit(status: number, outcome: Outcome, error?: unknown): Promise<void>;
  beforeStart(): Promise<void>;
  waitForCancellation?(): Promise<void> | undefined;
  onSignal?(signal: NodeJS.Signals, spinnerStatus?: number): void;
}

export type ReadyObserver = (tracker: TelemetryTracker, scope: FinalizationScope) => Promise<void>;

interface SpinnerHandle {
  stop(): void;
}

let lifecycle: TelemetryLifecycle | undefined;
const readyObservers = new Set<ReadyObserver>();
const spinners = new Set<SpinnerHandle>();

export function getCommandLifecycle(): TelemetryLifecycle | undefined {
  return lifecycle;
}

export function setCommandLifecycle(owner: TelemetryLifecycle | undefined): void {
  lifecycle = owner;
}

export function telemetryCancellationSignal(): AbortSignal | undefined {
  return lifecycle?.cancellationSignal;
}

export function isTelemetryCancellation(error: unknown): boolean {
  const signal = telemetryCancellationSignal();
  return (
    signal?.aborted === true &&
    (error === signal.reason || (error instanceof Error && error.name === 'AbortError'))
  );
}

export function waitForTelemetryCancellation(error: unknown): Promise<void> | undefined {
  return isTelemetryCancellation(error) ? lifecycle?.waitForCancellation?.() : undefined;
}

export function onTelemetryReady(observer: ReadyObserver): () => void {
  readyObservers.add(observer);
  return (): void => {
    readyObservers.delete(observer);
  };
}

export function telemetryReadyObservers(): readonly ReadyObserver[] {
  return [...readyObservers];
}

export function spinnerStarted(spinner: SpinnerHandle): void {
  spinners.add(spinner);
}

export function spinnerStopped(spinner: SpinnerHandle): void {
  spinners.delete(spinner);
}

export function stopTelemetrySpinners(): void {
  for (const spinner of [...spinners]) {
    try {
      spinner.stop();
    } catch {
      /* Cleanup must not replace the command result. */
    }
  }
  spinners.clear();
}

export function prepareTelemetryExit(
  status: number,
  outcome: Outcome,
  error?: unknown
): Promise<void> | undefined {
  try {
    return lifecycle?.beforeExit(status, outcome, error).catch(() => {});
  } catch {
    return undefined;
  }
}

export async function exitWithTelemetry(
  status: number,
  outcome: Outcome,
  error?: unknown
): Promise<never> {
  const pending = prepareTelemetryExit(status, outcome, error);
  if (pending) await pending;
  process.exit(status);
}

export function beforeTelemetryStart(): Promise<void> | undefined {
  if (!getTelemetry().enabled && !getTelemetry().debug) return undefined;
  try {
    return lifecycle?.beforeStart().catch(() => {});
  } catch {
    return undefined;
  }
}
