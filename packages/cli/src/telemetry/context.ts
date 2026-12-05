import type { FinalizationScope } from './budget.js';
import type { Outcome, TelemetryAccount, TelemetryFields, TelemetryMarker } from './contract.js';
import type { ProjectAttempt, TelemetryState, ConsentSession } from './state.js';

export interface TrackOptions {
  attempt?: ProjectAttempt;
  scope?: FinalizationScope;
}

export type FinalizationObserver = (outcome: Outcome, scope: FinalizationScope) => Promise<void>;

export interface TelemetryTracker {
  readonly enabled: boolean;
  readonly debug: boolean;
  readonly workflowEnabled: boolean;
  readonly invocationId: string | undefined;
  readonly state: TelemetryState | undefined;
  readonly session: ConsentSession | undefined;
  readonly attempt: ProjectAttempt | undefined;
  firstUse(scope?: FinalizationScope): Promise<boolean>;
  track(marker: TelemetryMarker, fields: TelemetryFields, options?: TrackOptions): Promise<void>;
  resolveCached(scope?: FinalizationScope): Promise<void>;
  onAccount(account: TelemetryAccount | null): Promise<void>;
  setAttempt(attempt: ProjectAttempt | undefined): void;
  noteFailure(error: unknown): void;
  noteCancelled(): void;
  onFinalize(observer: FinalizationObserver): () => void;
  finalize(outcome: Outcome, scope?: FinalizationScope): Promise<void>;
  dispose(): void;
}

const completed = Promise.resolve();
const absent = Promise.resolve(false);
const nothing = (): void => {};

export const NOOP_TELEMETRY: TelemetryTracker = Object.freeze({
  enabled: false,
  debug: false,
  workflowEnabled: false,
  invocationId: undefined,
  state: undefined,
  session: undefined,
  attempt: undefined,
  firstUse: (): Promise<boolean> => absent,
  track: (): Promise<void> => completed,
  resolveCached: (): Promise<void> => completed,
  onAccount: (): Promise<void> => completed,
  setAttempt: nothing,
  noteFailure: nothing,
  noteCancelled: nothing,
  onFinalize: (): (() => void) => nothing,
  finalize: (): Promise<void> => completed,
  dispose: nothing,
});

let telemetry: TelemetryTracker = NOOP_TELEMETRY;

export function getTelemetry(): TelemetryTracker {
  return telemetry;
}

export function setTelemetryTracker(tracker: TelemetryTracker): void {
  telemetry = tracker;
}

export async function observeTelemetryAccount(account: TelemetryAccount | null): Promise<void> {
  try {
    await telemetry.onAccount(account);
  } catch {
    /* Observation must not affect authentication. */
  }
}

export function noteTelemetryFailure(error: unknown): void {
  try {
    telemetry.noteFailure(error);
  } catch {
    /* Fail open. */
  }
}
