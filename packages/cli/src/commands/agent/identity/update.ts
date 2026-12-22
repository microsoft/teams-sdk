import type { AccountInfo } from '@azure/msal-node';
import { input } from '@inquirer/prompts';
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import pc from 'picocolors';
import {
  getGeneratedConfigPath, readGeneratedConfig, resolveAgentIdentityId, saveAgentIdentity,
} from '../../../apps/agent-config.js';
import { getAgentIdentity, updateServicePrincipal } from '../../../apps/graph.js';
import { getAzAccessToken } from '../../../utils/az.js';
import { CliError, wrapAction } from '../../../utils/errors.js';
import { isInteractive } from '../../../utils/interactive.js';
import { outputJson } from '../../../utils/json-output.js';
import { logger } from '../../../utils/logger.js';
import { requireAgentAccount, withAgentSpinner } from '../shared.js';

export interface AgentIdentityUpdateOptions {
  identityName?: string;
  json?: boolean;
}

export interface AgentIdentityUpdateOutput {
  agentIdentityObjectId: string;
  agentIdentityApplicationId: string;
  identityName: string;
  generatedConfigPath?: string;
}

export async function runAgentIdentityUpdate(
  identityIdArg: string | undefined,
  options: AgentIdentityUpdateOptions,
  account: AccountInfo,
  cwd: string = process.cwd()
): Promise<AgentIdentityUpdateOutput> {
  const silent = !!options.json;
  let name = options.identityName?.trim();
  if (
    (options.identityName !== undefined && !name) ||
    (options.identityName === undefined && (silent || !isInteractive()))
  ) {
    throw new CliError('AGENT_NAME_REQUIRED', 'A non-empty identity name is required.', 'Pass --identity-name <name>.');
  }
  const config = existsSync(getGeneratedConfigPath(cwd)) ? readGeneratedConfig(cwd) : undefined;
  const target = resolveAgentIdentityId(identityIdArg, config);
  let result: AgentIdentityUpdateOutput;
  let blueprintId: string;
  try {
    const token = await getAzAccessToken('https://graph.microsoft.com', account.tenantId);
    const identity = await getAgentIdentity(token, target);
    blueprintId = identity.agentIdentityBlueprintId;
    if (name === undefined) {
      name = (await input({
        message: 'New identity name:',
        default: identity.displayName,
        validate: (value) => value.trim() ? true : 'Identity name cannot be empty.',
      })).trim();
    }
    if (!name) throw new CliError('AGENT_NAME_REQUIRED', 'Identity name cannot be empty.');
    await withAgentSpinner(
      {
        start: 'Updating agent identity name...',
        success: 'Agent identity renamed.',
        error: 'Failed to rename agent identity.',
      },
      silent,
      () => updateServicePrincipal(token, identity.id, { displayName: name })
    );
    result = {
      agentIdentityObjectId: identity.id,
      agentIdentityApplicationId: identity.appId,
      identityName: name,
    };
  } catch (error) {
    if (error instanceof CliError || (error instanceof Error && error.name === 'ExitPromptError')) throw error;
    throw new CliError(
      'AGENT_IDENTITY_UPDATE_FAILED',
      `Could not rename identity ${target}: ${error instanceof Error ? error.message : String(error)}`,
      'Verify the identity object ID and your permission to update it, then retry.'
    );
  }
  const matchesIdentity = (id: string): boolean => id.toLowerCase() === result.agentIdentityObjectId.toLowerCase();
  const existing = config?.agentIdentities?.find((record) => matchesIdentity(record.agentIdentityObjectId));
  const recorded = existing ||
    config?.agentUsers?.some((record) => matchesIdentity(record.agentIdentityObjectId)) ||
    config?.agentBots?.some((record) => matchesIdentity(record.agentIdentityObjectId));
  if (recorded && config?.agentBlueprintId.toLowerCase() === blueprintId.toLowerCase()) {
    try {
      saveAgentIdentity(cwd, {
        ...existing,
        agentIdentityObjectId: existing?.agentIdentityObjectId ?? result.agentIdentityObjectId,
        agentIdentityApplicationId: result.agentIdentityApplicationId,
        agentIdentityName: result.identityName,
      });
      result.generatedConfigPath = getGeneratedConfigPath(cwd);
    } catch (error) {
      throw new CliError(
        'AGENT_CONFIG_WRITE_FAILED',
        `Identity ${result.agentIdentityObjectId} was renamed, but saving its local record failed: ${error instanceof Error ? error.message : String(error)}`,
        'Fix the local write issue and retry the same rename to synchronize the local record.'
      );
    }
  }
  if (options.json) {
    outputJson(result);
  } else {
    logger.info(`${pc.dim('Agent identity Object ID:')} ${result.agentIdentityObjectId}`);
    logger.info(`${pc.dim('Agent identity Application ID:')} ${result.agentIdentityApplicationId}`);
    logger.info(`${pc.dim('Identity name:')} ${result.identityName}`);
    if (result.generatedConfigPath) logger.info(`${pc.dim('Generated config:')} ${result.generatedConfigPath}`);
  }
  return result;
}

export const agentIdentityUpdateCommand = new Command('update')
  .description('Rename an Agent 365 identity without renaming associated users, bots, or Teams apps')
  .argument('[identityObjectId]', '[OPTIONAL] Identity Object ID; defaults to the only identity recorded locally')
  .option('--identity-name <name>', 'New identity display name; prompts interactively when omitted')
  .option('--json', '[OPTIONAL] Output as JSON')
  .action(wrapAction(async (identityId: string | undefined, options: AgentIdentityUpdateOptions) => {
    const account = await requireAgentAccount(!!options.json);
    await runAgentIdentityUpdate(identityId, options, account);
  }));
