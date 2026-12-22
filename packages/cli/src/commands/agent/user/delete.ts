import type { AccountInfo } from '@azure/msal-node';
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import pc from 'picocolors';
import { getGeneratedConfigPath, readGeneratedConfig, removeAgentUser } from '../../../apps/agent-config.js';
import { CliError, wrapAction } from '../../../utils/errors.js';
import { confirmAction } from '../../../utils/interactive.js';
import { outputJson } from '../../../utils/json-output.js';
import { logger } from '../../../utils/logger.js';
import { requireAgentAccount } from '../shared.js';
import { runDeleteAgentIdentityAndUser } from './actions.js';

export interface AgentUserDeleteOptions {
  json?: boolean;
  dryRun?: boolean;
  cwd?: string;
}

export interface AgentUserDeleteOutput {
  agentIdentityObjectId: string;
  agenticUserId: string;
  dryRun: boolean;
}

/**
 * Resolves the agentic user to delete (by object ID or UPN): an argument
 * passed directly on the command line always wins (looked up live via
 * Graph, so it works from any folder); otherwise falls back to the local
 * `agent.generated.config.json` written by `teams agent user create`, but
 * only when it recorded exactly one agentic user -- with more than one,
 * the caller must say which.
 */
function resolveDeleteTarget(userIdOrUpnArg: string | undefined, cwd: string, silent: boolean): string {
  if (userIdOrUpnArg) return userIdOrUpnArg;

  if (!existsSync(getGeneratedConfigPath(cwd))) {
    throw new CliError(
      'AGENT_IDENTITY_USER_NOT_FOUND',
      'No agent.generated.config.json found in this folder.',
      'Pass the agentic user\u2019s object ID or UPN directly, e.g. `teams agent user delete <userIdOrUpn>`.'
    );
  }

  const config = readGeneratedConfig(cwd);
  const users = config.agentUsers ?? [];
  if (users.length === 0) {
    throw new CliError(
      'AGENT_IDENTITY_USER_NOT_FOUND',
      'agent.generated.config.json has no agentic user recorded.',
      'Pass the agentic user\u2019s object ID or UPN directly, e.g. `teams agent user delete <userIdOrUpn>`.'
    );
  }
  if (users.length > 1) {
    const options = users.map((user) => user.userPrincipalName ?? user.agenticUserId).join(', ');
    throw new CliError(
      'AGENT_IDENTITY_USER_AMBIGUOUS',
      `agent.generated.config.json has ${users.length} agentic users recorded: ${options}.`,
      'Pass the agentic user\u2019s object ID or UPN directly, e.g. `teams agent user delete <userIdOrUpn>`.'
    );
  }

  // Always use the object ID here, never the cached UPN: UPNs aren't stable
  // identifiers (a renamed or deleted user's UPN can later be reassigned to
  // a different agentic user), so a stale cached UPN could resolve -- via a
  // correctly-live Graph lookup -- to the wrong target entirely.
  const target = users[0].agenticUserId;
  if (!silent) {
    logger.info(pc.dim(`Using agentic user ${target} from agent.generated.config.json.`));
  }
  return target;
}

/**
 * Removes just an agentic user and its parent agent identity (created via
 * `teams agent user create`), leaving the blueprint itself intact so it
 * can keep being reused. Use `teams agent blueprint delete` instead to
 * remove everything, including the blueprint.
 */
export async function runAgentUserDelete(
  userIdOrUpnArg: string | undefined,
  options: AgentUserDeleteOptions,
  account: AccountInfo,
  cwd: string = process.cwd()
): Promise<AgentUserDeleteOutput> {
  const silent = !!options.json;
  const userIdOrUpn = resolveDeleteTarget(userIdOrUpnArg, cwd, silent);

  if (options.dryRun) {
    if (!silent) {
      logger.info(pc.dim(`Would delete the agentic user ${userIdOrUpn} and its agent identity.`));
    }
    return { agentIdentityObjectId: '', agenticUserId: userIdOrUpn, dryRun: true };
  }

  // Resolved up front so a retry can still find it even if a prior attempt deleted the
  // Graph user but failed deleting the identity (a fresh Graph lookup would now 404).
  const configPath = getGeneratedConfigPath(cwd);
  const match = existsSync(configPath)
    ? (readGeneratedConfig(cwd).agentUsers ?? []).find(
        (user) => user.agenticUserId === userIdOrUpn || user.userPrincipalName === userIdOrUpn
      )
    : undefined;

  const result = await runDeleteAgentIdentityAndUser(
    userIdOrUpn,
    account,
    silent,
    match ? { agentIdentityObjectId: match.agentIdentityObjectId, agenticUserId: match.agenticUserId } : undefined
  );

  // Only removed from the local config once deletion is confirmed, so a retry can still find it.
  // Keyed on `result.agenticUserId` (the live-resolved ID actually deleted), not `match`'s cached
  // ID -- a stale cache entry's UPN can be reassigned to a different user by the time this runs,
  // in which case the live lookup deletes that *other* user and `match` would remove the wrong record.
  if (existsSync(configPath)) {
    removeAgentUser(cwd, result.agenticUserId);
  }

  return { agentIdentityObjectId: result.agentIdentityObjectId, agenticUserId: result.agenticUserId, dryRun: false };
}

export function renderAgentUserDeleteResult(output: AgentUserDeleteOutput): void {
  if (output.dryRun) {
    logger.info(pc.dim('\nNo changes were made (dry run).'));
    return;
  }

  logger.info('');
  logger.info(pc.green(`Agentic user ${output.agenticUserId} and its agent identity were removed.`));
  logger.info(pc.dim('The agent blueprint itself was not deleted -- run `teams agent blueprint delete` for that.'));
}

export const agentUserDeleteCommand = new Command('delete')
  .description('Delete an Agent 365 agentic user and its agent identity, keeping the blueprint')
  .argument(
    '[userIdOrUpn]',
    '[OPTIONAL] Agentic user\u2019s object ID or UPN to delete. Overrides agent.generated.config.json when given; required if no local config exists.'
  )
  .option('--json', '[OPTIONAL] Output as JSON')
  .option('--dry-run', '[OPTIONAL] Show what would be deleted without making any changes')
  .action(
    wrapAction(async (userIdOrUpnArg: string | undefined, options: AgentUserDeleteOptions) => {
      const account = await requireAgentAccount(!!options.json);

      if (!options.dryRun) {
        const proceed = await confirmAction(
          'This permanently deletes the agentic user and its agent identity. Any bot using that identity will stop authenticating; Azure bots and Teams apps are not deleted. Continue?',
          !!options.json
        );
        if (!proceed) return;
      }

      const output = await runAgentUserDelete(userIdOrUpnArg, options, account, process.cwd());

      if (options.json) {
        outputJson(output);
        return;
      }
      renderAgentUserDeleteResult(output);
    })
  );
