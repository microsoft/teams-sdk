import { input } from '@inquirer/prompts';
import { randomUUID } from 'node:crypto';
import pc from 'picocolors';
import { provisionAgentBot } from '../../../apps/agent-bot.js';
import {
  AGENT_GITIGNORE_ENTRIES,
  ensureGitignoreEntries,
  getGeneratedConfigPath,
  readBlueprintConfig,
  saveAgentBot,
  writeGeneratedConfig,
  type AgentBotRecord,
} from '../../../apps/agent-config.js';
import { getAgentIdentity } from '../../../apps/graph.js';
import { installLink, portalLink } from '../../../apps/links.js';
import { validateAppMetadataField } from '../../../apps/validation.js';
import { getTokenSilent, teamsDevPortalScopes } from '../../../auth/index.js';
import { getAzAccessToken, runAz } from '../../../utils/az.js';
import { resolveResourceGroup, resolveSubscription } from '../../../utils/az-prompts.js';
import { CliError } from '../../../utils/errors.js';
import { isInteractive } from '../../../utils/interactive.js';
import { outputJson } from '../../../utils/json-output.js';
import { logger } from '../../../utils/logger.js';
import { assertHttpsEndpoint, resolveAgentBlueprint } from '../blueprint/actions.js';
import { requireAgentAccount, withAgentSpinner } from '../shared.js';

export interface AgentBotCreateOptions {
  name?: string;
  endpoint?: string;
  subscription?: string;
  resourceGroup?: string;
  json?: boolean;
  cwd?: string;
}

export interface AgentBotCreateOutput {
  appName: string;
  agentBlueprintId: string;
  agentIdentityObjectId: string;
  botId: string;
  teamsAppId: string;
  endpoint: string;
  botLocation: 'azure';
  subscription: string;
  resourceGroup: string;
  installLink: string;
  portalLink: string;
  generatedConfigPath: string;
  needsRuntimeSetup: true;
}

export interface AgentBotAzureScope {
  subscription: string;
  resourceGroup: string;
}

export async function resolveAgentBotAzureScope(
  options: Pick<AgentBotCreateOptions, 'subscription' | 'resourceGroup'>,
  tenantId: string
): Promise<AgentBotAzureScope> {
  const subscription = await resolveSubscription(options.subscription?.trim());
  if (!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]*$/.test(subscription)) {
    throw new CliError('VALIDATION_FORMAT', 'Azure subscription must not contain shell metacharacters.');
  }
  const selectedAccount = await runAz<{ tenantId: string }>(['account', 'show', '--subscription', subscription]);
  if (selectedAccount?.tenantId?.toLowerCase() !== tenantId.toLowerCase()) {
    throw new CliError('TENANT_MISMATCH', 'The selected Azure subscription belongs to a different tenant than Teams login.');
  }
  const resourceGroup = await resolveResourceGroup(subscription, options.resourceGroup?.trim());
  if (!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]*$/.test(resourceGroup)) {
    throw new CliError('VALIDATION_FORMAT', 'Azure resource group must not contain shell metacharacters.');
  }
  return { subscription, resourceGroup };
}

export async function runAgentBotCreate(
  identityId: string,
  options: AgentBotCreateOptions,
  runOptions: { suppressResult?: boolean } = {}
): Promise<AgentBotCreateOutput> {
  const cwd = options.cwd ?? process.cwd();
  const silent = !!options.json;
  if (options.endpoint !== undefined) assertHttpsEndpoint(options.endpoint.trim());
  if (silent && (!options.subscription?.trim() || !options.resourceGroup?.trim())) {
    throw new CliError('VALIDATION_MISSING', '--subscription and --resource-group are required in JSON mode.');
  }

  const account = await requireAgentAccount(silent);
  const graphToken = await getAzAccessToken('https://graph.microsoft.com', account.tenantId);
  const identity = await getAgentIdentity(graphToken, identityId);
  const existingConfig = readBlueprintConfig(cwd, identity.agentIdentityBlueprintId);
  const saved = existingConfig?.agentBots?.find((bot) => bot.agentIdentityObjectId === identity.id);
  if (saved?.botDeleted || saved?.appDeleted) {
    throw new CliError(
      'AGENT_CONFIG_CONFLICT',
      'The recorded Azure Bot or Teams app has been deleted; this provisioning checkpoint cannot be resumed.',
      'Keep the existing Teams app cleanup record and use a new identity for a new bot registration.'
    );
  }
  const endpoint = options.endpoint?.trim() ?? saved?.endpoint ?? (
    !silent && isInteractive()
      ? (await input({
          message: 'HTTPS messaging endpoint:',
          validate: (value) => {
            try { assertHttpsEndpoint(value.trim()); return true; }
            catch (error) { return error instanceof Error ? error.message : String(error); }
          },
        })).trim()
      : undefined
  );
  if (!endpoint) throw new CliError('AGENT_ENDPOINT_REQUIRED', 'Provide --endpoint <https-url> for the bot.');
  assertHttpsEndpoint(endpoint);
  const name = options.name?.trim() ?? saved?.name ?? identity.displayName;
  const nameError = validateAppMetadataField('shortName', name, 'create');
  if (nameError) throw new CliError('VALIDATION_FORMAT', nameError, 'Use --name to set a valid Teams app name.');

  const { subscription, resourceGroup } = await resolveAgentBotAzureScope({
    subscription: options.subscription ?? saved?.azure.subscription,
    resourceGroup: options.resourceGroup ?? saved?.azure.resourceGroup,
  }, account.tenantId);
  if (saved && (
    saved.endpoint !== endpoint || saved.name !== name ||
    saved.azure.subscription !== subscription || saved.azure.resourceGroup !== resourceGroup ||
    saved.azure.tenantId.toLowerCase() !== account.tenantId.toLowerCase() ||
    saved.agentIdentityApplicationId !== identity.appId
  )) {
    throw new CliError(
      'VALIDATION_CONFLICT',
      'This identity already has a bot registration recorded with different settings.',
      'Retry with the recorded settings. Use `teams app update <teamsAppId>` to update a completed app.'
    );
  }
  if (saved && !['pending', 'registered', 'complete'].includes(saved.stage)) {
    throw new CliError('AGENT_CONFIG_CONFLICT', 'The saved bot registration has an invalid provisioning stage.');
  }
  const tdpToken = await getTokenSilent(teamsDevPortalScopes);
  if (!tdpToken) throw new CliError('AUTH_TOKEN_FAILED', 'Could not acquire a Teams Developer Portal token.', 'Run `teams login` again.');

  let record: AgentBotRecord;
  if (saved) {
    record = saved;
  } else {
    const resources = await runAz<{ id: string }[]>([
      'resource', 'list', '--resource-type', 'Microsoft.BotService/botServices',
      '--name', identity.appId, '--resource-group', resourceGroup, '--subscription', subscription,
    ]);
    if (resources.length) {
      throw new CliError(
        'VALIDATION_CONFLICT',
        `An Azure Bot resource named ${identity.appId} already exists in this resource group.`,
        'This command will not overwrite a bot without its original local registration record.'
      );
    }
    record = {
      agentIdentityObjectId: identity.id,
      agentIdentityApplicationId: identity.appId,
      manifestId: randomUUID(),
      name,
      endpoint,
      azure: { subscription, resourceGroup, tenantId: account.tenantId, region: 'global' },
      stage: 'pending',
    };
  }

  if (!existingConfig) {
    const blueprint = await resolveAgentBlueprint(identity.agentIdentityBlueprintId, graphToken, silent);
    ensureGitignoreEntries(cwd, AGENT_GITIGNORE_ENTRIES);
    writeGeneratedConfig(cwd, { ...blueprint, completedAt: new Date().toISOString() });
  }
  saveAgentBot(cwd, record);
  try {
    record = await withAgentSpinner(
      {
        start: 'Provisioning AAI-backed bot and Teams app...',
        success: 'Bot resources provisioned. Runtime authentication still needs configuration.',
        error: 'Bot provisioning did not complete.',
      },
      silent,
      () => provisionAgentBot(record, tdpToken, (updated) => saveAgentBot(cwd, updated))
    );
  } catch (error) {
    throw new CliError(
      'AGENT_BOT_FAILED',
      `Bot provisioning for identity ${identity.id} failed: ${error instanceof Error ? error.message : String(error)}`,
      `The identity and Blueprint were not deleted. Keep ${getGeneratedConfigPath(cwd)} and retry this command with the same settings to resume. Azure bot name: ${identity.appId}; manifest ID: ${record.manifestId}.`
    );
  }
  if (!record.teamsAppId) {
    throw new CliError('AGENT_CONFIG_CONFLICT', 'The completed bot registration has no Teams app ID.');
  }
  const output: AgentBotCreateOutput = {
    appName: name,
    agentBlueprintId: identity.agentIdentityBlueprintId,
    agentIdentityObjectId: identity.id,
    botId: identity.appId,
    teamsAppId: record.teamsAppId,
    endpoint,
    botLocation: 'azure',
    subscription,
    resourceGroup,
    installLink: installLink(record.teamsAppId, account.tenantId),
    portalLink: portalLink(record.teamsAppId),
    generatedConfigPath: getGeneratedConfigPath(cwd),
    needsRuntimeSetup: true,
  };
  if (runOptions.suppressResult) return output;
  if (options.json) {
    outputJson(output);
  } else {
    logger.info(`${pc.dim('Agent blueprint ID:')} ${output.agentBlueprintId}`);
    logger.info(`${pc.dim('Agent identity Object ID:')} ${output.agentIdentityObjectId}`);
    logger.info(`${pc.dim('Bot / identity Application ID:')} ${output.botId}`);
    logger.info(`${pc.dim('Teams app ID:')} ${output.teamsAppId}`);
    logger.info(`${pc.dim('Endpoint:')} ${output.endpoint}`);
    logger.info(`${pc.dim('Install app:')} ${output.installLink}`);
  }
  return output;
}
