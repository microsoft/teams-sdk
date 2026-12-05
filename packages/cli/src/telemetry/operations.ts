import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { FinalizationScope } from './budget.js';
import {
  errorCategory,
  isGuid,
  ZERO_ID,
  type Outcome,
  type TelemetryErrorCode,
  type TelemetryFields,
} from './contract.js';
import { getTelemetry, type TelemetryTracker } from './context.js';
import { isTelemetryCancellation, telemetryCancellationSignal } from './lifecycle.js';
import type { ProjectAttempt } from './state.js';
import { newProjectAttempt } from './projects.js';

export type OperationMarker = 'project.create' | 'auth.login' | 'app.register' | 'app.configure';
export type OperationFinalization = 'command' | 'requested_steps';
export interface RegistrationLink {
  appId?: string;
  teamsAppId?: string;
}
export interface Operation {
  readonly active: boolean;
  readonly correlationId: string | undefined;
  setFields(fields: TelemetryFields): void;
  setAttempt(attempt: ProjectAttempt | undefined): void;
  fail(error: unknown): void;
  cancel(): void;
  link(fields: RegistrationLink): void;
  finish(outcome: Outcome, scope?: FinalizationScope): Promise<void>;
}

const noop: Operation = {
  active: false,
  correlationId: undefined,
  setFields: (): void => {},
  setAttempt: (): void => {},
  fail: (): void => {},
  cancel: (): void => {},
  link: (): void => {},
  finish: (): Promise<void> => Promise.resolve(),
};

interface OperationContext {
  tracker: TelemetryTracker;
  marker: OperationMarker;
  operation: Operation;
  parent: OperationContext | undefined;
}

const context = new AsyncLocalStorage<OperationContext>();

export function currentOperation(marker: OperationMarker): Operation | undefined {
  const tracker = getTelemetry();
  let current = context.getStore();
  while (current) {
    if (current.tracker === tracker && current.marker === marker) return current.operation;
    current = current.parent;
  }
  return undefined;
}

class WorkflowOperation implements Operation {
  readonly correlationId: string;
  private readonly started = performance.now();
  private fields: TelemetryFields;
  private attempt: ProjectAttempt | undefined;
  private confirmed: RegistrationLink = {};
  private failure: TelemetryErrorCode | undefined;
  private cancelled = false;
  private closed = false;
  private readonly removeObserver: () => void;

  constructor(
    private readonly tracker: TelemetryTracker,
    private readonly marker: OperationMarker,
    fields: TelemetryFields,
    finalization: OperationFinalization
  ) {
    this.correlationId = tracker.debug ? ZERO_ID : randomUUID();
    this.fields = { ...fields };
    this.attempt = tracker.attempt;
    this.removeObserver = tracker.onFinalize(
      (outcome: Outcome, scope: FinalizationScope): Promise<void> =>
        this.finish(
          outcome === 'failed' && finalization === 'requested_steps' ? 'succeeded' : outcome,
          scope
        )
    );
  }

  get active(): boolean {
    return !this.closed;
  }

  setFields(fields: TelemetryFields): void {
    if (!this.closed) this.fields = { ...this.fields, ...fields };
  }

  setAttempt(attempt: ProjectAttempt | undefined): void {
    if (!this.closed) this.attempt = attempt;
  }

  fail(error: unknown): void {
    if (!this.closed) this.failure ??= errorCategory(error);
  }

  cancel(): void {
    if (!this.closed) this.cancelled = true;
  }

  link(fields: RegistrationLink): void {
    if (this.closed || this.marker !== 'app.register') return;
    if (isGuid(fields.appId)) this.confirmed.appId = fields.appId;
    if (isGuid(fields.teamsAppId)) this.confirmed.teamsAppId = fields.teamsAppId;
  }

  async start(): Promise<void> {
    await this.tracker.track(
      this.marker,
      { ...this.fields, correlationId: this.correlationId, result: 'started' },
      { attempt: this.attempt }
    );
  }

  async finish(outcome: Outcome, scope?: FinalizationScope): Promise<void> {
    if (this.closed || (!scope && telemetryCancellationSignal()?.aborted)) return;
    this.closed = true;
    this.removeObserver();
    const result: Outcome =
      scope && outcome === 'cancelled'
        ? 'cancelled'
        : this.failure
          ? 'failed'
          : this.cancelled
            ? 'cancelled'
            : outcome;
    const options = { attempt: this.attempt, scope };
    await this.tracker.track(
      this.marker,
      {
        ...this.fields,
        correlationId: this.correlationId,
        result,
        durationMs: Math.max(0, (scope?.ended?.monotonic ?? performance.now()) - this.started),
        ...(result === 'failed' ? { errorCode: this.failure ?? 'UNKNOWN' } : {}),
      },
      options
    );
    if (this.confirmed.appId || this.confirmed.teamsAppId) {
      await this.tracker.track(
        'app.register',
        {
          source: 'link',
          correlationId: this.correlationId,
          ...this.confirmed,
        },
        options
      );
    }
  }
}

export async function beginOperation(
  marker: OperationMarker,
  fields: TelemetryFields,
  finalization: OperationFinalization = 'command'
): Promise<Operation> {
  try {
    const tracker = getTelemetry();
    if (!tracker.debug && (!tracker.enabled || !tracker.workflowEnabled)) return noop;
    if (marker === 'project.create') newProjectAttempt(tracker);
    const operation = new WorkflowOperation(tracker, marker, fields, finalization);
    await operation.start();
    return operation;
  } catch {
    return noop;
  }
}

export async function withOperation<T>(
  marker: OperationMarker,
  fields: TelemetryFields,
  action: (operation: Operation) => Promise<T>
): Promise<T> {
  const existing = currentOperation(marker);
  if (existing?.active) return action(existing);
  const operation = await beginOperation(marker, fields);
  if (!operation.active) return action(operation);
  return context.run(
    {
      tracker: getTelemetry(),
      marker,
      operation,
      parent: context.getStore(),
    },
    async (): Promise<T> => {
      try {
        const result = await action(operation);
        await operation.finish('succeeded').catch(() => {});
        return result;
      } catch (error) {
        if (
          isTelemetryCancellation(error) ||
          (error instanceof Error && error.name === 'ExitPromptError')
        )
          operation.cancel();
        else operation.fail(error);
        await operation.finish('failed').catch(() => {});
        throw error;
      }
    }
  );
}
