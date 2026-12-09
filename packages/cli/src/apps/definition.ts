import { toAppDetails, type UpdateAppDetailsResult } from './api.js';
import { syncBotStaticTabs, type BotScope } from './manifest.js';
import { CliError } from '../utils/errors.js';
import type { AppDefinitionUpdateResult, AppDetails, ManifestCopilotAgents, ManifestUpdates } from './types.js';

export type AppDefinitionFields = Partial<Pick<AppDetails,
  'shortName' | 'longName' | 'shortDescription' | 'longDescription' | 'version'
  | 'developerName' | 'websiteUrl' | 'privacyUrl' | 'termsOfUseUrl'
  | 'webApplicationInfoId' | 'webApplicationInfoResource'
>>;

export function buildDefinitionUpdates(fields: AppDefinitionFields): ManifestUpdates {
  const updates: ManifestUpdates = {};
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
  manifest: {
    bots?: readonly TBot[] | null;
    staticTabs?: readonly TTab[] | null;
    copilotAgents?: ManifestCopilotAgents | null;
  },
  requestedScopes: BotScope[]
): {
  bots?: TBot[];
  staticTabs?: Array<TTab | { entityId: string; scopes: string[] }>;
  copilotAgents?: ManifestCopilotAgents;
} {
  const bot = manifest.bots?.[0];
  if (!bot || !requestedScopes.length) return {};
  const scopes: BotScope[] = requestedScopes.includes('copilot') && !requestedScopes.includes('personal')
    ? ['personal', ...requestedScopes] : [...requestedScopes];
  const tabs = syncBotStaticTabs(manifest.staticTabs, scopes);
  const agentUpdates: { copilotAgents?: ManifestCopilotAgents } = {};
  const agents = manifest.copilotAgents;
  const customAgents = agents?.customEngineAgents ?? [];
  const isSelectedBot = (agent: typeof customAgents[number]): boolean =>
    agent.type === 'bot' && agent.id.toLowerCase() === bot.botId.toLowerCase();
  if (scopes.includes('copilot')) {
    if (!customAgents.some(isSelectedBot)) {
      if (Array.isArray(agents?.declarativeAgents) && agents.declarativeAgents.length > 0) {
        throw new CliError('VALIDATION_CONFLICT',
          'Cannot enable Copilot scope for this bot because the app already contains a declarative agent. Keep the existing declarative agent and omit Copilot from this bot’s scopes, or use a separate Teams app for the custom-engine agent.');
      }
      agentUpdates.copilotAgents = {
        ...agents,
        customEngineAgents: [...customAgents, { type: 'bot', id: bot.botId }],
      };
    }
  } else if (customAgents.some(isSelectedBot)) {
    const remaining = customAgents.filter(agent => !isSelectedBot(agent));
    const updatedAgents = { ...agents, customEngineAgents: remaining.length ? remaining : undefined };
    agentUpdates.copilotAgents = Object.values(updatedAgents).some(value => value != null)
      ? updatedAgents : undefined;
  }
  return {
    bots: manifest.bots?.map((entry, index) => index === 0 ? { ...entry, scopes } : entry),
    ...(manifest.staticTabs || tabs.length ? { staticTabs: tabs } : {}),
    ...agentUpdates,
  };
}

export function toDefinitionResult(result: AppDefinitionUpdateResult): UpdateAppDetailsResult {
  return {
    ...toAppDetails(result.app),
    versionBumped: result.versionBumped,
    ...(result.previousVersion !== undefined ? { previousVersion: result.previousVersion } : {}),
  };
}
