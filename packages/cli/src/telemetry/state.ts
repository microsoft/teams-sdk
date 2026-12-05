import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, parse } from 'node:path';
import { paths } from '../auth/config.js';
import {
  isGuid,
  isRecordedEvent,
  isVersion,
  ZERO_ID,
  type AttemptOrigin,
  type RecordedEvent,
} from './contract.js';

export type SupportedBoundary = 'commercial' | 'emea' | 'edps' | 'gcc';
export type Boundary = SupportedBoundary | 'gcc-high' | 'dod' | 'sovereign' | 'unknown';
export type TelemetryPreference = 'on' | 'off';

export interface ConsentSession {
  readonly epoch: string;
}

interface ConsentControl {
  format: 1;
  consent: TelemetryPreference;
  prompted: true;
  epoch?: string;
}

export interface SavedBoundary {
  tenantId: string;
  boundary: SupportedBoundary;
  resolvedAt: string;
}

export interface Installation {
  boundary: SupportedBoundary;
  id: string;
}

export interface ProjectAttempt {
  id: string;
  origin: AttemptOrigin;
  createdAt: string;
  boundary?: SupportedBoundary;
  generation?: string;
}

export interface KnownProject extends ProjectAttempt {
  root: string;
  generation: string;
}

export interface QueueLease {
  invocationId: string;
  pid: number;
  until: string;
  sent: boolean;
}

export interface QueuedEvent {
  sequence: number;
  event: RecordedEvent;
  policy: 'deferred' | 'once';
  ownerPid: number;
  closed: boolean;
  attempts: number;
  lastAttemptInvocation?: string;
  sourceTenant?: string;
  assignment?: Installation;
  attempt?: ProjectAttempt;
  lease?: QueueLease;
}

export interface TelemetryData {
  format: 1;
  epoch: string;
  firstUseClaimed: boolean;
  nextSequence: number;
  queue: QueuedEvent[];
  installations: Installation[];
  queueAnchor?: string;
  lastBoundary?: SavedBoundary;
  projects?: KnownProject[];
  version?: string;
}

export interface StateOptions {
  lockTimeoutMs?: number;
  staleLockMs?: number;
  beforeCommit?: (data: TelemetryData) => Promise<void>;
}

export interface StateCallOptions {
  signal?: AbortSignal;
  deadline?: number;
}

interface LockOwner {
  pid: number;
  token: string;
}

type ControlRead =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'valid'; control: ConsentControl };

const DATA_LIMIT = 1024 * 1024;
const CONTROL_LIMIT = 4096;
const BOUNDARIES: readonly SupportedBoundary[] = ['commercial', 'emea', 'edps', 'gcc'];
const ORIGINS: readonly AttemptOrigin[] = ['new_project', 'existing_project', 'boundary_change'];

export function isSupportedBoundary(value: unknown): value is SupportedBoundary {
  return (
    typeof value === 'string' &&
    BOUNDARIES.some((boundary: SupportedBoundary) => boundary === value)
  );
}

export function isUtc(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

function isPid(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
  );
}

export function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isLockContention(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    ['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].some((code: string) => code === error.code)
  );
}

function expired(options: StateCallOptions): boolean {
  return (
    options.signal?.aborted === true ||
    (options.deadline !== undefined && performance.now() >= options.deadline)
  );
}

function allowedKeys(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).every((key: string) => keys.includes(key));
}

function isInstallation(value: unknown): value is Installation {
  if (!value || typeof value !== 'object') return false;
  const installation = value as Partial<Installation>;
  return (
    allowedKeys(value, ['boundary', 'id']) &&
    isSupportedBoundary(installation.boundary) &&
    isGuid(installation.id) &&
    installation.id !== ZERO_ID
  );
}

function isAttempt(value: unknown, project: boolean): value is ProjectAttempt {
  if (!value || typeof value !== 'object') return false;
  const attempt = value as Partial<KnownProject>;
  return (
    allowedKeys(value, [
      'id',
      'origin',
      'createdAt',
      'boundary',
      'generation',
      ...(project ? ['root'] : []),
    ]) &&
    isGuid(attempt.id) &&
    attempt.id !== ZERO_ID &&
    isUtc(attempt.createdAt) &&
    ORIGINS.some((origin: AttemptOrigin) => origin === attempt.origin) &&
    (attempt.boundary === undefined || isSupportedBoundary(attempt.boundary)) &&
    (attempt.generation === undefined || isGuid(attempt.generation)) &&
    (!project ||
      (typeof attempt.root === 'string' &&
        attempt.root.length <= 4096 &&
        isAbsolute(attempt.root) &&
        parse(attempt.root).root !== attempt.root &&
        isGuid(attempt.generation)))
  );
}

function isQueuedEvent(value: unknown): value is QueuedEvent {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<QueuedEvent>;
  if (
    !allowedKeys(value, [
      'sequence',
      'event',
      'policy',
      'ownerPid',
      'closed',
      'attempts',
      'sourceTenant',
      'assignment',
      'attempt',
      'lease',
      'lastAttemptInvocation',
    ]) ||
    !Number.isSafeInteger(row.sequence) ||
    (row.sequence ?? 0) < 1 ||
    !isRecordedEvent(row.event) ||
    row.event.data.sequence !== undefined ||
    row.event.data.installationId !== undefined ||
    (row.policy !== 'deferred' && row.policy !== 'once') ||
    !isPid(row.ownerPid) ||
    typeof row.closed !== 'boolean' ||
    !Number.isInteger(row.attempts) ||
    (row.attempts ?? -1) < 0 ||
    (row.attempts ?? 4) > 3 ||
    (row.lastAttemptInvocation !== undefined && !isGuid(row.lastAttemptInvocation)) ||
    (row.sourceTenant !== undefined && !isGuid(row.sourceTenant)) ||
    (row.assignment !== undefined && !isInstallation(row.assignment)) ||
    (row.attempt !== undefined && !isAttempt(row.attempt, false))
  )
    return false;
  if (
    row.attempt &&
    (row.event.data.attemptId !== row.attempt.id ||
      row.event.data.attemptOrigin !== row.attempt.origin)
  )
    return false;
  if (
    !row.attempt &&
    (row.event.data.attemptId !== undefined || row.event.data.attemptOrigin !== undefined)
  ) {
    return false;
  }
  if (
    row.event.data['UserInfo.TenantId'] !== undefined &&
    row.sourceTenant !== row.event.data['UserInfo.TenantId']
  )
    return false;
  if (row.lease !== undefined) {
    if (
      !row.lease ||
      typeof row.lease !== 'object' ||
      !allowedKeys(row.lease, ['invocationId', 'pid', 'until', 'sent']) ||
      !isGuid(row.lease.invocationId) ||
      !isPid(row.lease.pid) ||
      !isUtc(row.lease.until) ||
      typeof row.lease.sent !== 'boolean'
    )
      return false;
  }
  return true;
}

function isTelemetryData(value: unknown, epoch: string): value is TelemetryData {
  if (!value || typeof value !== 'object') return false;
  const data = value as Partial<TelemetryData>;
  if (
    !allowedKeys(value, [
      'format',
      'epoch',
      'firstUseClaimed',
      'nextSequence',
      'queue',
      'installations',
      'queueAnchor',
      'lastBoundary',
      'projects',
      'version',
    ]) ||
    data.format !== 1 ||
    data.epoch !== epoch ||
    typeof data.firstUseClaimed !== 'boolean' ||
    !Number.isSafeInteger(data.nextSequence) ||
    (data.nextSequence ?? 0) < 1 ||
    !Array.isArray(data.queue) ||
    data.queue.length > 100 ||
    !data.queue.every(isQueuedEvent) ||
    !Array.isArray(data.installations) ||
    data.installations.length > 4 ||
    !data.installations.every(isInstallation) ||
    new Set(data.installations.map((installation: Installation) => installation.boundary)).size !==
      data.installations.length ||
    (data.queueAnchor !== undefined && !isUtc(data.queueAnchor)) ||
    (data.version !== undefined && !isVersion(data.version))
  )
    return false;
  let sequence = 0;
  for (const row of data.queue) {
    if (
      row.sequence <= sequence ||
      row.sequence >= data.nextSequence! ||
      (row.assignment &&
        !data.installations.some(
          (installation: Installation) =>
            installation.boundary === row.assignment?.boundary &&
            installation.id === row.assignment.id
        ))
    )
      return false;
    sequence = row.sequence;
  }
  if (data.lastBoundary !== undefined) {
    const saved = data.lastBoundary;
    if (
      !saved ||
      typeof saved !== 'object' ||
      !allowedKeys(saved, ['tenantId', 'boundary', 'resolvedAt']) ||
      !isGuid(saved.tenantId) ||
      !isSupportedBoundary(saved.boundary) ||
      !isUtc(saved.resolvedAt)
    )
      return false;
  }
  if (data.projects !== undefined) {
    if (
      !Array.isArray(data.projects) ||
      data.projects.length > 50 ||
      !data.projects.every((project: KnownProject) => isAttempt(project, true)) ||
      new Set(data.projects.map((project: KnownProject) => project.root)).size !==
        data.projects.length ||
      new Set(data.projects.map((project: KnownProject) => project.generation)).size !==
        data.projects.length
    )
      return false;
  }
  return true;
}

async function smallFile(file: string, limit: number): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const information = await handle.stat();
    if (!information.isFile() || information.size > limit)
      throw new Error('Invalid telemetry state.');
    const buffer = Buffer.alloc(Math.min(limit + 1, information.size + 1));
    let length = 0;
    while (length < buffer.length) {
      const read = await handle.read(buffer, length, buffer.length - length, length);
      if (read.bytesRead === 0) break;
      length += read.bytesRead;
    }
    if (length > limit || length === buffer.length) throw new Error('Invalid telemetry state.');
    return buffer.subarray(0, length).toString('utf8');
  } finally {
    await handle.close();
  }
}

async function lockOwner(file: string): Promise<LockOwner | undefined> {
  try {
    const value: unknown = JSON.parse(await smallFile(file, CONTROL_LIMIT));
    if (!value || typeof value !== 'object') return undefined;
    const owner = value as Partial<LockOwner>;
    if (!isPid(owner.pid) || !isGuid(owner.token)) return undefined;
    return { pid: owner.pid, token: owner.token };
  } catch {
    return undefined;
  }
}

export class TelemetryState {
  readonly controlFile: string;
  private readonly generations: string;
  private readonly options: Required<Pick<StateOptions, 'lockTimeoutMs' | 'staleLockMs'>> &
    StateOptions;

  constructor(
    readonly directory: string = paths.data,
    options: StateOptions = {}
  ) {
    this.controlFile = join(directory, 'telemetry.json');
    this.generations = join(directory, 'telemetry-state');
    this.options = { lockTimeoutMs: 100, staleLockMs: 10000, ...options };
  }

  generationDirectory(session: ConsentSession): string {
    if (!isGuid(session.epoch) || session.epoch === ZERO_ID)
      throw new Error('Invalid consent session.');
    return join(this.generations, session.epoch);
  }

  payloadFile(session: ConsentSession): string {
    return join(this.generationDirectory(session), 'state.json');
  }

  lockFile(session: ConsentSession): string {
    return join(this.generationDirectory(session), 'write.lock');
  }

  private async control(): Promise<ControlRead> {
    try {
      const value: unknown = JSON.parse(await smallFile(this.controlFile, CONTROL_LIMIT));
      if (!value || typeof value !== 'object') return { kind: 'invalid' };
      const control = value as Partial<ConsentControl>;
      if (
        !allowedKeys(value, ['format', 'consent', 'prompted', 'epoch']) ||
        control.format !== 1 ||
        control.prompted !== true ||
        (control.consent !== 'on' && control.consent !== 'off') ||
        (control.consent === 'on'
          ? !isGuid(control.epoch) || control.epoch === ZERO_ID
          : control.epoch !== undefined)
      ) {
        return { kind: 'invalid' };
      }
      return { kind: 'valid', control: control as ConsentControl };
    } catch (error) {
      return { kind: isMissing(error) ? 'missing' : 'invalid' };
    }
  }

  async preference(): Promise<TelemetryPreference> {
    return (await this.session()) ? 'on' : 'off';
  }

  async canPrompt(): Promise<boolean> {
    return (await this.control()).kind === 'missing';
  }

  async session(): Promise<ConsentSession | undefined> {
    const result = await this.control();
    if (result.kind !== 'valid' || result.control.consent !== 'on' || !result.control.epoch)
      return undefined;
    const session: ConsentSession = { epoch: result.control.epoch };
    if (!(await this.isCurrent(session)) || !(await this.read(session))) return undefined;
    return session;
  }

  async isCurrent(session: ConsentSession): Promise<boolean> {
    try {
      const result = await this.control();
      if (
        result.kind !== 'valid' ||
        result.control.consent !== 'on' ||
        result.control.epoch !== session.epoch
      )
        return false;
      const parent = await lstat(this.generations);
      const generation = await lstat(this.generationDirectory(session));
      return (
        parent.isDirectory() &&
        !parent.isSymbolicLink() &&
        generation.isDirectory() &&
        !generation.isSymbolicLink()
      );
    } catch {
      return false;
    }
  }

  async read(session: ConsentSession): Promise<TelemetryData | undefined> {
    if (!(await this.isCurrent(session))) return undefined;
    try {
      const value: unknown = JSON.parse(await smallFile(this.payloadFile(session), DATA_LIMIT));
      return isTelemetryData(value, session.epoch) ? value : undefined;
    } catch (error) {
      if (!isMissing(error)) return undefined;
      return {
        format: 1,
        epoch: session.epoch,
        firstUseClaimed: false,
        nextSequence: 1,
        queue: [],
        installations: [],
      };
    }
  }

  private async publishLock(
    file: string,
    token: string,
    options: StateCallOptions
  ): Promise<boolean> {
    const temporary = join(dirname(file), `lock-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify({ pid: process.pid, token } satisfies LockOwner), {
        flag: 'wx',
        mode: 0o600,
      });
      if (expired(options)) return false;
      // Publish complete ownership atomically so a live lock cannot appear malformed.
      await link(temporary, file);
      if (expired(options)) {
        if ((await lockOwner(file))?.token === token) await unlink(file).catch(() => undefined);
        return false;
      }
      return true;
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  private async recoverLock(file: string, options: StateCallOptions): Promise<void> {
    const recovery = `${file}.recovery`;
    const token = randomUUID();
    let acquired = false;
    try {
      acquired = await this.publishLock(recovery, token, options);
      if (!acquired || expired(options)) return;
      const owner = await lockOwner(file);
      const information = await stat(file);
      if (expired(options)) return;
      if (
        owner
          ? !processIsAlive(owner.pid)
          : Date.now() - information.mtimeMs > this.options.staleLockMs
      ) {
        await unlink(file);
      }
    } catch {
      // Another writer or recovery owns this lock.
    } finally {
      if (acquired && (await lockOwner(recovery))?.token === token) {
        await unlink(recovery).catch(() => undefined);
      }
    }
  }

  private async lock(
    file: string,
    options: StateCallOptions = {}
  ): Promise<(() => Promise<void>) | undefined> {
    const deadline = Math.min(
      performance.now() + this.options.lockTimeoutMs,
      options.deadline ?? Number.POSITIVE_INFINITY
    );
    const call: StateCallOptions = { ...options, deadline };
    const token = randomUUID();
    while (true) {
      if (expired(call)) return undefined;
      try {
        // A successful publication belongs to the caller's deadline, not the retry budget.
        if (!(await this.publishLock(file, token, options))) return undefined;
        return async (): Promise<void> => {
          if ((await lockOwner(file))?.token === token) await unlink(file).catch(() => undefined);
        };
      } catch (error) {
        if (!isLockContention(error)) return undefined;
        if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
          await this.recoverLock(file, call);
        }
        if (performance.now() >= deadline) return undefined;
        await new Promise<void>((resolve): void => {
          let timer: NodeJS.Timeout | undefined;
          const done = (): void => {
            clearTimeout(timer);
            options.signal?.removeEventListener('abort', done);
            resolve();
          };
          timer = setTimeout(done, Math.min(10, Math.max(1, deadline - performance.now())));
          if (options.deadline !== undefined) timer.unref();
          options.signal?.addEventListener('abort', done, { once: true });
          if (options.signal?.aborted) done();
        });
      }
    }
  }

  private async atomicControl(control: ConsentControl): Promise<void> {
    const temporary = join(this.directory, `telemetry-${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, JSON.stringify(control), { flag: 'wx', mode: 0o600 });
      await rename(temporary, this.controlFile);
    } finally {
      await unlink(temporary).catch(() => undefined);
    }
  }

  private async purgeGenerations(): Promise<void> {
    try {
      const information = await lstat(this.generations);
      if (information.isSymbolicLink()) {
        await unlink(this.generations);
        return;
      }
      const retired = join(this.directory, `telemetry-revoked-${randomUUID()}`);
      await rename(this.generations, retired);
      await rm(retired, { recursive: true, force: true });
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }

  async setPreference(preference: TelemetryPreference): Promise<boolean> {
    let release: (() => Promise<void>) | undefined;
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      release = await this.lock(join(this.directory, 'telemetry-consent.lock'));
      if (!release) return false;
      if (preference === 'off') {
        await this.atomicControl({ format: 1, consent: 'off', prompted: true });
        await this.purgeGenerations();
        return true;
      }
      const current = await this.control();
      if (current.kind === 'invalid') return false;
      if (current.kind === 'valid' && current.control.consent === 'on')
        return !!(await this.session());
      const epoch = randomUUID();
      await mkdir(this.generations, { recursive: true, mode: 0o700 });
      if ((await lstat(this.generations)).isSymbolicLink()) return false;
      await mkdir(this.generationDirectory({ epoch }), { mode: 0o700 });
      await this.atomicControl({ format: 1, consent: 'on', prompted: true, epoch });
      return true;
    } catch {
      return false;
    } finally {
      await release?.();
    }
  }

  async update<T>(
    session: ConsentSession,
    action: (data: TelemetryData) => T,
    options: StateCallOptions = {}
  ): Promise<T | undefined> {
    let release: (() => Promise<void>) | undefined;
    let temporary: string | undefined;
    try {
      if (expired(options) || !(await this.isCurrent(session))) return undefined;
      release = await this.lock(this.lockFile(session), options);
      if (!release || expired(options) || !(await this.isCurrent(session))) return undefined;
      const data = await this.read(session);
      if (!data || expired(options)) return undefined;
      const value = action(data);
      if (!isTelemetryData(data, session.epoch)) return undefined;
      const contents = JSON.stringify(data);
      if (Buffer.byteLength(contents) > DATA_LIMIT) return undefined;
      temporary = join(this.generationDirectory(session), `${randomUUID()}.tmp`);
      await writeFile(temporary, contents, { flag: 'wx', mode: 0o600 });
      if (expired(options)) return undefined;
      await this.options.beforeCommit?.(data);
      if (expired(options) || !(await this.isCurrent(session))) return undefined;
      await rename(temporary, this.payloadFile(session));
      return value;
    } catch {
      return undefined;
    } finally {
      if (temporary) await unlink(temporary).catch(() => undefined);
      await release?.();
    }
  }

  async withCurrentConsent(
    session: ConsentSession,
    action: () => void,
    options: StateCallOptions = {}
  ): Promise<boolean> {
    let release: (() => Promise<void>) | undefined;
    try {
      if (expired(options)) return false;
      release = await this.lock(join(this.directory, 'telemetry-consent.lock'), options);
      if (!release || expired(options) || !(await this.isCurrent(session)) || expired(options))
        return false;
      action();
      return true;
    } catch {
      return false;
    } finally {
      await release?.();
    }
  }
}
