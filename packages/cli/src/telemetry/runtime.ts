import { randomUUID } from 'node:crypto';
import { logger } from '../utils/logger.js';
import {
  createEvent,
  errorCategory,
  isGuid,
  ZERO_ID,
  type EventContext,
  type Outcome,
  type RecordedEvent,
  type TelemetryAccount,
  type TelemetryErrorCode,
  type TelemetryFields,
  type TelemetryMarker,
} from './contract.js';
import {
  DESTINATIONS,
  IDENTITY_COLLECTION_APPROVED,
  TELEMETRY_ENVIRONMENT,
  destinationFor,
  type Destination,
} from './destinations.js';
import {
  NOOP_TELEMETRY,
  type FinalizationObserver,
  type TelemetryTracker,
  type TrackOptions,
} from './context.js';
import { withFinalizationBudget, type FinalizationScope, type ObservationStart } from './budget.js';
import { TelemetryJournal, type RouteResolution } from './queue.js';
import { resolveBoundary, type BoundaryResolver } from './resolver.js';
import {
  TelemetryState,
  isSupportedBoundary,
  type Boundary,
  type ConsentSession,
  type ProjectAttempt,
  type SavedBoundary,
  type TelemetryData,
} from './state.js';
import { createSender, createTelemetryClient, type NativeSender } from './sender.js';
import { previewWireEvent } from './wire.js';

export interface RuntimeOptions {
  version: string;
  state?: TelemetryState;
  env?: NodeJS.ProcessEnv;
  environment?: 'prod' | 'int';
  destinations?: readonly Destination[];
  privacyApproved?: boolean;
  workflowEnabled?: boolean;
  accountProvider?: () => Promise<TelemetryAccount | null>;
  resolver?: BoundaryResolver;
  createClient?: typeof createTelemetryClient;
  start?: ObservationStart;
  scope?: FinalizationScope;
}

const LOOKUP_BUDGET_MS = 100;
const REFRESH_MS = 86400000;
const SETTLEMENT_BUDGET_MS = 100;

export function collectionConfigured(options: RuntimeOptions): boolean {
  return (options.destinations ?? DESTINATIONS).some(
    (destination: Destination) =>
      typeof destination.key === 'string' && destination.key.trim().length > 0
  );
}

export function telemetryVetoed(env: NodeJS.ProcessEnv): boolean {
  return env.DO_NOT_TRACK === '1' || env.TEAMS_CLI_TELEMETRY_OPTOUT === '1';
}

async function accountProvider(): Promise<TelemetryAccount | null> {
  const { getAccount } = await import('../auth/index.js');
  return getAccount();
}

async function bounded<T>(
  action: () => Promise<T>,
  scope: FinalizationScope | undefined,
  cancel: () => void = (): void => {},
  lifetime?: AbortSignal
): Promise<T | undefined> {
  const signal = scope?.signal ?? lifetime;
  if (signal?.aborted) return undefined;
  const budget = Math.min(
    LOOKUP_BUDGET_MS,
    scope ? scope.deadline - performance.now() : LOOKUP_BUDGET_MS
  );
  if (budget <= 0) return undefined;
  let timer: NodeJS.Timeout | undefined;
  let stop: (() => void) | undefined;
  const timeout = new Promise<undefined>((resolve): void => {
    stop = (): void => {
      cancel();
      resolve(undefined);
    };
    timer = setTimeout(stop, budget);
    if (scope) timer.unref();
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then((): Promise<T> | undefined => (signal?.aborted ? undefined : action()))
        .catch(() => undefined),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
    if (stop) signal?.removeEventListener('abort', stop);
  }
}

class CollectionRuntime implements TelemetryTracker {
  readonly debug = false;
  readonly invocationId = randomUUID();
  readonly workflowEnabled: boolean;
  private readonly journal: TelemetryJournal;
  private readonly context: EventContext;
  private readonly start: ObservationStart;
  private readonly observers = new Set<FinalizationObserver>();
  private readonly senders = new Set<NativeSender>();
  private readonly lifetime = new AbortController();
  private accountLoaded = false;
  private accountObserved = false;
  private firstAttempted = false;
  private firstStarted = false;
  private firstCorrelation: string | undefined;
  private failed: TelemetryErrorCode = 'UNKNOWN';
  private cancelled = false;
  private resolved: RouteResolution | undefined;
  private saved: SavedBoundary | undefined;
  private attemptedLookup = false;
  private currentAttempt: ProjectAttempt | undefined;
  private closed = false;
  private closing: Promise<void> | undefined;
  private finalizationScope: FinalizationScope | undefined;

  constructor(
    readonly state: TelemetryState,
    readonly session: ConsentSession,
    private readonly options: RuntimeOptions,
    private readonly initial: TelemetryData
  ) {
    this.workflowEnabled = options.workflowEnabled === true;
    this.journal = new TelemetryJournal(state, {
      allowWorkflowEvents: this.workflowEnabled,
      allowIdentityEvents: options.privacyApproved ?? IDENTITY_COLLECTION_APPROVED,
    });
    this.saved = initial.lastBoundary;
    this.start = options.start ?? { time: new Date(), monotonic: performance.now() };
    this.context = {
      invocationId: this.invocationId,
      cliVersion: options.version,
      nodeVersion: process.version,
      os: process.platform,
      environment: options.environment ?? TELEMETRY_ENVIRONMENT,
      privacyApproved: options.privacyApproved ?? IDENTITY_COLLECTION_APPROVED,
      account: null,
    };
  }

  get enabled(): boolean {
    return !this.closed;
  }
  get attempt(): ProjectAttempt | undefined {
    return this.currentAttempt;
  }

  private async loadAccount(scope?: FinalizationScope): Promise<void> {
    if (this.accountLoaded || this.closed) return;
    this.accountLoaded = true;
    const account = await bounded(
      this.options.accountProvider ?? accountProvider,
      scope,
      undefined,
      this.lifetime.signal
    );
    if (
      this.closed ||
      scope?.signal.aborted ||
      (this.closing && (!scope || scope !== this.finalizationScope))
    )
      return;
    if (account === null) {
      this.accountObserved = true;
      this.context.account = null;
    } else if (
      account &&
      typeof account.localAccountId === 'string' &&
      typeof account.tenantId === 'string'
    ) {
      this.accountObserved = true;
      this.context.account = { localAccountId: account.localAccountId, tenantId: account.tenantId };
    }
  }

  private route(): RouteResolution {
    const account = this.context.account;
    if (this.accountObserved && account === null && this.saved) return { ...this.saved };
    const tenantId = account && isGuid(account.tenantId) ? account.tenantId : undefined;
    const resolved = this.resolved;
    if (resolved && tenantId && resolved.tenantId === tenantId) {
      if (isSupportedBoundary(resolved.boundary)) return resolved;
      if (resolved.boundary !== 'unknown') return resolved;
    }
    if (tenantId && this.saved?.tenantId === tenantId) {
      const age = Date.now() - Date.parse(this.saved.resolvedAt);
      if (age >= 0 && age < REFRESH_MS) return { ...this.saved };
    }
    return { boundary: 'unknown', tenantId };
  }

  private async lookup(force: boolean, scope?: FinalizationScope): Promise<void> {
    await this.loadAccount(scope);
    const account = this.context.account;
    if (this.closed || this.attemptedLookup || !account || !isGuid(account.tenantId)) return;
    if (!force && isSupportedBoundary(this.route().boundary)) return;
    this.attemptedLookup = true;
    const controller = new AbortController();
    const snapshot = { ...account };
    const boundary: Boundary =
      (await bounded(
        (): Promise<Boundary> =>
          (this.options.resolver ?? resolveBoundary)(snapshot, controller.signal),
        scope,
        (): void => controller.abort(),
        this.lifetime.signal
      )) ?? 'unknown';
    controller.abort();
    if (
      this.closed ||
      scope?.signal.aborted ||
      this.context.account?.tenantId !== snapshot.tenantId
    )
      return;
    this.resolved = {
      boundary,
      tenantId: snapshot.tenantId,
      ...(isSupportedBoundary(boundary) ? { resolvedAt: new Date().toISOString() } : {}),
    };
    if (isSupportedBoundary(boundary)) {
      this.saved = { boundary, tenantId: snapshot.tenantId, resolvedAt: this.resolved.resolvedAt! };
    }
  }

  async resolveCached(scope?: FinalizationScope): Promise<void> {
    try {
      await this.lookup(false, scope);
    } catch {
      /* Fail open. */
    }
  }

  async onAccount(account: TelemetryAccount | null): Promise<void> {
    if (this.closed || this.closing) return;
    this.accountLoaded = true;
    this.accountObserved = true;
    this.context.account = account
      ? { localAccountId: account.localAccountId, tenantId: account.tenantId }
      : null;
    try {
      if (account) await this.lookup(true);
    } catch {
      /* Fail open. */
    }
  }

  setAttempt(attempt: ProjectAttempt | undefined): void {
    if (this.workflowEnabled && !this.closed && !this.closing) this.currentAttempt = attempt;
  }

  noteFailure(error: unknown): void {
    if (!this.closed && !this.closing) this.failed = errorCategory(error);
  }
  noteCancelled(): void {
    if (!this.closed && !this.closing) this.cancelled = true;
  }

  onFinalize(observer: FinalizationObserver): () => void {
    this.observers.add(observer);
    return (): void => {
      this.observers.delete(observer);
    };
  }

  private async record(
    event: RecordedEvent,
    options: TrackOptions,
    firstUse = false
  ): Promise<boolean> {
    if (
      this.closed ||
      (this.closing && (!options.scope || options.scope !== this.finalizationScope))
    )
      return false;
    const route = this.route();
    const attempt = this.workflowEnabled
      ? Object.hasOwn(options, 'attempt')
        ? options.attempt
        : this.currentAttempt
      : undefined;
    const recorded = await this.journal.record(
      this.session,
      event,
      {
        tenantId:
          this.context.account && isGuid(this.context.account.tenantId)
            ? this.context.account.tenantId
            : undefined,
        knownBoundary:
          destinationFor(route.boundary, this.options.destinations ?? DESTINATIONS) !== undefined,
        attempt,
        ...(firstUse ? { firstUse: true } : {}),
        ...(event.data.telemetryMarker === 'cli.version_change'
          ? { version: this.options.version }
          : {}),
      },
      options.scope ?? { signal: this.lifetime.signal }
    );
    return recorded !== undefined;
  }

  async firstUse(scope?: FinalizationScope): Promise<boolean> {
    if (this.closed || this.closing || this.firstAttempted) return this.firstStarted;
    this.firstAttempted = true;
    if (this.initial.firstUseClaimed) return false;
    try {
      await this.loadAccount(scope);
      if (this.closed || this.closing || scope?.signal.aborted) return false;
      this.firstCorrelation = randomUUID();
      const event = createEvent(
        'cli.first_use',
        {
          correlationId: this.firstCorrelation,
          result: 'started',
          message: 'Command started',
        },
        this.context,
        this.start.time
      );
      if (event && !scope?.signal.aborted)
        this.firstStarted = await this.record(event, { scope }, true);
    } catch {
      /* Fail open. */
    }
    return this.firstStarted;
  }

  async track(
    marker: TelemetryMarker,
    fields: TelemetryFields,
    options: TrackOptions = {}
  ): Promise<void> {
    if (
      this.closed ||
      (this.closing && (!options.scope || options.scope !== this.finalizationScope)) ||
      options.scope?.signal.aborted ||
      (marker !== 'cli.first_use' && !this.workflowEnabled)
    )
      return;
    try {
      await this.loadAccount(options.scope);
      const event = createEvent(marker, fields, this.context);
      if (event && !this.closed && !options.scope?.signal.aborted)
        await this.record(event, options);
    } catch {
      /* Fail open. */
    }
  }

  private async finish(
    outcome: Outcome,
    scope: FinalizationScope,
    ended: ObservationStart
  ): Promise<void> {
    this.finalizationScope = scope;
    try {
      await Promise.all(
        [...this.observers].map(async (observer: FinalizationObserver): Promise<void> => {
          try {
            await observer(outcome, scope);
          } catch {
            /* Fail open. */
          }
        })
      );
      if (scope.signal.aborted || this.closed) return;
      if (this.firstStarted) {
        const result = this.cancelled ? 'cancelled' : outcome;
        const event = createEvent(
          'cli.first_use',
          {
            correlationId: this.firstCorrelation,
            result,
            durationMs: Math.max(0, ended.monotonic - this.start.monotonic),
            ...(result === 'failed' ? { errorCode: this.failed } : {}),
            message: 'Command finished',
          },
          this.context,
          ended.time
        );
        if (event) await this.record(event, { scope });
      }
      if (scope.signal.aborted) return;
      const route = this.route();
      const resolution = destinationFor(route.boundary, this.options.destinations ?? DESTINATIONS)
        ? route
        : { ...route, boundary: 'unknown' as const };
      const batches = await this.journal.prepare(
        this.session,
        this.invocationId,
        resolution,
        scope
      );
      for (const batch of batches) {
        if (scope.signal.aborted || performance.now() >= scope.deadline - SETTLEMENT_BUDGET_MS)
          break;
        const destination = destinationFor(
          batch.boundary,
          this.options.destinations ?? DESTINATIONS
        );
        if (!destination?.key) continue;
        const deadline = scope.deadline - SETTLEMENT_BUDGET_MS;
        const sender = createSender({
          signal: scope.signal,
          deadline,
          beforeSend: (sequences: readonly number[]): Promise<boolean> =>
            this.journal.beginRequest(this.session, this.invocationId, sequences, scope),
          sendGate: (start: () => void): Promise<boolean> =>
            this.state.withCurrentConsent(this.session, start, scope),
        });
        this.senders.add(sender);
        try {
          const client = await (this.options.createClient ?? createTelemetryClient)({
            endpointUrl: destination.endpointUrl,
            instrumentationKey: destination.key,
            sender,
            completeEnvelope: true,
          });
          if (!scope.signal.aborted && !this.closed) {
            for (const event of batch.events) client.trackEvent(event);
          }
          await client.shutdownUntil(deadline);
          for (const receipt of sender.results) {
            if (receipt.attempted) {
              await this.journal.receipt(
                this.session,
                this.invocationId,
                receipt.sequences,
                receipt.status,
                scope
              );
            }
          }
        } catch {
          /* SDK failures cannot affect the command. */
        } finally {
          sender.abort();
          this.senders.delete(sender);
        }
      }
    } finally {
      await this.journal.finish(this.session, this.invocationId, scope);
    }
  }

  finalize(outcome: Outcome, scope?: FinalizationScope): Promise<void> {
    if (this.closing) return this.closing;
    if (this.closed) return Promise.resolve();
    const ended = scope?.ended ?? { time: new Date(), monotonic: performance.now() };
    this.lifetime.abort();
    this.closing = Promise.resolve().then(async (): Promise<void> => {
      try {
        if (scope) await this.finish(outcome, scope, ended);
        else
          await withFinalizationBudget(
            (owned: FinalizationScope): Promise<void> => this.finish(outcome, owned, ended)
          );
      } catch {
        /* Fail open. */
      } finally {
        this.dispose();
      }
    });
    return this.closing;
  }

  dispose(): void {
    this.closed = true;
    this.lifetime.abort();
    for (const sender of this.senders) sender.abort();
    this.senders.clear();
    this.observers.clear();
  }
}

class PreviewRuntime implements TelemetryTracker {
  readonly enabled = false;
  readonly debug = true;
  readonly workflowEnabled = false;
  readonly invocationId = ZERO_ID;
  readonly state = undefined;
  readonly session = undefined;
  private currentAttempt: ProjectAttempt | undefined;
  private readonly context: EventContext;
  private readonly start: ObservationStart;
  private readonly observers = new Set<FinalizationObserver>();
  private started = false;
  private ended = false;
  private sequence = 0;
  private failed: TelemetryErrorCode = 'UNKNOWN';
  private cancelled = false;
  private closing: Promise<void> | undefined;
  private finalizationScope: FinalizationScope | undefined;

  constructor(options: RuntimeOptions) {
    this.start = options.start ?? { time: new Date(), monotonic: performance.now() };
    this.context = {
      invocationId: ZERO_ID,
      cliVersion: options.version,
      nodeVersion: process.version,
      os: process.platform,
      environment: options.environment ?? TELEMETRY_ENVIRONMENT,
      privacyApproved: false,
      account: null,
    };
  }

  get attempt(): ProjectAttempt | undefined {
    return this.currentAttempt;
  }
  setAttempt(attempt: ProjectAttempt | undefined): void {
    this.currentAttempt = attempt;
  }
  noteFailure(error: unknown): void {
    if (!this.ended && !this.closing) this.failed = errorCategory(error);
  }
  noteCancelled(): void {
    if (!this.ended && !this.closing) this.cancelled = true;
  }
  resolveCached(): Promise<void> {
    return Promise.resolve();
  }
  onAccount(): Promise<void> {
    return Promise.resolve();
  }
  onFinalize(observer: FinalizationObserver): () => void {
    this.observers.add(observer);
    return (): void => {
      this.observers.delete(observer);
    };
  }

  private preview(
    marker: TelemetryMarker,
    fields: TelemetryFields,
    time: Date = new Date(),
    options: TrackOptions = {}
  ): void {
    const attempt = Object.hasOwn(options, 'attempt') ? options.attempt : this.currentAttempt;
    const event = createEvent(
      marker,
      {
        ...fields,
        ...(attempt ? { attemptId: ZERO_ID, attemptOrigin: attempt.origin } : {}),
      },
      this.context,
      time
    );
    if (event) {
      if (this.sequence === 0)
        logger.warn('Telemetry preview (not collected; identifiers zeroed).');
      logger.warn(previewWireEvent(event, ++this.sequence));
    }
  }

  firstUse(): Promise<boolean> {
    if (!this.started && !this.ended && !this.closing) {
      this.started = true;
      this.preview(
        'cli.first_use',
        { result: 'started', correlationId: ZERO_ID, message: 'Command started' },
        this.start.time
      );
    }
    return Promise.resolve(this.started);
  }

  track(
    marker: TelemetryMarker,
    fields: TelemetryFields,
    options: TrackOptions = {}
  ): Promise<void> {
    if (
      !this.ended &&
      (!this.closing || (options.scope && options.scope === this.finalizationScope))
    ) {
      this.preview(marker, fields, new Date(), options);
    }
    return Promise.resolve();
  }

  private async finish(
    outcome: Outcome,
    owned: FinalizationScope,
    ended: ObservationStart
  ): Promise<void> {
    this.finalizationScope = owned;
    for (const observer of this.observers) {
      try {
        await observer(outcome, owned);
      } catch {
        /* Fail open. */
      }
    }
    if (owned.signal.aborted || this.ended) return;
    if (this.started) {
      const result = this.cancelled ? 'cancelled' : outcome;
      this.preview(
        'cli.first_use',
        {
          result,
          correlationId: ZERO_ID,
          durationMs: Math.max(0, ended.monotonic - this.start.monotonic),
          ...(result === 'failed' ? { errorCode: this.failed } : {}),
          message: 'Command finished',
        },
        ended.time
      );
    }
    this.dispose();
  }

  finalize(outcome: Outcome, scope?: FinalizationScope): Promise<void> {
    if (this.closing) return this.closing;
    if (this.ended) return Promise.resolve();
    const ended = scope?.ended ?? { time: new Date(), monotonic: performance.now() };
    this.closing = Promise.resolve().then(async (): Promise<void> => {
      try {
        if (scope) await this.finish(outcome, scope, ended);
        else
          await withFinalizationBudget(
            (owned: FinalizationScope): Promise<void> => this.finish(outcome, owned, ended)
          );
      } finally {
        this.dispose();
      }
    });
    return this.closing;
  }

  dispose(): void {
    this.ended = true;
    this.observers.clear();
  }
}

export async function createTelemetryRuntime(options: RuntimeOptions): Promise<TelemetryTracker> {
  const env = options.env ?? process.env;
  if (env.TEAMS_CLI_TELEMETRY_DEBUG === '1') return new PreviewRuntime(options);
  if (!collectionConfigured(options) || telemetryVetoed(env)) return NOOP_TELEMETRY;
  try {
    if (options.scope?.signal.aborted) return NOOP_TELEMETRY;
    const state = options.state ?? new TelemetryState();
    const session = await state.session();
    if (!session || options.scope?.signal.aborted) return NOOP_TELEMETRY;
    const initial = await state.read(session);
    return initial && !options.scope?.signal.aborted
      ? new CollectionRuntime(state, session, options, initial)
      : NOOP_TELEMETRY;
  } catch {
    return NOOP_TELEMETRY;
  }
}
