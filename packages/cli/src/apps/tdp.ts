import type { AadApp } from './graph.js';
import { apiFetch } from '../utils/http.js';
import { invalidateAppDetails } from './app-details-cache.js';
import { getCachedBot, setCachedBot, invalidateBot, type BotResource } from './bot-cache.js';
import { TDP_V2_BASE_URL, DEV_INT_TDP_V2_BASE_URL } from '../utils/tdp-host.js';
import { CliError, formatHttpError } from '../utils/errors.js';

export type SignInAudience = 'AzureADMyOrg' | 'AzureADMultipleOrgs';

export interface CreateAadAppViaTdpOptions {
  serviceManagementReference: string | undefined;
  signInAudience: SignInAudience;
}

interface CreateAadApplicationRequest {
  displayName: string;
  signInAudience: SignInAudience;
}

interface CreateMicrosoftTenantBotApplicationRequest {
  displayName: string;
  serviceManagementReference: string;
}

export function validateAadAppCreationOptions(options: CreateAadAppViaTdpOptions): void {
  if (options.serviceManagementReference && options.signInAudience !== 'AzureADMyOrg') {
    throw new CliError('VALIDATION_CONFLICT',
      '--service-management-reference requires --sign-in-audience myOrg.');
  }
}

/**
 * Create an Entra app through TDP's ordinary or Microsoft-tenant creation route.
 * The server handles caller ownership and service-principal creation.
 */
export async function createAadAppViaTdp(
  token: string,
  displayName: string,
  options: CreateAadAppViaTdpOptions
): Promise<AadApp> {
  validateAadAppCreationOptions(options);
  const path = options.serviceManagementReference
    ? 'v1.0/aadapplications/microsoftTenantBots'
    : 'v1.0/aadapplications';
  const request: CreateAadApplicationRequest | CreateMicrosoftTenantBotApplicationRequest =
    options.serviceManagementReference
      ? { displayName, serviceManagementReference: options.serviceManagementReference }
      : { displayName, signInAudience: options.signInAudience };
  const response = await apiFetch(`${TDP_V2_BASE_URL}/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(request),
    redirect: 'manual',
  });

  const app = await readTdpJson(response, 'create AAD app');
  if (!app || typeof app !== 'object'
    || !('id' in app) || typeof app.id !== 'string' || !app.id.trim()
    || !('appId' in app) || typeof app.appId !== 'string' || !app.appId.trim()
    || !('displayName' in app) || typeof app.displayName !== 'string') {
    throw new CliError('API_ERROR', 'Invalid AAD application response after creation.',
      undefined, response.status);
  }
  return { id: app.id, appId: app.appId, displayName: app.displayName };
}

export interface ImportedApp {
  teamsAppId: string;
}

export interface BotRegistration {
  botId: string;
  name: string;
}

export interface RegisterBotOptions {
  botId: string;
  name: string;
  endpoint: string;
  description?: string;
  callingEndpoint?: string;
  configuredChannels?: string[];
}

const botRegistrationsUrl = `${TDP_V2_BASE_URL}/v1.0/botregistrations`;

async function ensureTdpResponse(response: Response, action: string): Promise<void> {
  if (!response.ok) {
    throw new CliError('API_ERROR', await formatHttpError(response, action),
      undefined, response.status);
  }
}

async function readTdpJson(response: Response, action: string): Promise<unknown> {
  await ensureTdpResponse(response, action);
  try {
    return await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new CliError('API_ERROR', `Invalid JSON response after attempting to ${action}.`,
      undefined, response.status);
  }
}

function isBotDetails(body: unknown): body is BotDetails {
  return body !== null && typeof body === 'object'
    && 'botId' in body && typeof body.botId === 'string' && body.botId.trim().length > 0
    && 'name' in body && typeof body.name === 'string'
    && 'messagingEndpoint' in body && typeof body.messagingEndpoint === 'string'
    && 'callingEndpoint' in body && (body.callingEndpoint === null || typeof body.callingEndpoint === 'string')
    && 'description' in body && typeof body.description === 'string'
    && 'configuredChannels' in body && Array.isArray(body.configuredChannels)
    && body.configuredChannels.every((channel: unknown) => typeof channel === 'string')
    && (!('isSingleTenant' in body) || typeof body.isSingleTenant === 'boolean')
    && (!('iconUrl' in body) || typeof body.iconUrl === 'string');
}

async function readBotDetails(response: Response, botId: string, action: string): Promise<BotDetails> {
  const body = await readTdpJson(response, action);
  if (!isBotDetails(body) || body.botId.toLowerCase() !== botId.toLowerCase()) {
    throw new CliError('API_ERROR', `Invalid bot registration response after attempting to ${action}.`,
      undefined, response.status);
  }
  return body;
}

export async function importAppPackage(token: string, zipBuffer: Buffer): Promise<ImportedApp> {
  const form = new FormData();
  form.append('AppPackageZip', new Blob([new Uint8Array(zipBuffer)], { type: 'application/zip' }), 'app.zip');
  const response = await apiFetch(`${TDP_V2_BASE_URL}/v1.0/apps/apppackage`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
    redirect: 'manual',
  });
  if (!response.ok) {
    throw new CliError('API_ERROR', await formatHttpError(response, 'import app package'), undefined, response.status);
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new CliError('API_ERROR', 'Invalid JSON response after package import.', undefined, response.status);
  }
  if (!body || typeof body !== 'object' || !('appId' in body)
    || typeof body.appId !== 'string' || !body.appId.trim()) {
    throw new CliError('API_ERROR', 'Invalid app ID response after package import.', undefined, response.status);
  }
  invalidateAppDetails(body.appId);
  return { teamsAppId: body.appId };
}

export async function registerBot(
  token: string,
  options: RegisterBotOptions
): Promise<BotRegistration> {
  const response = await apiFetch(botRegistrationsUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      botId: options.botId,
      name: options.name,
      description: options.description ?? '',
      messagingEndpoint: options.endpoint,
      callingEndpoint: options.callingEndpoint ?? '',
      configuredChannels: options.configuredChannels ?? ['msteams'],
      isSingleTenant: true,
    }),
  });

  const registered = await readBotDetails(response, options.botId, 'register bot');
  invalidateBot(options.botId);
  return registered;
}

export interface BotDetails {
  botId: string;
  name: string;
  messagingEndpoint: string;
  callingEndpoint: string | null;
  description: string;
  configuredChannels: string[];
  isSingleTenant?: boolean;
  iconUrl?: string;
}

/**
 * Read `GET /v1.0/botregistrations/{botId}` once and classify the outcome:
 * 200 → Teams-managed (with full details), 404 → Azure. The result is cached so
 * that `fetchBot` and `getBotLocation` share a single network round-trip.
 *
 * Only the two meaningful outcomes (200/404) are cached; other statuses throw
 * uncached so transient failures still retry.
 */
export async function readBotResource(token: string, botId: string): Promise<BotResource> {
  const cached = getCachedBot(botId);
  if (cached) return cached;

  const response = await apiFetch(`${botRegistrationsUrl}/${encodeURIComponent(botId)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (response.status === 404) {
    const resource: BotResource = { status: 'azure' };
    setCachedBot(botId, resource);
    return resource;
  }

  const bot = await readBotDetails(response, botId, 'read bot registration');
  const resource: BotResource = { status: 'tm', bot };
  setCachedBot(botId, resource);
  return resource;
}

export async function fetchBot(token: string, botId: string): Promise<BotDetails> {
  const resource = await readBotResource(token, botId);
  if (resource.status === 'azure') {
    // No Teams-managed registration exists for this bot (it lives in Azure).
    throw new CliError('NOT_FOUND_BOT', 'Failed to fetch bot: 404 Not Found', undefined, 404);
  }
  return resource.bot;
}

export async function deleteBot(token: string, botId: string): Promise<void> {
  const response = await apiFetch(`${botRegistrationsUrl}/${encodeURIComponent(botId)}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });

  await ensureTdpResponse(response, 'delete bot');
  invalidateBot(botId);
}

export interface MeetingSubscription {
  id: string;
  eventTypes: string[];
}

export async function fetchMeetingSubscription(
  token: string,
  botId: string
): Promise<MeetingSubscription | null> {
  const response = await apiFetch(`${botRegistrationsUrl}/${encodeURIComponent(botId)}/meetings/subscription`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (response.status === 404) return null;
  const body = await readTdpJson(response, 'fetch meeting subscription');
  if (!body || typeof body !== 'object'
    || !('id' in body) || typeof body.id !== 'string'
    || !('eventTypes' in body) || !Array.isArray(body.eventTypes)
    || !body.eventTypes.every((eventType: unknown) => typeof eventType === 'string')) {
    throw new CliError('API_ERROR', 'Invalid meeting subscription response.', undefined, response.status);
  }
  return { id: body.id, eventTypes: body.eventTypes };
}

export async function setMeetingSubscription(
  token: string,
  botId: string,
  eventTypes: string[]
): Promise<void> {
  const response = await apiFetch(`${botRegistrationsUrl}/${encodeURIComponent(botId)}/meetings/subscription`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(eventTypes),
  });

  await ensureTdpResponse(response, 'set meeting subscription');
}

export async function updateBot(token: string, bot: BotDetails): Promise<void> {
  const response = await apiFetch(`${botRegistrationsUrl}/${encodeURIComponent(bot.botId)}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(bot),
  });

  const saved = await readBotDetails(response, bot.botId, 'update bot');
  setCachedBot(bot.botId, { status: 'tm', bot: saved });
}

function agentBlueprintBackendConfigurationUrl(agentBlueprintId: string): string {
  const base = process.env.TEAMS_AU_DEV === '1' ? DEV_INT_TDP_V2_BASE_URL : TDP_V2_BASE_URL;
  return `${base}/v1.0/agentblueprints/${encodeURIComponent(agentBlueprintId)}/backendConfiguration`;
}

/**
 * Register (or overwrite) the messaging endpoint for an agent blueprint via
 * TDP's own `backendConfiguration` API -- the same call the Teams Developer
 * Portal UI makes when switching a blueprint's config to "API based". This
 * call is a full replace: calling it again with a new URL simply overwrites
 * the previous callback, no prior clear needed.
 */
export async function setAgentBlueprintBackendConfiguration(
  token: string,
  agentBlueprintId: string,
  callbackUri: string
): Promise<void> {
  const response = await apiFetch(agentBlueprintBackendConfigurationUrl(agentBlueprintId), {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ type: 'apiBased', apiBased: { callbackUri }, botBased: null }),
  });

  if (!response.ok) {
    throw new Error(await formatHttpError(response, 'set agent blueprint backend configuration'));
  }
}

/**
 * Clear the backend configuration for an agent blueprint. 404s are
 * swallowed (already cleared/never registered).
 */
export async function clearAgentBlueprintBackendConfiguration(
  token: string,
  agentBlueprintId: string
): Promise<void> {
  const response = await apiFetch(agentBlueprintBackendConfigurationUrl(agentBlueprintId), {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ type: 'none', apiBased: null, botBased: null }),
  });

  if (!response.ok && response.status !== 404) {
    throw new Error(await formatHttpError(response, 'clear agent blueprint backend configuration'));
  }
}
