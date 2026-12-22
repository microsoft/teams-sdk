import { input } from '@inquirer/prompts';
import pc from 'picocolors';
import { getGeneratedConfigPath } from '../../apps/agent-config.js';
import { validateAppMetadataField } from '../../apps/validation.js';
import { outputCredentials } from '../../utils/env.js';
import { CliError } from '../../utils/errors.js';
import { confirmAction, isInteractive } from '../../utils/interactive.js';
import { outputJson } from '../../utils/json-output.js';
import { logger } from '../../utils/logger.js';
import { assertHttpsEndpoint } from '../agent/blueprint/actions.js';
import { resolveAgentBotAzureScope, runAgentBotCreate, type AgentBotCreateOutput } from '../agent/bot/create.js';
import { runAgentIdentityCreate } from '../agent/identity/create.js';
import { requireAgentAccount } from '../agent/shared.js';
import type { AppCreateOutput, AppCreateRunOptions, CreateOptions } from './create.js';

export interface AgenticAppCreateOptions extends CreateOptions {
  cwd?: string;
}

export interface AgenticAppCreateOutput extends AppCreateOutput {
  agentBlueprintId: string;
  agentIdentityObjectId: string;
  agentIdentityApplicationId: string;
  generatedConfigPath: string;
  needsRuntimeSetup: true;
  secretMinted?: boolean;
}

export async function runAgenticAppCreate(
  options: AgenticAppCreateOptions,
  runOptions: AppCreateRunOptions = {}
): Promise<AgenticAppCreateOutput | undefined> {
  const silent = !!options.json;
  const cwd = options.cwd ?? process.cwd();
  const identityId = options.identityObjectId?.trim();
  if (options.teamsManaged || (options.messagingMode !== undefined && options.messagingMode !== 'http') ||
    options.secret === false || options.signInAudience !== undefined ||
    options.serviceManagementReference !== undefined || options.colorIcon !== undefined ||
    options.outlineIcon !== undefined || options.createResourceGroup || options.region !== undefined) {
    throw new CliError('VALIDATION_CONFLICT',
      'Agentic apps support Azure bots, HTTPS messaging and existing resource groups only. Ordinary Entra app options, custom icons and socket mode are not supported.');
  }
  if (options.identityObjectId !== undefined && !identityId) {
    throw new CliError('VALIDATION_MISSING', '--identity-object-id cannot be empty.');
  }
  if (identityId && [options.blueprintId, options.blueprintName, options.identityName, options.env, options.envFile].some((value) => value !== undefined)) {
    throw new CliError('VALIDATION_CONFLICT', 'Reusing --identity-object-id cannot be combined with Blueprint, identity naming, or credential creation options.');
  }
  const name = options.name ?? runOptions.defaultName;
  if (name !== undefined) {
    const issue = validateAppMetadataField('shortName', name.trim(), 'create');
    if (issue) throw new CliError('VALIDATION_FORMAT', issue);
  }
  let endpoint = options.endpoint?.trim();
  if (endpoint !== undefined) assertHttpsEndpoint(endpoint);
  if (!identityId && !endpoint) {
    if (silent || !isInteractive()) throw new CliError('AGENT_ENDPOINT_REQUIRED', 'Provide --endpoint <https-url> for the bot.');
    endpoint = (await input({
      message: 'HTTPS messaging endpoint:',
      validate: (value: string): string | true => {
        try { assertHttpsEndpoint(value.trim()); return true; }
        catch (error) { return error instanceof Error ? error.message : String(error); }
      },
    })).trim();
    assertHttpsEndpoint(endpoint);
  }
  if ((silent || !isInteractive()) && (!options.subscription?.trim() || !options.resourceGroup?.trim())) {
    throw new CliError('VALIDATION_MISSING', '--subscription and --resource-group are required in JSON/non-interactive mode.');
  }
  if (!await confirmAction('Create an agentic Teams app and Azure bot, creating an AAI if none was supplied?', silent)) return undefined;
  const account = await requireAgentAccount(silent);
  const scope = await resolveAgentBotAzureScope(options, account.tenantId);
  const created = identityId ? undefined : await runAgentIdentityCreate(options.blueprintId, {
    identityName: options.identityName ?? name, blueprintName: options.blueprintName,
    env: options.envFile ?? options.env, cwd, json: options.json,
  }, { suppressResult: true });
  const targetId = identityId ?? created?.agentIdentityObjectId;
  if (!targetId) throw new CliError('AGENT_IDENTITY_FAILED', 'Identity creation returned no Object ID.');
  let bot: AgentBotCreateOutput;
  try {
    bot = await runAgentBotCreate(targetId, { ...options, ...scope, name, endpoint, cwd }, { suppressResult: true });
  } catch (error) {
    if (!silent && !runOptions.suppressCredentialOutput && created?.credentials) {
      outputCredentials(undefined, created.credentials, 'Retained Blueprint credentials:');
    }
    throw new CliError(
      'AGENT_BOT_FAILED',
      `${created ? `Identity ${targetId} was created, but` : `For identity ${targetId},`} bot/app provisioning did not complete: ${error instanceof Error ? error.message : String(error)}`,
      `Keep ${getGeneratedConfigPath(cwd)} if present. Retry \`teams app create --agentic --identity-object-id ${targetId} --subscription ${JSON.stringify(scope.subscription)} --resource-group ${JSON.stringify(scope.resourceGroup)}${endpoint ? ` --endpoint ${JSON.stringify(endpoint)}` : ''}${name ? ` --name ${JSON.stringify(name.trim())}` : ''}\` to resume without creating another identity.${created?.credentialsFile ? ` Blueprint credentials remain in ${created.credentialsFile}.` : ' If Blueprint credentials were not saved, rotate the Blueprint secret before configuring runtime authentication.'}`
    );
  }
  const output: AgenticAppCreateOutput = {
    ...bot, socketMode: false, agentIdentityApplicationId: bot.botId,
    ...(created?.credentialsFile ? { credentialsFile: created.credentialsFile } : {}),
    ...(created?.credentials ? { credentials: created.credentials } : {}),
    ...(created?.secretMinted ? { secretMinted: true } : {}),
  };
  if (silent) outputJson(output);
  else {
    logger.info(pc.bold(pc.green('Agentic Teams app created.')));
    logger.info(`${pc.dim('Name:')} ${output.appName}`);
    logger.info(`${pc.dim('Agent identity Object ID:')} ${output.agentIdentityObjectId}`);
    logger.info(`${pc.dim('Bot / identity Application ID:')} ${output.botId}`);
    logger.info(`${pc.dim('Teams app ID:')} ${output.teamsAppId}`);
    logger.info(`${pc.dim('Install app:')} ${output.installLink}`);
    if (!runOptions.suppressCredentialOutput) {
      if (output.credentialsFile) logger.info(`${pc.dim('Blueprint credentials:')} ${output.credentialsFile}`);
      if (output.credentials) outputCredentials(undefined, output.credentials, 'Blueprint credentials:');
    }
    logger.info(pc.yellow('Configure and verify AAI-aware runtime authentication before running the bot.'));
  }
  return output;
}
