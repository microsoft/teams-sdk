import {
  DATA_SHARING_OPT_OUT,
  EVENT_DATA_KEYS,
  EVENT_NAME,
  ZERO_ID,
  isRecordedEvent,
  type EventData,
  type EventExtensions,
  type RecordedEvent,
  type TelemetryMarker,
} from './contract.js';
import { isUtc } from './state.js';

export const PREVIEW_KEY =
  '00000000000000000000000000000000-00000000-0000-0000-0000-000000000000-0000';
export const SDK_VERSION = '1DS-Web-JS-4.4.6';
const PLUGIN_VERSION = 'PostChannel=4.4.6';

interface NumericFields {
  durationMs?: { t: 6 };
  sequence?: { t: 6 };
}

interface WireExtensions extends EventExtensions {
  sdk: { ver: typeof SDK_VERSION };
  metadata?: { f: NumericFields };
}

interface BaseData {
  properties: { version: typeof PLUGIN_VERSION };
}

interface WireData extends EventData {
  baseData: BaseData;
}

interface WireRecord {
  name: typeof EVENT_NAME;
  time: string;
  ver: '4.0';
  iKey: string;
  ext: WireExtensions;
  data: WireData;
}

function wireKey(key: string): string {
  return `o:${key.substring(0, Math.max(0, key.indexOf('-')))}`;
}

function numericFields(data: Partial<EventData>): NumericFields {
  const fields: NumericFields = {};
  for (const key of Object.keys(data)) {
    if (key === 'durationMs' && data.durationMs !== undefined) fields.durationMs = { t: 6 };
    if (key === 'sequence' && data.sequence !== undefined) fields.sequence = { t: 6 };
  }
  return fields;
}

export function serializeWireEvent(event: RecordedEvent, key: string): string {
  if (!isRecordedEvent(event)) throw new Error('Invalid telemetry preview.');
  const fields = numericFields(event.data);
  const ext: WireExtensions = {
    ...structuredClone(event.ext),
    sdk: { ver: SDK_VERSION },
    ...(Object.keys(fields).length ? { metadata: { f: fields } } : {}),
  };
  const wire: WireRecord = {
    name: EVENT_NAME,
    time: event.time,
    ver: '4.0',
    iKey: wireKey(key),
    ext,
    data: {
      baseData: { properties: { version: PLUGIN_VERSION } },
      ...event.data,
    },
  };
  return JSON.stringify(wire);
}

export function previewWireEvent(event: RecordedEvent, sequence: number): string {
  const preview = structuredClone(event);
  for (const key of [
    'invocationId',
    'correlationId',
    'installationId',
    'appId',
    'attemptId',
    'teamsAppId',
    'UserInfo.TenantId',
  ] as const) {
    if (preview.data[key] !== undefined) preview.data[key] = ZERO_ID;
  }
  preview.data.installationId = ZERO_ID;
  preview.data.sequence = sequence;
  if (preview.ext.user) preview.ext.user.localId = `a:${ZERO_ID}`;
  return serializeWireEvent(preview, PREVIEW_KEY);
}

function onlyKeys(value: object, keys: readonly string[]): boolean {
  return Object.keys(value).every((key: string) => keys.includes(key));
}

function operation(marker: TelemetryMarker): boolean {
  return [
    'cli.first_use',
    'project.create',
    'auth.login',
    'app.register',
    'app.configure',
  ].includes(marker);
}

function validWireEvent(value: unknown, key: string, complete: boolean): boolean {
  if (
    !value ||
    typeof value !== 'object' ||
    !onlyKeys(value, ['name', 'time', 'ver', 'iKey', 'ext', 'data'])
  )
    return false;
  const wire = value as Partial<WireRecord>;
  if (
    wire.name !== EVENT_NAME ||
    wire.ver !== '4.0' ||
    !isUtc(wire.time) ||
    wire.iKey !== wireKey(key) ||
    !wire.ext ||
    typeof wire.ext !== 'object' ||
    !onlyKeys(wire.ext, ['web', 'user', 'sdk', 'metadata']) ||
    !wire.ext.sdk ||
    typeof wire.ext.sdk !== 'object' ||
    !onlyKeys(wire.ext.sdk, ['ver']) ||
    wire.ext.sdk.ver !== SDK_VERSION ||
    !wire.data ||
    typeof wire.data !== 'object' ||
    Object.keys(wire.data).some((name: string) => name !== 'baseData' && !EVENT_DATA_KEYS.has(name))
  )
    return false;
  const { baseData, ...remaining } = wire.data;
  const provided: Partial<EventData> = remaining;
  if (
    !baseData ||
    typeof baseData !== 'object' ||
    !onlyKeys(baseData, ['properties']) ||
    !baseData.properties ||
    typeof baseData.properties !== 'object' ||
    !onlyKeys(baseData.properties, ['version']) ||
    baseData.properties.version !== PLUGIN_VERSION ||
    !provided.telemetryMarker
  )
    return false;
  const fields = numericFields(provided);
  const metadata = wire.ext.metadata;
  if (Object.keys(fields).length) {
    if (
      !metadata ||
      typeof metadata !== 'object' ||
      !onlyKeys(metadata, ['f']) ||
      JSON.stringify(metadata.f) !== JSON.stringify(fields)
    )
      return false;
  } else if (metadata !== undefined) return false;
  const { sdk: _sdk, metadata: _metadata, ...extensions } = wire.ext;
  const marker = provided.telemetryMarker;
  let data: Partial<EventData> = provided;
  if (!complete) {
    data = {
      Environment: 'int',
      'AppInfo.Host': 'cli',
      invocationId: ZERO_ID,
      cliVersion: '0.0.0',
      os: process.platform,
      nodeVersion: process.version,
      ...provided,
    };
    const link = marker === 'app.register' && data.source === 'link';
    if (operation(marker) && !link) {
      data.correlationId ??= ZERO_ID;
      data.result ??= 'started';
      if (data.result !== 'started') data.durationMs ??= 0;
      if (data.result === 'failed') data.errorCode ??= 'UNKNOWN';
    }
    if (marker === 'app.install_link_open') data.result ??= 'succeeded';
  }
  return (
    (!complete || (data.sequence !== undefined && data.installationId !== undefined)) &&
    extensions.web?.consentDetails === DATA_SHARING_OPT_OUT &&
    isRecordedEvent({ name: wire.name, time: wire.time, data, ext: extensions })
  );
}

export function wireBodyIsValid(body: string, key: string, complete = true): boolean {
  try {
    const lines = body.split('\n').filter((line: string) => line.trim().length > 0);
    if (lines.length === 0 || lines.length > 100 || Buffer.byteLength(body) > 256000) return false;
    const sequences = new Set<number>();
    for (const line of lines) {
      const value: unknown = JSON.parse(line);
      if (!validWireEvent(value, key, complete)) return false;
      const wire = value as WireRecord;
      if (wire.data.sequence !== undefined) {
        if (sequences.has(wire.data.sequence)) return false;
        sequences.add(wire.data.sequence);
      }
    }
    return true;
  } catch {
    return false;
  }
}
