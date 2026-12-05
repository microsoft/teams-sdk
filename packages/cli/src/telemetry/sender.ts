import http, { type ClientRequest, type IncomingHttpHeaders } from 'node:http';
import https from 'node:https';
import type {
  AppInsightsExtCore,
  IExtendedConfiguration,
  IPayloadData,
  IXHROverride,
  OnCompleteCallback,
} from '@microsoft/applicationinsights-core-js';
import type { IChannelConfiguration, PostChannel } from '@microsoft/1ds-post-js';
import {
  DATA_SHARING_OPT_OUT,
  EVENT_NAME,
  isRecordedEvent,
  type EventData,
  type RecordedEvent,
} from './contract.js';
import { SDK_VERSION, wireBodyIsValid } from './wire.js';

export { EVENT_NAME };
export const NO_RETRY_STATUS = 499;

export interface TransportReceipt {
  status: number;
  reported: number;
  sync: boolean;
  sequences: readonly number[];
  attempted: boolean;
}

export interface SenderOptions {
  timeoutMs?: number;
  mapFailures?: boolean;
  deadline?: number;
  beforeSend?: (sequences: readonly number[]) => Promise<boolean>;
  sendGate?: (start: () => void) => Promise<boolean>;
  onResult?: (receipt: TransportReceipt) => void;
  signal?: AbortSignal;
}

export interface NativeSender {
  override: IXHROverride;
  readonly requests: number;
  readonly inFlight: number;
  readonly results: readonly TransportReceipt[];
  readonly deadline: number | undefined;
  setDeadline(deadline: number): void;
  setEnvelope(endpointUrl: string, key: string, complete: boolean): void;
  drain(deadline: number): Promise<void>;
  drainUntil(deadline: number): Promise<void>;
  abort(): void;
}

interface InFlight {
  done: Promise<void>;
  abort(): void;
}

interface SequencedWireEvent {
  name?: string;
  data?: { sequence?: number };
}

interface EnvelopePolicy {
  endpoint: URL;
  key: string;
  complete: boolean;
}

function allowedRequest(
  url: URL,
  headers: Record<string, string>,
  body: string,
  policy: EnvelopePolicy
): boolean {
  if (
    url.origin !== policy.endpoint.origin ||
    url.pathname !== policy.endpoint.pathname ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams.keys()].some((key: string) => key !== 'cors' && key !== 'content-type') ||
    !wireBodyIsValid(body, policy.key, policy.complete)
  )
    return false;
  for (const [name, expected] of [
    ['cors', 'true'],
    ['content-type', 'application/x-json-stream'],
  ]) {
    const values = url.searchParams.getAll(name);
    if (values.length > 1 || (values.length === 1 && values[0] !== expected)) return false;
  }
  const allowed = new Set([
    'cache-control',
    'content-type',
    'client-id',
    'client-version',
    'apikey',
    'upload-time',
    'time-delta-to-apply-millis',
  ]);
  const present = new Set<string>();
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase();
    if (!allowed.has(key) || present.has(key) || typeof value !== 'string') return false;
    present.add(key);
    if (key === 'cache-control' && value !== 'no-cache, no-store') return false;
    if (key === 'content-type' && value !== 'application/x-json-stream') return false;
    if (key === 'apikey' && value !== policy.key) return false;
    if (key === 'client-id' && value !== 'NO_AUTH') return false;
    if (key === 'client-version' && value !== SDK_VERSION) return false;
    if (key === 'upload-time' && !/^\d{1,16}$/.test(value)) return false;
    if (
      key === 'time-delta-to-apply-millis' &&
      value !== 'use-collector-delta' &&
      !/^-?\d{1,16}$/.test(value)
    )
      return false;
  }
  if (
    policy.complete &&
    ['cache-control', 'content-type', 'client-id', 'client-version', 'apikey', 'upload-time'].some(
      (name: string) => !present.has(name)
    )
  )
    return false;
  return true;
}

function bodySequences(body: string): number[] {
  const sequences: number[] = [];
  for (const line of body.split('\n')) {
    try {
      const value: unknown = JSON.parse(line);
      if (!value || typeof value !== 'object') continue;
      const event = value as SequencedWireEvent;
      if (
        event.name === EVENT_NAME &&
        typeof event.data?.sequence === 'number' &&
        Number.isSafeInteger(event.data.sequence) &&
        event.data.sequence > 0
      )
        sequences.push(event.data.sequence);
    } catch {
      // Raw transport controls need not contain an event.
    }
  }
  return sequences;
}

function responseHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === 'string') result[name] = value;
    else if (Array.isArray(value)) result[name] = value.join(',');
  }
  return result;
}

export function createSender(options: SenderOptions = {}): NativeSender {
  const timeoutMs = Math.min(1000, Math.max(1, options.timeoutMs ?? 1000));
  const inFlight = new Set<InFlight>();
  const results: TransportReceipt[] = [];
  let deadline = options.deadline;
  let requests = 0;
  let envelope: EnvelopePolicy | undefined;

  function sendPOST(payload: IPayloadData, oncomplete: OnCompleteCallback, sync?: boolean): void {
    let settled = false;
    let attempted = false;
    let sequences: number[] = [];
    let request: ClientRequest | undefined;
    let timer: NodeJS.Timeout | undefined;
    let resolveDone: () => void = (): void => {};
    const done = new Promise<void>((resolve): void => {
      resolveDone = resolve;
    });
    const entry: InFlight = {
      done,
      abort(): void {
        request?.destroy();
        finish(0);
      },
    };
    const abort = (): void => entry.abort();
    function finish(status: number, headers: Record<string, string> = {}, body = ''): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', abort);
      inFlight.delete(entry);
      const reported =
        status === 200 || status === 204 || options.mapFailures === false
          ? status
          : NO_RETRY_STATUS;
      const receipt: TransportReceipt = { status, reported, sync: !!sync, sequences, attempted };
      results.push(receipt);
      try {
        options.onResult?.(receipt);
      } catch {
        /* Fail open. */
      }
      try {
        oncomplete(reported, headers, body);
      } catch {
        /* Fail open. */
      }
      resolveDone();
    }
    inFlight.add(entry);
    options.signal?.addEventListener('abort', abort, { once: true });
    void (async (): Promise<void> => {
      try {
        const remaining = (): number =>
          deadline === undefined
            ? timeoutMs
            : Math.min(timeoutMs, Math.max(0, deadline - performance.now()));
        if (options.signal?.aborted || remaining() <= 0) {
          finish(0);
          return;
        }
        const url = new URL(payload.urlString);
        if (
          url.protocol !== 'https:' &&
          !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
        ) {
          finish(0);
          return;
        }
        const data = Buffer.from(payload.data);
        if (
          envelope &&
          !allowedRequest(url, payload.headers ?? {}, data.toString('utf8'), envelope)
        ) {
          finish(0);
          return;
        }
        sequences = bodySequences(data.toString('utf8'));
        if (options.beforeSend && !(await options.beforeSend(sequences))) {
          finish(0);
          return;
        }
        if (settled || options.signal?.aborted || remaining() <= 0) {
          finish(0);
          return;
        }
        const payloadLimit =
          typeof payload.timeout === 'number' && payload.timeout > 0 ? payload.timeout : timeoutMs;
        const transport = url.protocol === 'http:' ? http : https;
        const start = (): void => {
          if (settled || options.signal?.aborted || remaining() <= 0) return;
          const limit = Math.min(remaining(), payloadLimit);
          request = transport.request(
            url,
            {
              method: 'POST',
              agent: false,
              headers: { ...payload.headers, 'Content-Length': data.length, Connection: 'close' },
            },
            (response): void => {
              const chunks: Buffer[] = [];
              let bytes = 0;
              response.on('data', (chunk: Buffer): void => {
                bytes += chunk.length;
                if (bytes > 65536) entry.abort();
                else chunks.push(chunk);
              });
              response.on('end', (): void =>
                finish(
                  response.statusCode ?? 0,
                  responseHeaders(response.headers),
                  Buffer.concat(chunks).toString('utf8')
                )
              );
              response.on('error', (): void => finish(0));
              response.on('aborted', (): void => finish(0));
            }
          );
          requests++;
          attempted = true;
          request.on('error', (): void => finish(0));
          timer = setTimeout((): void => entry.abort(), limit);
          timer.unref();
          request.end(data);
        };
        if (options.sendGate) {
          if (!(await options.sendGate(start))) finish(0);
        } else start();
        if (!attempted && !settled) finish(0);
      } catch {
        finish(0);
      }
    })();
  }

  function abort(): void {
    for (const entry of [...inFlight]) entry.abort();
  }

  async function drainUntil(end: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    if (inFlight.size > 0) {
      await Promise.race([
        Promise.all([...inFlight].map((entry: InFlight) => entry.done)),
        new Promise<void>((resolve): void => {
          timer = setTimeout(resolve, Math.max(0, end - performance.now()));
          timer.unref();
        }),
      ]);
      clearTimeout(timer);
    }
    abort();
  }

  return {
    override: { sendPOST },
    get requests(): number {
      return requests;
    },
    get inFlight(): number {
      return inFlight.size;
    },
    get results(): readonly TransportReceipt[] {
      return [...results];
    },
    get deadline(): number | undefined {
      return deadline;
    },
    setDeadline(value: number): void {
      deadline = Math.min(deadline ?? value, value);
    },
    setEnvelope(endpointUrl: string, key: string, complete: boolean): void {
      const endpoint = new URL(endpointUrl);
      if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !key) {
        throw new Error('Invalid telemetry destination.');
      }
      envelope = { endpoint, key, complete };
    },
    async drain(end: number): Promise<void> {
      await drainUntil(performance.now() + Math.max(0, end - Date.now()));
    },
    drainUntil,
    abort,
  };
}

interface CoreExports {
  AppInsightsExtCore?: typeof AppInsightsExtCore;
  default?: { AppInsightsExtCore?: typeof AppInsightsExtCore };
}

interface PostExports {
  PostChannel?: typeof PostChannel;
  default?: { PostChannel?: typeof PostChannel };
}

export interface SdkOptions {
  endpointUrl: string;
  instrumentationKey: string;
  sender: NativeSender;
  timeoutMs?: number;
  completeEnvelope?: boolean;
}

export interface SdkClient {
  coreName: string;
  track(data: Partial<EventData>, recorded?: Date): void;
  trackEvent(event: RecordedEvent): void;
  flushBatched(): void;
  flushSync(): void;
  shutdown(budgetMs?: number): Promise<void>;
  shutdownUntil(deadline: number): Promise<void>;
}

const unrefTimeout: typeof setTimeout = new Proxy(setTimeout, {
  apply(target: typeof setTimeout, receiver: unknown, args: unknown[]): NodeJS.Timeout {
    const timer: NodeJS.Timeout = Reflect.apply(target, receiver, args);
    timer.unref();
    return timer;
  },
});

export async function createTelemetryClient(options: SdkOptions): Promise<SdkClient> {
  options.sender.setEnvelope(
    options.endpointUrl,
    options.instrumentationKey,
    options.completeEnvelope ?? false
  );
  const coreModule: CoreExports = await import('@microsoft/applicationinsights-core-js');
  const postModule: PostExports = await import('@microsoft/1ds-post-js');
  const Core = coreModule.AppInsightsExtCore ?? coreModule.default?.AppInsightsExtCore;
  const Channel = postModule.PostChannel ?? postModule.default?.PostChannel;
  if (!Core || !Channel) throw new Error('The telemetry SDK is unavailable.');
  const core = new Core();
  const channel = new Channel();
  const channelConfig: IChannelConfiguration = {
    alwaysUseXhrOverride: true,
    httpXHROverride: options.sender.override,
    xhrTimeout: Math.min(1000, options.timeoutMs ?? 1000),
    maxEventRetryAttempts: 0,
    maxUnloadEventRetryAttempts: 1,
    ignoreMc1Ms0CookieProcessing: true,
    enableCompoundKey: false,
    useSendBeacon: false,
    disableFetchKeepAlive: true,
    disableEventTimings: true,
    setTimeoutOverride: unrefTimeout,
    clearTimeoutOverride: clearTimeout,
  };
  const config: IExtendedConfiguration = {
    instrumentationKey: options.instrumentationKey,
    endpointUrl: options.endpointUrl,
    disableCookiesUsage: true,
    cookieCfg: { enabled: false },
    disableDbgExt: true,
    disableInstrumentationKeyValidation: true,
    loggingLevelConsole: 0,
    loggingLevelTelemetry: 0,
    disableEventTimings: true,
    enableCompoundKey: false,
    channels: [[channel]],
    extensionConfig: { [channel.identifier]: channelConfig },
  };
  core.initialize(config, []);

  async function shutdownUntil(deadline: number): Promise<void> {
    options.sender.setDeadline(deadline);
    try {
      channel.flush(false);
    } catch {
      /* Fail open. */
    }
    await options.sender.drainUntil(deadline);
    try {
      core.unload(false);
    } catch {
      /* Fail open. */
    }
    await options.sender.drainUntil(deadline);
  }

  return {
    coreName: '@microsoft/applicationinsights-core-js (AppInsightsExtCore)',
    track(data: Partial<EventData>, recorded: Date = new Date()): void {
      core.track({
        name: EVENT_NAME,
        time: recorded.toISOString(),
        data: { ...data },
        ext: { web: { consentDetails: DATA_SHARING_OPT_OUT } },
      });
    },
    trackEvent(event: RecordedEvent): void {
      if (isRecordedEvent(event)) core.track(structuredClone(event));
    },
    flushBatched(): void {
      channel.flush(true);
    },
    flushSync(): void {
      channel.flush(false);
    },
    shutdownUntil,
    async shutdown(budgetMs = 1000): Promise<void> {
      const deadline = Math.min(
        performance.now() + Math.max(0, Math.min(1000, budgetMs)),
        options.sender.deadline ?? Number.POSITIVE_INFINITY
      );
      const guard = setTimeout(
        (): void => options.sender.abort(),
        Math.max(0, deadline - performance.now())
      );
      try {
        await shutdownUntil(deadline);
      } finally {
        clearTimeout(guard);
      }
    },
  };
}
