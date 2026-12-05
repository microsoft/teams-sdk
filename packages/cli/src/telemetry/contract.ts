import type { ErrorCode } from '../utils/errors.js';

export const EVENT_NAME = 'TeamsSDKCLI';
export const ZERO_ID = '00000000-0000-0000-0000-000000000000';
export const DATA_SHARING_OPT_OUT = '{"GPC_DataSharingOptIn":false}';

export type TelemetryMarker =
  | 'cli.first_use'
  | 'cli.version_change'
  | 'project.create'
  | 'auth.login'
  | 'app.register'
  | 'app.configure'
  | 'app.install_link_open'
  | 'cli.summary';
export type Outcome = 'succeeded' | 'failed' | 'cancelled';
export type Result = 'started' | Outcome;
export type TelemetrySource = 'cached' | 'new' | 'link' | 'supplied_credentials';
export type AttemptOrigin = 'new_project' | 'existing_project' | 'boundary_change';
export type TelemetryErrorCode = ErrorCode | 'NETWORK' | 'FILESYSTEM' | 'USAGE' | `HTTP_${number}`;

export interface TelemetryAccount {
  localAccountId: string;
  tenantId: string;
}

export interface TelemetryFields {
  source?: TelemetrySource;
  result?: Result;
  durationMs?: number;
  errorCode?: TelemetryErrorCode;
  message?: string;
  correlationId?: string;
  appId?: string;
  attemptId?: string;
  attemptOrigin?: AttemptOrigin;
  teamsAppId?: string;
  previousVersion?: string;
  language?: string;
  template?: string;
}

export interface EventContext {
  invocationId: string;
  cliVersion: string;
  os: NodeJS.Platform;
  nodeVersion: string;
  environment: 'prod' | 'int';
  privacyApproved: boolean;
  account: TelemetryAccount | null;
}

export interface EventData extends TelemetryFields {
  telemetryMarker: TelemetryMarker;
  Environment: 'prod' | 'int';
  'AppInfo.Host': 'cli';
  'UserInfo.TenantId'?: string;
  invocationId: string;
  installationId?: string;
  sequence?: number;
  cliVersion: string;
  os: NodeJS.Platform;
  nodeVersion: string;
}

export interface EventExtensions {
  web: { consentDetails: typeof DATA_SHARING_OPT_OUT };
  user?: { localId: string };
}

export interface RecordedEvent {
  name: typeof EVENT_NAME;
  time: string;
  data: EventData;
  ext: EventExtensions;
}

const CLI_ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'AUTH_REQUIRED',
  'AUTH_TOKEN_FAILED',
  'VALIDATION_CONFLICT',
  'VALIDATION_MISSING',
  'VALIDATION_FORMAT',
  'VALIDATION_SCHEMA',
  'INVALID_ICON',
  'TENANT_MISMATCH',
  'NOT_FOUND_BOT',
  'NOT_FOUND_AAD',
  'NOT_FOUND_AZURE_BOT',
  'NOT_FOUND_APP',
  'NOT_FOUND_RESOURCE_GROUP',
  'API_ERROR',
  'API_ARM_ERROR',
  'PERMISSION_AZURE_REQUIRED',
  'TOOL_AZ_NOT_INSTALLED',
  'TOOL_AZ_NOT_LOGGED_IN',
  'AGENT_NAME_REQUIRED',
  'AGENT_BLUEPRINT_ID_REQUIRED',
  'AGENT_BLUEPRINT_FAILED',
  'AGENT_BLUEPRINT_NOT_FOUND',
  'AGENT_CONFIG_NOT_FOUND',
  'AGENT_CONFIG_EXISTS',
  'AGENT_CONFIG_CONFLICT',
  'AGENT_CONFIG_WRITE_FAILED',
  'AGENT_CWD_NOT_WRITABLE',
  'AGENT_ENDPOINT_INVALID',
  'AGENT_ENDPOINT_REQUIRED',
  'AGENT_ENDPOINT_UPDATE_FAILED',
  'AGENT_BLUEPRINT_DELETE_FAILED',
  'AGENT_SECRET_NOT_FOUND',
  'AGENT_IDENTITY_FAILED',
  'AGENT_IDENTITY_USER_FAILED',
  'AGENT_IDENTITY_USER_NOT_FOUND',
  'AGENT_IDENTITY_USER_AMBIGUOUS',
  'AGENT_IDENTITY_USER_DELETE_FAILED',
  'AGENT_ENDPOINT_NOT_SET',
  'AGENT_LICENSE_NOT_FOUND',
  'AGENT_LICENSE_ASSIGN_FAILED',
  'AGENT_BLUEPRINT_PERMISSIONS_FAILED',
  'AGENT_IDENTITY_PERMISSIONS_FAILED',
  'DEVTUNNEL_NOT_INSTALLED',
  'DEVTUNNEL_CREATE_FAILED',
  'DEVTUNNEL_HOST_FAILED',
  'UNKNOWN',
]);
const NETWORK_CODES = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'ETIMEDOUT',
  'EAI_AGAIN',
]);
const FILESYSTEM_CODES = new Set([
  'EACCES',
  'EBUSY',
  'EEXIST',
  'EIO',
  'ENOENT',
  'ENOSPC',
  'EPERM',
  'EROFS',
]);
const FIXED_MESSAGES = new Set(['Command started', 'Command finished']);
const SOURCES = new Set<TelemetrySource>(['cached', 'new', 'link', 'supplied_credentials']);
const LANGUAGES = new Set(['typescript', 'python', 'csharp', 'custom']);
const TEMPLATES = new Set(['echo', 'graph', 'tab', 'custom']);
const ORIGINS = new Set<AttemptOrigin>(['new_project', 'existing_project', 'boundary_change']);
const OPERATIONS = new Set<TelemetryMarker>([
  'cli.first_use',
  'project.create',
  'auth.login',
  'app.register',
  'app.configure',
]);
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

export const EVENT_DATA_KEYS: ReadonlySet<string> = new Set([
  'telemetryMarker',
  'source',
  'result',
  'durationMs',
  'errorCode',
  'message',
  'correlationId',
  'appId',
  'Environment',
  'AppInfo.Host',
  'UserInfo.TenantId',
  'installationId',
  'invocationId',
  'attemptId',
  'attemptOrigin',
  'teamsAppId',
  'sequence',
  'cliVersion',
  'os',
  'nodeVersion',
  'previousVersion',
  'language',
  'template',
]);

export function isGuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

export function isVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100 && VERSION_PATTERN.test(value);
}

export function isResult(value: unknown): value is Result {
  return (
    value === 'started' || value === 'succeeded' || value === 'failed' || value === 'cancelled'
  );
}

export function isTelemetryErrorCode(value: unknown): value is TelemetryErrorCode {
  return (
    typeof value === 'string' &&
    (CLI_ERROR_CODES.has(value) ||
      value === 'NETWORK' ||
      value === 'FILESYSTEM' ||
      value === 'USAGE' ||
      /^HTTP_[1-5]\d{2}$/.test(value))
  );
}

export function errorCategory(error: unknown): TelemetryErrorCode {
  if (!(error instanceof Error)) return 'UNKNOWN';
  if ('code' in error && typeof error.code === 'string') {
    if (isTelemetryErrorCode(error.code)) return error.code;
    if (error.code.startsWith('commander.')) return 'USAGE';
    if (NETWORK_CODES.has(error.code)) return 'NETWORK';
    if (FILESYSTEM_CODES.has(error.code)) return 'FILESYSTEM';
  }
  const status =
    'statusCode' in error ? error.statusCode : 'status' in error ? error.status : undefined;
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
    return `HTTP_${status}`;
  }
  return 'UNKNOWN';
}

export function scrubMessage(message: string): string {
  return message
    .replace(/\/subscriptions\/[^\s"'<>]+/gi, '[resource]')
    .replace(/\/(?:botframework|bots|botServices)\/[^\s"'<>]+/gi, '[bot]')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[guid]');
}

export function identityIsValid(event: RecordedEvent): boolean {
  const tenant = event.data['UserInfo.TenantId'];
  const user = event.ext.user?.localId;
  if (
    event.data.telemetryMarker === 'cli.summary' &&
    (tenant !== undefined || user !== undefined)
  ) {
    return false;
  }
  return (
    (tenant === undefined || isGuid(tenant)) &&
    (user === undefined || (user.startsWith('a:') && isGuid(user.slice(2))))
  );
}

export function createEvent(
  marker: TelemetryMarker,
  fields: TelemetryFields,
  context: EventContext,
  recorded: Date = new Date()
): RecordedEvent | undefined {
  if (
    marker === 'cli.summary' ||
    !isGuid(context.invocationId) ||
    !isVersion(context.cliVersion) ||
    !isVersion(context.nodeVersion.replace(/^v/, '')) ||
    !Number.isFinite(recorded.getTime())
  )
    return undefined;
  const link = marker === 'app.register' && fields.source === 'link';
  if (OPERATIONS.has(marker) && !link) {
    if (!isResult(fields.result) || !isGuid(fields.correlationId)) return undefined;
    if (
      fields.result !== 'started' &&
      (typeof fields.durationMs !== 'number' ||
        !Number.isFinite(fields.durationMs) ||
        fields.durationMs < 0 ||
        fields.durationMs > Number.MAX_SAFE_INTEGER)
    )
      return undefined;
  }
  if (
    marker === 'app.install_link_open' &&
    fields.result !== 'succeeded' &&
    fields.result !== 'failed'
  )
    return undefined;

  const data: EventData = {
    telemetryMarker: marker,
    Environment: context.environment,
    'AppInfo.Host': 'cli',
    invocationId: context.invocationId,
    cliVersion: context.cliVersion,
    os: context.os,
    nodeVersion: context.nodeVersion,
  };
  if (fields.source && SOURCES.has(fields.source)) data.source = fields.source;
  for (const key of ['correlationId', 'appId', 'attemptId', 'teamsAppId'] as const) {
    if (isGuid(fields[key])) data[key] = fields[key];
  }
  if (data.attemptId && fields.attemptOrigin && ORIGINS.has(fields.attemptOrigin)) {
    data.attemptOrigin = fields.attemptOrigin;
  }
  if (OPERATIONS.has(marker) && !link) {
    data.result = fields.result;
    if (fields.result !== 'started') data.durationMs = Math.round(fields.durationMs!);
    if (fields.result === 'failed') {
      data.errorCode = isTelemetryErrorCode(fields.errorCode) ? fields.errorCode : 'UNKNOWN';
    }
  } else if (marker === 'app.install_link_open') {
    data.result = fields.result;
    if (fields.result === 'failed') {
      data.errorCode = isTelemetryErrorCode(fields.errorCode) ? fields.errorCode : 'UNKNOWN';
    }
  }
  if (typeof fields.message === 'string' && FIXED_MESSAGES.has(fields.message)) {
    data.message = scrubMessage(fields.message);
  }
  if (marker === 'project.create') {
    if (typeof fields.language === 'string' && fields.language) {
      data.language = LANGUAGES.has(fields.language) ? fields.language : 'custom';
    }
    if (typeof fields.template === 'string' && fields.template) {
      data.template = TEMPLATES.has(fields.template) ? fields.template : 'custom';
    }
  }
  if (marker === 'cli.version_change' && isVersion(fields.previousVersion)) {
    data.previousVersion = fields.previousVersion;
  }
  const ext: EventExtensions = { web: { consentDetails: DATA_SHARING_OPT_OUT } };
  if (context.privacyApproved && context.account) {
    data['UserInfo.TenantId'] = context.account.tenantId;
    ext.user = { localId: `a:${context.account.localAccountId}` };
  }
  const event: RecordedEvent = { name: EVENT_NAME, time: recorded.toISOString(), data, ext };
  return identityIsValid(event) ? event : undefined;
}

export function isRecordedEvent(value: unknown): value is RecordedEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<RecordedEvent>;
  if (
    Object.keys(value).some((key: string) => !['name', 'time', 'data', 'ext'].includes(key)) ||
    event.name !== EVENT_NAME ||
    typeof event.time !== 'string' ||
    !Number.isFinite(Date.parse(event.time)) ||
    !event.data ||
    typeof event.data !== 'object' ||
    !event.ext ||
    typeof event.ext !== 'object'
  )
    return false;
  const data = event.data;
  if (
    Object.keys(data).some((key: string) => !EVENT_DATA_KEYS.has(key)) ||
    !isGuid(data.invocationId) ||
    !isVersion(data.cliVersion) ||
    typeof data.nodeVersion !== 'string' ||
    !isVersion(data.nodeVersion.replace(/^v/, '')) ||
    data['AppInfo.Host'] !== 'cli' ||
    !['prod', 'int'].includes(data.Environment) ||
    ![
      'win32',
      'darwin',
      'linux',
      'aix',
      'android',
      'freebsd',
      'openbsd',
      'netbsd',
      'sunos',
      'haiku',
      'cygwin',
    ].includes(data.os)
  ) {
    return false;
  }
  if (
    Object.keys(event.ext).some((key: string) => key !== 'web' && key !== 'user') ||
    event.ext.web?.consentDetails !== DATA_SHARING_OPT_OUT ||
    Object.keys(event.ext.web).some((key: string) => key !== 'consentDetails')
  )
    return false;
  if (
    event.ext.user &&
    (Object.keys(event.ext.user).some((key: string) => key !== 'localId') ||
      typeof event.ext.user.localId !== 'string')
  )
    return false;
  if (!identityIsValid(event as RecordedEvent)) return false;
  for (const key of [
    'correlationId',
    'appId',
    'attemptId',
    'installationId',
    'teamsAppId',
  ] as const) {
    if (data[key] !== undefined && !isGuid(data[key])) return false;
  }
  if (data.source !== undefined && !SOURCES.has(data.source)) return false;
  if (data.attemptOrigin !== undefined && (!data.attemptId || !ORIGINS.has(data.attemptOrigin)))
    return false;
  if (data.language !== undefined && !LANGUAGES.has(data.language)) return false;
  if (data.template !== undefined && !TEMPLATES.has(data.template)) return false;
  if (data.previousVersion !== undefined && !isVersion(data.previousVersion)) return false;
  if (data.message !== undefined && !FIXED_MESSAGES.has(data.message)) return false;
  if (data.errorCode !== undefined && !isTelemetryErrorCode(data.errorCode)) return false;
  if (data.sequence !== undefined && (!Number.isSafeInteger(data.sequence) || data.sequence < 1))
    return false;
  if (
    data.durationMs !== undefined &&
    (!Number.isSafeInteger(data.durationMs) || data.durationMs < 0)
  )
    return false;
  const link = data.telemetryMarker === 'app.register' && data.source === 'link';
  if (link)
    return (
      data.result === undefined && data.durationMs === undefined && data.errorCode === undefined
    );
  if (OPERATIONS.has(data.telemetryMarker)) {
    return (
      isResult(data.result) &&
      isGuid(data.correlationId) &&
      (data.result === 'started' ? data.durationMs === undefined : data.durationMs !== undefined) &&
      (data.result !== 'failed' || data.errorCode !== undefined)
    );
  }
  if (data.telemetryMarker === 'cli.version_change') {
    return (
      data.result === undefined && data.durationMs === undefined && data.errorCode === undefined
    );
  }
  return (
    data.telemetryMarker === 'app.install_link_open' &&
    (data.result === 'succeeded' || data.result === 'failed') &&
    data.durationMs === undefined
  );
}
