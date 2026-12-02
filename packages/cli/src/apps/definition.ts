import type { UpdateAppDetailsResult } from './api.js';
import { syncBotStaticTabs, type BotScope } from './manifest.js';
import { toAppDetails } from './orbit-api.js';
import type { OrbitAppUpdateResult, OrbitManifestUpdates } from './orbit-types.js';
import type { AppDetails } from './types.js';

export type AppDefinitionFields = Partial<Pick<AppDetails,
  'shortName' | 'longName' | 'shortDescription' | 'longDescription' | 'version'
  | 'developerName' | 'websiteUrl' | 'privacyUrl' | 'termsOfUseUrl'
  | 'webApplicationInfoId' | 'webApplicationInfoResource'
>>;

export function buildDefinitionUpdates(fields: AppDefinitionFields): OrbitManifestUpdates {
  const updates: OrbitManifestUpdates = {};
  if (fields.shortName !== undefined || fields.longName !== undefined) {
    updates.name = {
      ...(fields.shortName !== undefined ? { short: fields.shortName } : {}),
      ...(fields.longName !== undefined ? { full: fields.longName } : {}),
    };
  }
  if (fields.shortDescription !== undefined || fields.longDescription !== undefined) {
    updates.description = {
      ...(fields.shortDescription !== undefined ? { short: fields.shortDescription } : {}),
      ...(fields.longDescription !== undefined ? { full: fields.longDescription } : {}),
    };
  }
  if (fields.developerName !== undefined || fields.websiteUrl !== undefined
    || fields.privacyUrl !== undefined || fields.termsOfUseUrl !== undefined) {
    updates.developer = {
      ...(fields.developerName !== undefined ? { name: fields.developerName } : {}),
      ...(fields.websiteUrl !== undefined ? { websiteUrl: fields.websiteUrl } : {}),
      ...(fields.privacyUrl !== undefined ? { privacyUrl: fields.privacyUrl } : {}),
      ...(fields.termsOfUseUrl !== undefined ? { termsOfUseUrl: fields.termsOfUseUrl } : {}),
    };
  }
  if (fields.version !== undefined) updates.version = fields.version;
  if (fields.webApplicationInfoId !== undefined || fields.webApplicationInfoResource !== undefined) {
    updates.webApplicationInfo = {
      ...(fields.webApplicationInfoId !== undefined ? { id: fields.webApplicationInfoId } : {}),
      ...(fields.webApplicationInfoResource !== undefined ? { resource: fields.webApplicationInfoResource } : {}),
    };
  }
  return updates;
}

export function buildDefinitionScopeUpdates<
  TBot extends { botId: string; scopes?: string[] | null },
  TTab extends { entityId: string },
>(
  manifest: { bots?: readonly TBot[] | null; staticTabs?: readonly TTab[] | null },
  requestedScopes: BotScope[]
): {
  bots?: TBot[];
  staticTabs?: Array<TTab | { entityId: string; scopes: string[] }>;
  copilotAgents?: { customEngineAgents: Array<{ type: string; id: string }> };
} {
  const bot = manifest.bots?.[0];
  if (!bot || !requestedScopes.length) return {};
  const scopes: BotScope[] = requestedScopes.includes('copilot') && !requestedScopes.includes('personal')
    ? ['personal', ...requestedScopes] : [...requestedScopes];
  const tabs = syncBotStaticTabs(manifest.staticTabs, scopes);
  return {
    bots: manifest.bots?.map((entry, index) => index === 0 ? { ...entry, scopes } : entry),
    ...(manifest.staticTabs || tabs.length ? { staticTabs: tabs } : {}),
    copilotAgents: scopes.includes('copilot')
      ? { customEngineAgents: [{ type: 'bot', id: bot.botId }] }
      : undefined,
  };
}

export function toDefinitionResult(result: OrbitAppUpdateResult): UpdateAppDetailsResult {
  return {
    ...toAppDetails(result.app),
    versionBumped: result.versionBumped,
    ...(result.previousVersion !== undefined ? { previousVersion: result.previousVersion } : {}),
  };
}
