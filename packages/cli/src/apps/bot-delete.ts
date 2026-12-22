import { ensureAz, runAz } from '../utils/az.js';
import { ensureTenantMatch } from '../utils/az-prompts.js';
import { CliError } from '../utils/errors.js';
import { deleteBot } from './tdp.js';

export interface AzureBotDeleteOptions {
  subscription: string;
  resourceGroup: string;
  azureName?: string;
}

export interface AzureBotDeleteTarget extends AzureBotDeleteOptions {
  botId: string;
  botLocation: 'azure';
  alreadyDeleted?: true;
}

export interface ManagedBotDeleteTarget {
  botId: string;
  botLocation: 'tm';
}

export type BotDeleteTarget = AzureBotDeleteTarget | ManagedBotDeleteTarget;

interface AzureBotResource {
  name: string;
  properties?: { msaAppId?: string };
}

function validateAzureArgument(value: string, label: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9 ._-]*$/.test(value)) {
    throw new CliError('VALIDATION_FORMAT', `Invalid ${label}: ${value}.`, 'Use an Azure resource name or subscription ID without shell metacharacters.');
  }
}

export async function resolveAzureBotDeleteTarget(
  botId: string,
  options: AzureBotDeleteOptions,
  tenantId: string
): Promise<AzureBotDeleteTarget> {
  validateAzureArgument(options.subscription, 'subscription');
  validateAzureArgument(options.resourceGroup, 'resource group');
  if (options.azureName !== undefined) validateAzureArgument(options.azureName, 'Azure bot name');
  await ensureAz();
  await ensureTenantMatch(tenantId);
  const account = await runAz<{ tenantId: string }>(['account', 'show', '--subscription', options.subscription]);
  if (!account?.tenantId || account.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
    throw new CliError('TENANT_MISMATCH', 'The selected Azure subscription belongs to a different tenant than Teams login.');
  }
  const resources = await runAz<AzureBotResource[]>([
    'resource', 'list', '--resource-type', 'Microsoft.BotService/botServices',
    '--resource-group', options.resourceGroup, '--subscription', options.subscription,
  ]);
  if (!Array.isArray(resources) || resources.some((resource) => typeof resource?.name !== 'string')) {
    throw new CliError('VALIDATION_SCHEMA', 'Azure returned an invalid bot resource list; no resources were deleted.');
  }
  const azureName = options.azureName?.toLowerCase();
  const candidates = azureName
    ? resources.filter((resource) => resource.name.toLowerCase() === azureName)
    : resources;
  const matches: AzureBotResource[] = [];
  for (const candidate of candidates) {
    validateAzureArgument(candidate.name, 'Azure bot name');
    const resource = await runAz<AzureBotResource>([
      'resource', 'show', '--name', candidate.name, '--resource-type', 'Microsoft.BotService/botServices',
      '--resource-group', options.resourceGroup, '--subscription', options.subscription,
    ]);
    if (typeof resource?.properties?.msaAppId !== 'string') {
      throw new CliError('VALIDATION_SCHEMA', `Azure returned no Microsoft App ID for bot ${candidate.name}; no resources were deleted.`);
    }
    if (resource.properties.msaAppId.toLowerCase() === botId.toLowerCase()) {
      matches.push({ ...resource, name: candidate.name });
    } else if (options.azureName) {
      throw new CliError('VALIDATION_CONFLICT', `Azure Bot ${candidate.name} does not use Microsoft App ID ${botId}; it will not be deleted.`);
    }
  }
  if (matches.length > 1) {
    throw new CliError('VALIDATION_CONFLICT', `Multiple Azure bots match ${botId}.`, 'Resolve the duplicate registrations in Azure, then retry with the same subscription and resource group.');
  }
  const resource = matches[0];
  return {
    botId, botLocation: 'azure', subscription: options.subscription, resourceGroup: options.resourceGroup,
    ...(resource ? { azureName: resource.name } : {
      ...(options.azureName ? { azureName: options.azureName } : {}), alreadyDeleted: true,
    }),
  };
}

export async function deleteBotRegistration(target: BotDeleteTarget, token?: string): Promise<void> {
  try {
    if (target.botLocation === 'tm') {
      if (!token) throw new CliError('AUTH_TOKEN_FAILED', 'A Teams Developer Portal token is required to delete a Teams-managed bot.');
      await deleteBot(token, target.botId);
    } else if (!target.alreadyDeleted) {
      if (!target.azureName) throw new CliError('VALIDATION_MISSING', 'An exact Azure Bot resource name is required for deletion.');
      await runAz([
        'bot', 'delete', '--name', target.azureName, '--resource-group', target.resourceGroup,
        '--subscription', target.subscription,
      ]);
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      'API_ERROR',
      `Could not delete bot ${target.botId}: ${error instanceof Error ? error.message : String(error)}`,
      'Check permissions and retry. The Teams app, identity and resource group have not been deleted.'
    );
  }
}
