import { confirm } from '@inquirer/prompts';
import pc from 'picocolors';
import { markAgentBotDeleted } from '../../apps/agent-config.js';
import { deleteBotRegistration, resolveAzureBotDeleteTarget, type BotDeleteTarget } from '../../apps/bot-delete.js';
import { getBotLocation } from '../../apps/bot-location.js';
import { deleteApplication, findBotEntraIdentity, type BotEntraObject } from '../../apps/graph.js';
import type { AppDetails } from '../../apps/types.js';
import { resolveResourceGroup, resolveSubscription } from '../../utils/az-prompts.js';
import { getAzAccessToken } from '../../utils/az.js';
import { CliError } from '../../utils/errors.js';
import { isAutoConfirm, isInteractive } from '../../utils/interactive.js';
import { logger } from '../../utils/logger.js';
import { createSilentSpinner } from '../../utils/spinner.js';

export interface AppBotDeleteOptions {
  botId?: string;
  subscription?: string;
  resourceGroup?: string;
  azureName?: string;
  dryRun?: boolean;
  json?: boolean;
  deleteEntraApp?: boolean;
}

export interface AppBotDeleteOutput {
  teamsAppId?: string;
  botId: string;
  botLocation: 'tm' | 'azure';
  subscription?: string;
  resourceGroup?: string;
  azureName?: string;
  alreadyDeleted?: true;
  entraApplicationObjectId?: string;
  entraApplicationAlreadyDeleted?: true;
  agentIdentityObjectId?: string;
  needsIdentityCleanup?: true;
  dryRun: boolean;
}

export interface PreparedAppBotDelete {
  target: BotDeleteTarget;
  token: string;
  graphToken?: string;
  entraApplication?: BotEntraObject;
  entraApplicationAlreadyDeleted?: true;
  agentIdentityObjectId?: string;
}

export async function prepareAppBotDelete(
  details: AppDetails,
  token: string,
  tenantId: string,
  options: AppBotDeleteOptions,
): Promise<PreparedAppBotDelete> {
  const botIds = [...new Set((details.bots ?? []).map((bot) => bot.botId.toLowerCase()))];
  if (!botIds.length) throw new CliError('NOT_FOUND_BOT', 'This app has no bots.');
  const botId = options.botId?.trim().toLowerCase() ?? (botIds.length === 1 ? botIds[0] : undefined);
  if (!botId) throw new CliError('VALIDATION_MISSING', 'This app references multiple bots.', 'Use --bot-id to select the registration to delete.');
  if (!botIds.includes(botId)) throw new CliError('VALIDATION_CONFLICT', `Bot ${botId} is not referenced by this Teams app.`);
  return prepareBotDelete(botId, token, tenantId, options);
}

async function prepareBotDelete(
  botId: string,
  token: string,
  tenantId: string,
  options: AppBotDeleteOptions
): Promise<PreparedAppBotDelete> {
  const silent = !!options.json;
  const botLocation = await getBotLocation(token, botId);
  let target: BotDeleteTarget = { botId, botLocation: 'tm' };
  if (botLocation === 'azure') {
    if (silent && (!options.subscription?.trim() || !options.resourceGroup?.trim())) {
      throw new CliError('VALIDATION_MISSING', '--subscription and --resource-group are required for Azure bot deletion in JSON mode.');
    }
    const subscription = await resolveSubscription(options.subscription?.trim());
    const resourceGroup = await resolveResourceGroup(subscription, options.resourceGroup?.trim());
    target = await resolveAzureBotDeleteTarget(botId, {
      subscription, resourceGroup, ...(options.azureName !== undefined ? { azureName: options.azureName.trim() } : {}),
    }, tenantId);
  }
  const plan: PreparedAppBotDelete = { target, token };
  if (target.botLocation === 'tm') {
    if (options.deleteEntraApp) {
      throw new CliError('VALIDATION_CONFLICT', '--delete-entra-app is only supported for Azure bots; nothing was deleted.');
    }
    return plan;
  }
  const offerCleanup = options.deleteEntraApp === undefined && !silent && !options.dryRun && !isAutoConfirm() && isInteractive();
  if (options.deleteEntraApp !== true && !offerCleanup) return plan;
  const graphToken = await getAzAccessToken('https://graph.microsoft.com', tenantId);
  const identity = await findBotEntraIdentity(graphToken, botId);
  if (identity.kind === 'agentIdentity') {
    if (options.deleteEntraApp) {
      throw new CliError(
        'VALIDATION_CONFLICT', 'This bot uses an agent identity. Bot deletion never deletes AAIs or their agentic users; nothing was deleted.',
        `Omit --delete-entra-app to delete only the bot. For explicit identity/AU cleanup, run \`teams agent identity delete ${identity.objectId}\`.`
      );
    }
    return { ...plan, agentIdentityObjectId: identity.objectId };
  }
  if (identity.kind === 'missing') {
    return { ...plan, ...(options.deleteEntraApp ? { entraApplicationAlreadyDeleted: true } : {}) };
  }
  const deleteEntraApp = options.deleteEntraApp === true || (offerCleanup && await confirm({
    message: `Also delete Entra application "${identity.displayName}" (Application ID: ${identity.applicationId}, Object ID: ${identity.objectId})? This revokes its credentials and may break other integrations.`,
    default: false,
  }));
  return { ...plan, ...(deleteEntraApp ? { graphToken, entraApplication: identity } : {}) };
}

export function describeAppBotDelete(plan: PreparedAppBotDelete): string {
  const { target } = plan;
  const label = target.botLocation === 'azure'
    ? `Azure Bot ${target.azureName ?? target.botId} (${target.subscription}/${target.resourceGroup})`
    : `Teams-managed bot ${target.botId}`;
  if (plan.entraApplication) {
    return `${label} and Entra application "${plan.entraApplication.displayName}" (Application ID: ${plan.entraApplication.applicationId}, Object ID: ${plan.entraApplication.objectId}). Deleting the Entra application revokes its credentials and may break other integrations. The resource group is kept`;
  }
  return `${label}. The Entra identity, credentials and resource group are kept`;
}

export async function executeAppBotDelete(
  plan: PreparedAppBotDelete,
  cwd: string,
  silent: boolean
): Promise<void> {
  const spinner = createSilentSpinner('Deleting bot registration...', silent).start();
  try {
    await deleteBotRegistration(plan.target, plan.token);
    if (plan.target.botLocation === 'azure') markAgentBotDeleted(cwd, plan.target);
    spinner.success({ text: 'Bot registration deleted (or already absent).' });
  } catch (error) {
    spinner.error({ text: 'Could not complete bot registration deletion.' });
    throw error;
  }
  if (plan.entraApplication) {
    const identitySpinner = createSilentSpinner(`Deleting Entra application ${plan.entraApplication.displayName}...`, silent).start();
    try {
      if (!plan.graphToken) {
        throw new CliError('AUTH_TOKEN_FAILED', 'A Graph token is required for Entra application deletion.');
      }
      await deleteApplication(plan.graphToken, plan.entraApplication.objectId);
      identitySpinner.success({ text: 'Entra application deleted (or already absent).' });
    } catch (error) {
      identitySpinner.error({ text: 'Entra application deletion failed after bot deletion.' });
      throw new CliError(
        'API_ERROR',
        `The bot registration was deleted (or already absent), but Entra application cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
        'The Teams app has not been deleted. Fix the error and retry with --delete-entra-app and the same Azure scope.'
      );
    }
  }
}

export function appBotDeleteOutput(
  teamsAppId: string | undefined,
  plan: PreparedAppBotDelete,
  dryRun: boolean
): AppBotDeleteOutput {
  return {
    ...(teamsAppId ? { teamsAppId } : {}),
    ...plan.target, dryRun,
    ...(plan.entraApplication ? { entraApplicationObjectId: plan.entraApplication.objectId } : {}),
    ...(plan.entraApplicationAlreadyDeleted ? { entraApplicationAlreadyDeleted: true } : {}),
    ...(plan.agentIdentityObjectId ? { agentIdentityObjectId: plan.agentIdentityObjectId, needsIdentityCleanup: true } : {}),
  };
}

export function logKeptAgentIdentity(plan: PreparedAppBotDelete): void {
  if (plan.agentIdentityObjectId) {
    logger.info(pc.yellow(`The agent identity, its AUs and Blueprint are kept. For explicit identity/AU deletion: teams agent identity delete ${plan.agentIdentityObjectId}`));
  }
  if (plan.entraApplicationAlreadyDeleted) {
    logger.info(pc.dim('No tenant-owned Entra app registration was found. Existing service principals are kept.'));
  }
}
