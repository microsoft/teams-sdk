import { randomUUID } from 'node:crypto';
import { isGuid, isRecordedEvent, isVersion, type RecordedEvent } from './contract.js';
import {
  isSupportedBoundary,
  isUtc,
  processIsAlive,
  TelemetryState,
  type Boundary,
  type ConsentSession,
  type Installation,
  type ProjectAttempt,
  type QueuedEvent,
  type SupportedBoundary,
  type StateCallOptions,
  type TelemetryData,
} from './state.js';

export interface RouteResolution {
  boundary: Boundary;
  tenantId: string | undefined;
  resolvedAt?: string;
}

export interface RecordOptions {
  tenantId: string | undefined;
  knownBoundary: boolean;
  attempt: ProjectAttempt | undefined;
  firstUse?: boolean;
  version?: string;
}

export interface DeliveryBatch {
  boundary: SupportedBoundary;
  installationId: string;
  events: RecordedEvent[];
  sequences: number[];
}

interface JournalOptions {
  now?: () => number;
  allowWorkflowEvents?: boolean;
  allowIdentityEvents?: boolean;
}

const QUEUE_AGE_MS = 30 * 86400000;
const OLD_EVENTS_PER_COMMAND = 10;

function expire(data: TelemetryData, now: number): void {
  if (data.queueAnchor && now - Date.parse(data.queueAnchor) >= QUEUE_AGE_MS) {
    data.queue = data.queue.filter((row: QueuedEvent) => row.policy !== 'deferred');
    delete data.queueAnchor;
  }
}

function installationFor(data: TelemetryData, boundary: SupportedBoundary): Installation {
  let installation = data.installations.find((value: Installation) => value.boundary === boundary);
  if (!installation) {
    installation = { boundary, id: randomUUID() };
    data.installations.push(installation);
  }
  return installation;
}

function assignAttempt(
  data: TelemetryData,
  row: QueuedEvent,
  boundary: SupportedBoundary,
  assigned: Map<string, ProjectAttempt>
): void {
  if (!row.attempt) return;
  const key = row.attempt.generation ?? row.attempt.id;
  let attempt = assigned.get(key);
  if (!attempt) {
    const project = row.attempt.generation
      ? data.projects?.find((value) => value.generation === row.attempt?.generation)
      : undefined;
    const original = project ?? row.attempt;
    attempt = {
      id: original.boundary && original.boundary !== boundary ? randomUUID() : original.id,
      origin:
        original.boundary && original.boundary !== boundary ? 'boundary_change' : original.origin,
      createdAt: original.createdAt,
      boundary,
      ...(original.generation ? { generation: original.generation } : {}),
    };
    if (project) {
      project.id = attempt.id;
      project.origin = attempt.origin;
      project.boundary = boundary;
    }
    assigned.set(key, attempt);
  }
  row.attempt = { ...attempt };
  row.event.data.attemptId = attempt.id;
  row.event.data.attemptOrigin = attempt.origin;
}

function assignCohorts(
  data: TelemetryData,
  resolution: RouteResolution,
  eligible: ReadonlySet<string>
): void {
  const cohorts = new Map<string, QueuedEvent[]>();
  for (const row of data.queue) {
    const invocation = row.event.data.invocationId;
    const cohort = cohorts.get(invocation) ?? [];
    cohort.push(row);
    cohorts.set(invocation, cohort);
  }
  const dropped = new Set<number>();
  const assignedAttempts = new Map<string, ProjectAttempt>();
  for (const rows of cohorts.values()) {
    if (
      !eligible.has(rows[0].event.data.invocationId) ||
      rows.some((row: QueuedEvent) => !row.closed || row.assignment)
    )
      continue;
    const tenants = new Set(
      rows.flatMap((row: QueuedEvent) => (row.sourceTenant ? [row.sourceTenant] : []))
    );
    if (tenants.size > 1) {
      for (const row of rows) dropped.add(row.sequence);
      continue;
    }
    if (
      !isSupportedBoundary(resolution.boundary) ||
      !isGuid(resolution.tenantId) ||
      (tenants.size > 0 && !tenants.has(resolution.tenantId))
    )
      continue;
    const installation = installationFor(data, resolution.boundary);
    for (const row of rows) {
      row.assignment = { ...installation };
      assignAttempt(data, row, resolution.boundary, assignedAttempts);
    }
  }
  if (dropped.size)
    data.queue = data.queue.filter((row: QueuedEvent) => !dropped.has(row.sequence));
}

export class TelemetryJournal {
  private readonly now: () => number;
  private readonly once = new Map<string, Map<number, QueuedEvent>>();

  constructor(
    private readonly state: TelemetryState,
    private readonly options: JournalOptions = {}
  ) {
    this.now = options.now ?? Date.now;
  }

  async expire(session: ConsentSession, call: StateCallOptions = {}): Promise<void> {
    await this.state.update(session, (data: TelemetryData): void => expire(data, this.now()), call);
  }

  async record(
    session: ConsentSession,
    event: RecordedEvent,
    options: RecordOptions,
    call: StateCallOptions = {}
  ): Promise<QueuedEvent | undefined> {
    if (
      !isRecordedEvent(event) ||
      event.data.installationId !== undefined ||
      event.data.sequence !== undefined ||
      (options.tenantId !== undefined && !isGuid(options.tenantId))
    )
      return undefined;
    return this.state.update(
      session,
      (data: TelemetryData): QueuedEvent | undefined => {
        expire(data, this.now());
        if (
          data.queue.some(
            (row: QueuedEvent) =>
              row.event.data.invocationId === event.data.invocationId && row.closed
          )
        ) {
          return undefined;
        }
        if (options.firstUse) {
          if (
            data.firstUseClaimed ||
            event.data.telemetryMarker !== 'cli.first_use' ||
            event.data.result !== 'started'
          )
            return undefined;
          data.firstUseClaimed = true;
        }
        const recorded = structuredClone(event);
        if (options.version !== undefined) {
          if (
            recorded.data.telemetryMarker !== 'cli.version_change' ||
            !isVersion(options.version) ||
            options.version !== recorded.data.cliVersion ||
            data.version === options.version
          )
            return undefined;
          if (data.version) recorded.data.previousVersion = data.version;
          else delete recorded.data.previousVersion;
          data.version = options.version;
        }
        if (options.attempt) {
          recorded.data.attemptId = options.attempt.id;
          recorded.data.attemptOrigin = options.attempt.origin;
        }
        const sourceTenant = options.tenantId ?? recorded.data['UserInfo.TenantId'];
        const row: QueuedEvent = {
          sequence: data.nextSequence++,
          event: recorded,
          policy: options.knownBoundary ? 'once' : 'deferred',
          ownerPid: process.pid,
          closed: false,
          attempts: 0,
          ...(sourceTenant ? { sourceTenant } : {}),
          ...(options.attempt ? { attempt: { ...options.attempt } } : {}),
        };
        data.queue.push(row);
        if (row.policy === 'deferred' && !data.queueAnchor) data.queueAnchor = recorded.time;
        if (data.queue.length > 100) data.queue.splice(0, data.queue.length - 100);
        return row;
      },
      call
    );
  }

  async prepare(
    session: ConsentSession,
    invocationId: string,
    resolution: RouteResolution,
    call: StateCallOptions = {}
  ): Promise<DeliveryBatch[]> {
    if (!isGuid(invocationId)) return [];
    const once: QueuedEvent[] = [];
    const prepared = await this.state.update(
      session,
      (data: TelemetryData): DeliveryBatch[] => {
        const now = this.now();
        expire(data, now);
        data.queue = data.queue.filter(
          (row: QueuedEvent) =>
            !(
              row.policy === 'once' &&
              row.event.data.invocationId !== invocationId &&
              !processIsAlive(row.ownerPid)
            )
        );
        for (const row of data.queue) {
          if (row.event.data.invocationId === invocationId || !processIsAlive(row.ownerPid))
            row.closed = true;
        }
        if (
          isSupportedBoundary(resolution.boundary) &&
          isGuid(resolution.tenantId) &&
          isUtc(resolution.resolvedAt)
        ) {
          data.lastBoundary = {
            boundary: resolution.boundary,
            tenantId: resolution.tenantId,
            resolvedAt: resolution.resolvedAt,
          };
        }
        const blocked = new Set<string>();
        for (const row of data.queue) {
          if (
            (this.options.allowWorkflowEvents === false &&
              (row.event.data.telemetryMarker !== 'cli.first_use' || row.attempt !== undefined)) ||
            (this.options.allowIdentityEvents === false &&
              (row.event.ext.user !== undefined ||
                row.event.data['UserInfo.TenantId'] !== undefined))
          ) {
            blocked.add(row.event.data.invocationId);
          }
        }
        const eligible = new Set(
          data.queue
            .map((row: QueuedEvent) => row.event.data.invocationId)
            .filter((id: string) => !blocked.has(id))
        );
        assignCohorts(data, resolution, eligible);
        const batches = new Map<SupportedBoundary, DeliveryBatch>();
        let oldEvents = 0;
        for (const row of data.queue) {
          if (
            !eligible.has(row.event.data.invocationId) ||
            !row.closed ||
            !row.assignment ||
            row.attempts >= 3 ||
            row.lastAttemptInvocation === invocationId
          )
            continue;
          const current = row.event.data.invocationId === invocationId;
          if (row.policy === 'once' && !current) continue;
          if (row.lease && row.lease.invocationId !== invocationId) {
            if (Date.parse(row.lease.until) > now && processIsAlive(row.lease.pid)) continue;
            delete row.lease;
          }
          if (!current && oldEvents >= OLD_EVENTS_PER_COMMAND) continue;
          if (!current) oldEvents++;
          row.lease ??= {
            invocationId,
            pid: process.pid,
            until: new Date(now + 1500).toISOString(),
            sent: false,
          };
          if (row.lease.sent) continue;
          const assignment = row.assignment;
          const batch = batches.get(assignment.boundary) ?? {
            boundary: assignment.boundary,
            installationId: assignment.id,
            events: [],
            sequences: [],
          };
          batch.events.push({
            ...structuredClone(row.event),
            data: { ...row.event.data, installationId: assignment.id, sequence: row.sequence },
          });
          batch.sequences.push(row.sequence);
          batches.set(assignment.boundary, batch);
          if (row.policy === 'once' && current) once.push(structuredClone(row));
        }
        data.queue = data.queue.filter(
          (row: QueuedEvent) =>
            !(row.policy === 'once' && row.event.data.invocationId === invocationId)
        );
        return [...batches.values()];
      },
      call
    );
    if (!prepared) return [];
    const current = this.once.get(invocationId) ?? new Map<number, QueuedEvent>();
    for (const row of once) current.set(row.sequence, row);
    this.once.set(invocationId, current);
    return prepared;
  }

  async beginRequest(
    session: ConsentSession,
    invocationId: string,
    sequences: readonly number[],
    call: StateCallOptions = {}
  ): Promise<boolean> {
    if (sequences.length === 0 || new Set(sequences).size !== sequences.length) return false;
    const current = this.once.get(invocationId);
    const once = sequences.flatMap((sequence: number) =>
      current?.has(sequence) ? [current.get(sequence)!] : []
    );
    if (once.some((row: QueuedEvent) => row.lease?.sent)) return false;
    const deferred = sequences.filter((sequence: number) => !current?.has(sequence));
    if (deferred.length === 0) {
      if (call.signal?.aborted || !(await this.state.isCurrent(session))) return false;
      if (once.some((row: QueuedEvent) => !row.lease || row.lease.sent)) return false;
      for (const row of once) {
        if (!row.lease) return false;
        row.lease.sent = true;
      }
      return true;
    }
    return (
      (await this.state.update(
        session,
        (data: TelemetryData): boolean => {
          const rows = deferred.map((sequence: number) =>
            data.queue.find((row: QueuedEvent) => row.sequence === sequence)
          );
          if (
            rows.some(
              (row: QueuedEvent | undefined) =>
                !row ||
                row.attempts >= 3 ||
                row.lastAttemptInvocation === invocationId ||
                row.lease?.invocationId !== invocationId ||
                row.lease.sent
            )
          )
            return false;
          if (once.some((row: QueuedEvent) => !row.lease || row.lease.sent)) return false;
          for (const row of rows) {
            if (!row?.lease) return false;
            row.attempts++;
            row.lastAttemptInvocation = invocationId;
            row.lease.sent = true;
          }
          for (const row of once) {
            if (row.lease) row.lease.sent = true;
          }
          return true;
        },
        call
      )) ?? false
    );
  }

  async receipt(
    session: ConsentSession,
    invocationId: string,
    sequences: readonly number[],
    status: number,
    call: StateCallOptions = {}
  ): Promise<void> {
    if (status !== 200 && status !== 204) return;
    const received = new Set(sequences);
    await this.state.update(
      session,
      (data: TelemetryData): void => {
        data.queue = data.queue.filter(
          (row: QueuedEvent) =>
            !(
              received.has(row.sequence) &&
              row.lease?.invocationId === invocationId &&
              row.lease.sent
            )
        );
        if (data.queue.length === 0) delete data.queueAnchor;
      },
      call
    );
  }

  async finish(
    session: ConsentSession,
    invocationId: string,
    call: StateCallOptions = {}
  ): Promise<void> {
    this.once.delete(invocationId);
    await this.state.update(
      session,
      (data: TelemetryData): void => {
        data.queue = data.queue.filter(
          (row: QueuedEvent) =>
            row.attempts < 3 &&
            !(row.policy === 'once' && row.event.data.invocationId === invocationId)
        );
        for (const row of data.queue) {
          if (row.lease?.invocationId === invocationId) delete row.lease;
        }
      },
      call
    );
  }
}
