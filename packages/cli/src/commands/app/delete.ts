import { Command } from 'commander';
import { confirm } from '@inquirer/prompts';
import { existsSync } from 'node:fs';
import pc from 'picocolors';
import { getGeneratedConfigPath, markAgentAppDeleted, readGeneratedConfig } from '../../apps/agent-config.js';
import { deleteApp, fetchAppDetailsV2 } from '../../apps/api.js';
import { getAccount, getTokenSilent, teamsDevPortalScopes } from '../../auth/index.js';
import { pickApp } from '../../utils/app-picker.js';
import { CliError, wrapAction } from '../../utils/errors.js';
import { confirmAction, isAutoConfirm, isInteractive } from '../../utils/interactive.js';
import { outputJson } from '../../utils/json-output.js';
import { logger } from '../../utils/logger.js';
import { createSilentSpinner } from '../../utils/spinner.js';
import {
  appBotDeleteOutput, describeAppBotDelete, executeAppBotDelete, logKeptAgentIdentity, prepareAppBotDelete,
  type AppBotDeleteOptions, type AppBotDeleteOutput, type PreparedAppBotDelete,
} from './delete-bot.js';

export interface AppDeleteOptions extends Omit<AppBotDeleteOptions, 'botId' | 'azureName'> {
  deleteBot?: boolean;
}

export interface AppDeleteOutput {
  teamsAppId: string;
  appId: string;
  name: string;
  dryRun: boolean;
  bots?: AppBotDeleteOutput[];
}

export async function runAppDelete(
  appIdArg: string | undefined,
  options: AppDeleteOptions,
  cwd: string = process.cwd()
): Promise<AppDeleteOutput | undefined> {
  const silent = !!options.json;
  if (options.deleteEntraApp && options.deleteBot !== true) {
    throw new CliError('VALIDATION_CONFLICT', '--delete-entra-app requires --delete-bot; nothing was deleted.');
  }
  if ((appIdArg !== undefined && !appIdArg.trim()) || (silent && !appIdArg)) {
    throw new CliError('VALIDATION_MISSING', 'A Teams app ID is required.', 'Pass the Teams app ID from `teams app list`, not the bot or identity ID.');
  }
  if (existsSync(getGeneratedConfigPath(cwd))) readGeneratedConfig(cwd);
  let token: string;
  let teamsAppId: string;
  let tenantId: string | undefined;
  if (appIdArg) {
    const account = await getAccount();
    if (!account) throw new CliError('AUTH_REQUIRED', 'Not logged in.', 'Run `teams login` first.');
    tenantId = account.tenantId;
    const acquired = await getTokenSilent(teamsDevPortalScopes);
    if (!acquired) throw new CliError('AUTH_TOKEN_FAILED', 'Could not acquire a Teams Developer Portal token.', 'Run `teams login` again.');
    token = acquired;
    teamsAppId = appIdArg.trim();
  } else {
    const picked = await pickApp();
    token = picked.token;
    teamsAppId = picked.app.teamsAppId;
  }
  const details = await fetchAppDetailsV2(token, teamsAppId, { force: true });
  if (details.teamsAppId.toLowerCase() !== teamsAppId.toLowerCase()) {
    throw new CliError('VALIDATION_CONFLICT', 'The returned Teams app does not match the requested ID; nothing was deleted.');
  }
  const botIds = [...new Set((details.bots ?? []).map((bot) => bot.botId.toLowerCase()))];
  const interactiveCleanup = !silent && !options.dryRun && !isAutoConfirm() && isInteractive();
  const offerBotCleanup = options.deleteBot === undefined && botIds.length > 0
    && interactiveCleanup;
  const deleteBot = options.deleteBot === true || (offerBotCleanup && await confirm({
    message: `Also delete all ${botIds.length} bot registration(s) referenced by "${details.shortName}"? Other apps sharing these bots will stop working. Ordinary Entra app cleanup is a separate choice.`,
    default: false,
  }));
  const botPlans: PreparedAppBotDelete[] = [];
  if (deleteBot) {
    if (!tenantId) {
      const account = await getAccount();
      if (!account) throw new CliError('AUTH_REQUIRED', 'Not logged in.', 'Run `teams login` first.');
      tenantId = account.tenantId;
    }
    for (const botId of botIds) {
      botPlans.push(await prepareAppBotDelete(details, token, tenantId, {
        ...options, botId, deleteEntraApp: options.deleteEntraApp ?? (interactiveCleanup ? undefined : false),
      }));
    }
  }
  const cleanupScope = botPlans.length
    ? `Also delete all ${botPlans.length} bot registration(s): ${botPlans.map(describeAppBotDelete).join('; ')}. Other apps sharing these bots will stop working.`
    : 'Its bots, identities and credentials are kept.';
  if (!options.dryRun && !await confirmAction(
    `Permanently delete "${details.shortName}" (${teamsAppId}) from Developer Portal? ${cleanupScope} This does not uninstall existing Teams installations.`,
    silent
  )) return undefined;
  if (!options.dryRun) {
    const completedBotIds: string[] = [];
    for (const plan of botPlans) {
      try {
        await executeAppBotDelete(plan, cwd, silent);
        completedBotIds.push(plan.target.botId);
      } catch (error) {
        if (!completedBotIds.length) throw error;
        throw new CliError(
          error instanceof CliError ? error.code : 'API_ERROR',
          `Cleanup completed for bots ${completedBotIds.join(', ')}, but cleanup of bot ${plan.target.botId} failed: ${error instanceof Error ? error.message : String(error)}. The Teams app is kept.`,
          'Fix the error and retry with --delete-bot and the same Azure scope. Completed deletions are not rolled back.',
          error instanceof CliError ? error.statusCode : undefined
        );
      }
    }
    const spinner = createSilentSpinner(`Deleting Teams app ${details.shortName}...`, silent).start();
    try {
      await deleteApp(token, teamsAppId);
      markAgentAppDeleted(cwd, teamsAppId, details.appId);
      spinner.success({ text: `Teams app ${details.shortName} deleted from Developer Portal.` });
    } catch (error) {
      spinner.error({ text: 'Could not complete Teams app deletion.' });
      if (botPlans.length && !(error instanceof CliError && error.code === 'AGENT_CONFIG_WRITE_FAILED')) {
        throw new CliError(
          error instanceof CliError ? error.code : 'API_ERROR',
          `Selected bot cleanup has completed, but deleting the Teams app failed: ${error instanceof Error ? error.message : String(error)}`,
          `Retry \`teams app delete ${teamsAppId}\` without --delete-bot or --delete-entra-app to finish Portal app deletion.`,
          error instanceof CliError ? error.statusCode : undefined
        );
      }
      throw error;
    }
  }
  const output: AppDeleteOutput = {
    teamsAppId, appId: details.appId, name: details.shortName, dryRun: !!options.dryRun,
    ...(deleteBot ? { bots: botPlans.map((plan) => appBotDeleteOutput(teamsAppId, plan, !!options.dryRun)) } : {}),
  };
  if (options.json) outputJson(output);
  else {
    logger.info(`${pc.dim(output.dryRun ? 'Would delete Teams app:' : 'Deleted Teams app:')} ${output.name} (${teamsAppId})`);
    if (botPlans.length) {
      for (const plan of botPlans) {
        logger.info(pc.dim(`${output.dryRun ? 'Would also delete' : 'Deleted (or already absent)'} ${describeAppBotDelete(plan)}.`));
        logKeptAgentIdentity(plan);
      }
      logger.info(pc.dim('This does not uninstall existing Teams installations.'));
    } else {
      logger.info(pc.dim('Bots, identities and credentials are kept. This does not uninstall existing Teams installations.'));
    }
  }
  return output;
}

export const appDeleteCommand = new Command('delete')
  .description('Delete a Developer Portal app, optionally all its bots and ordinary Entra apps')
  .argument('[appId]', 'Teams app ID; selected interactively if omitted (not the bot or identity ID)')
  .option('--delete-bot', '[OPTIONAL] Also delete all referenced bot registrations; offered interactively, otherwise kept')
  .option('--subscription <id>', 'Azure subscription ID (with bot cleanup)')
  .option('--resource-group <name>', 'Azure resource group (with bot cleanup)')
  .option('--delete-entra-app', '[OPTIONAL] With --delete-bot, also delete the bots\' ordinary Entra apps and credentials; otherwise keep them; never an AAI or Blueprint')
  .option('--dry-run', '[OPTIONAL] Preview the app and explicitly selected cleanup without changing resources or local records')
  .option('--json', '[OPTIONAL] Output as JSON')
  .action(wrapAction(async (appId: string | undefined, options: AppDeleteOptions): Promise<void> => {
    await runAppDelete(appId, options);
  }));
