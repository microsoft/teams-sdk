import type { AccountInfo } from '@azure/msal-node';
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import pc from 'picocolors';
import {
  getGeneratedConfigPath, readGeneratedConfig, resolveAgentIdentityId, updateGeneratedConfig,
} from '../../../apps/agent-config.js';
import {
  deleteServicePrincipal, deleteUser, findAgentIdentity, findAgenticUsersForIdentity, getAgenticUserByIdOrUpn,
} from '../../../apps/graph.js';
import { getAzAccessToken } from '../../../utils/az.js';
import { CliError, wrapAction } from '../../../utils/errors.js';
import { confirmAction } from '../../../utils/interactive.js';
import { outputJson } from '../../../utils/json-output.js';
import { logger } from '../../../utils/logger.js';
import { requireAgentAccount, withAgentSpinner } from '../shared.js';

export interface AgentIdentityDeleteOptions {
  json?: boolean;
  dryRun?: boolean;
}

export interface AgentIdentityDeleteOutput {
  agentIdentityObjectId: string;
  agenticUserIds: string[];
  dryRun: boolean;
  needsBotCleanup?: boolean;
  needsAppCleanup?: boolean;
}

export async function runAgentIdentityDelete(
  identityIdArg: string | undefined,
  options: AgentIdentityDeleteOptions,
  account: AccountInfo,
  cwd: string = process.cwd()
): Promise<AgentIdentityDeleteOutput> {
  const silent = !!options.json;
  const config = existsSync(getGeneratedConfigPath(cwd)) ? readGeneratedConfig(cwd) : undefined;
  const agentIdentityObjectId = resolveAgentIdentityId(identityIdArg, config);
  const isTargetIdentity = (id: string): boolean => id.toLowerCase() === agentIdentityObjectId.toLowerCase();
  const bots = (config?.agentBots ?? []).filter((bot) => isTargetIdentity(bot.agentIdentityObjectId));
  const activeBots = bots.filter((bot) => !bot.botDeleted);
  let agenticUserIds: string[];
  try {
    const token = await getAzAccessToken('https://graph.microsoft.com', account.tenantId);
    const identity = await findAgentIdentity(token, agentIdentityObjectId);
    const userIds = new Set((await findAgenticUsersForIdentity(token, agentIdentityObjectId)).map((user) => user.id));
    // The filtered listing is eventually consistent; verify any missing cached object IDs live.
    for (const cached of config?.agentUsers ?? []) {
      if (!isTargetIdentity(cached.agentIdentityObjectId) || userIds.has(cached.agenticUserId)) continue;
      const user = await getAgenticUserByIdOrUpn(token, cached.agenticUserId);
      if (user && isTargetIdentity(user.identityParentId)) userIds.add(user.id);
    }
    agenticUserIds = [...userIds];
    if (!options.dryRun) {
      for (const userId of agenticUserIds) {
        await withAgentSpinner(
          {
            start: `Deleting associated agentic user ${userId}...`,
            success: `Agentic user ${userId} deleted.`,
            error: `Failed to delete agentic user ${userId}.`,
          },
          silent,
          () => deleteUser(token, userId)
        );
      }
      if (identity) {
        await withAgentSpinner(
          {
            start: 'Deleting agent identity...',
            success: 'Agent identity deleted.',
            error: 'Failed to delete agent identity.',
          },
          silent,
          () => deleteServicePrincipal(token, agentIdentityObjectId)
        );
      }
    }
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      'AGENT_IDENTITY_DELETE_FAILED',
      `Could not complete deletion for identity ${agentIdentityObjectId}: ${error instanceof Error ? error.message : String(error)}`,
      'Some associated users may already be deleted. Fix the error and retry with the same identity Object ID; local recovery records have been retained. Bot registrations were not deleted.'
    );
  }
  if (!options.dryRun && config) {
    try {
      updateGeneratedConfig(cwd, {
        agentIdentities: (config.agentIdentities ?? []).filter((item) => !isTargetIdentity(item.agentIdentityObjectId)),
        agentUsers: (config.agentUsers ?? []).filter((item) => !isTargetIdentity(item.agentIdentityObjectId)),
      });
    } catch (error) {
      throw new CliError(
        'AGENT_CONFIG_WRITE_FAILED',
        `Identity ${agentIdentityObjectId} and its associated users were deleted, but updating local records failed: ${error instanceof Error ? error.message : String(error)}`,
        `Fix the local write issue, then retry \`teams agent identity delete ${agentIdentityObjectId}\`.`
      );
    }
  }
  return {
    agentIdentityObjectId, agenticUserIds, dryRun: !!options.dryRun,
    ...(activeBots.length ? { needsBotCleanup: true } : {}),
    ...(bots.some((bot) => !bot.appDeleted && bot.botDeleted) ? { needsAppCleanup: true } : {}),
  };
}

export const agentIdentityDeleteCommand = new Command('delete')
  .description('Delete an Agent 365 identity and all associated agentic users, keeping bots, Teams apps and the Blueprint')
  .argument('[identityObjectId]', '[OPTIONAL] Identity Object ID; defaults to the only identity recorded locally')
  .option('--dry-run', '[OPTIONAL] List the identity and associated users without deleting them')
  .option('--json', '[OPTIONAL] Output as JSON')
  .action(wrapAction(async (identityId: string | undefined, options: AgentIdentityDeleteOptions) => {
    const account = await requireAgentAccount(!!options.json);
    if (!options.dryRun && !await confirmAction(
      'This permanently deletes the identity and all associated agentic users. Dependent bots will stop authenticating. Continue?',
      !!options.json
    )) return;
    const output = await runAgentIdentityDelete(identityId, options, account);
    if (options.json) {
      outputJson(output);
      return;
    }
    logger.info(`${pc.dim(output.dryRun ? 'Would delete identity Object ID:' : 'Deleted identity Object ID:')} ${output.agentIdentityObjectId}`);
    for (const id of output.agenticUserIds) {
      logger.info(`${pc.dim(output.dryRun ? 'Would delete agentic user:' : 'Deleted agentic user:')} ${id}`);
    }
    logger.info(pc.yellow(output.dryRun
      ? 'Bots using this identity will stop authenticating if it is deleted.'
      : 'Bots using this identity can no longer authenticate.'));
    if (output.needsBotCleanup) {
      logger.info(pc.yellow('Bot cleanup records remain in agent.generated.config.json; remove those resources separately.'));
    }
    if (output.needsAppCleanup) {
      logger.info(pc.yellow('Teams app cleanup records remain in agent.generated.config.json; the apps still reference the deleted bot.'));
    }
  }));
