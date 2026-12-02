import { input } from '@inquirer/prompts';
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import pc from 'picocolors';
import {
  AGENT_GITIGNORE_ENTRIES,
  ensureCredentialFileIgnored,
  ensureGitignoreEntries,
  getGeneratedConfigPath,
  updateGeneratedConfig,
  writeGeneratedConfig,
  type AgentGeneratedConfig,
} from '../../../apps/agent-config.js';
import { detectCsharpProjectDir, resolveCredentialDestination } from '../../../utils/credential-destination.js';
import { outputCredentials } from '../../../utils/env.js';
import { CliError, wrapAction } from '../../../utils/errors.js';
import { confirmAction, isInteractive } from '../../../utils/interactive.js';
import { outputJson } from '../../../utils/json-output.js';
import { logger } from '../../../utils/logger.js';
import {
  requireAgentAccount,
  resolveAgentName,
  resolveGraphPermissionsDefault,
  writeAgentCredentials,
  type AgentCredentials,
} from '../shared.js';
import { assertHttpsEndpoint, registerAgentBlueprintEndpoint, runCreateAgentBlueprint } from './actions.js';

export interface AgentBlueprintCreateOptions {
  json?: boolean;
  /** [OPTIONAL] HTTPS messaging endpoint to register on the blueprint right away. Prompted for interactively when omitted. */
  endpoint?: string;
  /** [OPTIONAL] Comma-separated Microsoft Graph delegated scopes (e.g. Mail.ReadWrite,Chat.ReadWrite) to grant and make inheritable by every agent identity created from this blueprint. */
  permissions?: string;
  /** [OPTIONAL] Working directory for the generated config file. Defaults to process.cwd(). */
  cwd?: string;
  /** [OPTIONAL] Path to write CLIENT_ID/CLIENT_SECRET/TENANT_ID to (.env or a C# project's `appsettings.json`). Printed to the terminal/JSON output instead when omitted. */
  env?: string;
  /** [OPTIONAL] Register the messaging endpoint against the dev-int TDP environment instead of production. Temporary workaround while Agent 365 message routing isn't confirmed live in production. */
  dev?: boolean;
}

export interface AgentBlueprintCreateOutput {
  agentBlueprintId: string;
  agentBlueprintObjectId: string;
  managedIdentityPrincipalId: string;
  messagingEndpoint?: string;
  generatedConfigPath: string;
  /** File CLIENT_ID/CLIENT_SECRET/TENANT_ID were written to, when a destination was chosen (.env, appsettings.json, etc). */
  credentialsFile?: string;
  /** CLIENT_ID/CLIENT_SECRET/TENANT_ID, present only when no credentialsFile destination was chosen (shown in the terminal/JSON output instead). */
  credentials?: AgentCredentials;
  /** Microsoft Graph delegated scopes granted and made inheritable, if any were requested via --permissions. */
  graphPermissions?: string[];
}

async function resolveOptionalEndpoint(endpointFlag: string | undefined, silent: boolean): Promise<string | undefined> {
  if (endpointFlag?.trim()) return endpointFlag.trim();
  if (silent || !isInteractive()) return undefined;

  const endpoint = await input({
    message: 'Messaging endpoint (HTTPS URL, press enter to skip and set it later):',
  });
  return endpoint.trim() || undefined;
}

/** Warns and confirms before overwriting an existing agent.generated.config.json in `cwd`. */
async function assertNoExistingConfig(cwd: string, silent: boolean): Promise<void> {
  const path = getGeneratedConfigPath(cwd);
  if (!existsSync(path)) return;

  if (!silent) {
    logger.info(pc.yellow(`A blueprint is already recorded in ${path} and will be overwritten.`));
  }
  const proceed = await confirmAction('Overwrite it with a new blueprint?', silent);
  if (!proceed) {
    throw new CliError(
      'AGENT_CONFIG_EXISTS',
      `${path} already exists.`,
      'Run this command from a different folder to keep the existing blueprint config.'
    );
  }
}

export function toAgentBlueprintCreateOutput(
  config: AgentGeneratedConfig,
  generatedConfigPath: string,
  credentialPath: string | undefined,
  credentials: AgentCredentials
): AgentBlueprintCreateOutput {
  return {
    agentBlueprintId: config.agentBlueprintId,
    agentBlueprintObjectId: config.agentBlueprintObjectId,
    managedIdentityPrincipalId: config.agentBlueprintServicePrincipalObjectId,
    ...(config.messagingEndpoint ? { messagingEndpoint: config.messagingEndpoint } : {}),
    generatedConfigPath,
    ...(credentialPath ? { credentialsFile: credentialPath } : { credentials }),
    ...(config.graphPermissions?.length ? { graphPermissions: config.graphPermissions } : {}),
  };
}

/**
 * In a C# project, `appsettings.json` is what actually gets read at
 * runtime, not `.env`. When `cwd` looks like one, point the tip at it with
 * `--env` so the credentials land somewhere the project picks up.
 */
function agentUserCreateHintFor(agentBlueprintId: string, cwd: string): string {
  const csharpProjectDir = detectCsharpProjectDir(cwd);
  if (!csharpProjectDir) return `teams agent user create ${agentBlueprintId}`;

  const appSettingsPath = join(csharpProjectDir, 'appsettings.json');
  return `teams agent user create ${agentBlueprintId} --env ${appSettingsPath}`;
}

function renderAgentBlueprintCreateResult(output: AgentBlueprintCreateOutput, cwd: string): void {
  logger.info('');
  logger.info(`${pc.dim('Agent blueprint ID:')} ${output.agentBlueprintId}`);
  logger.info(`${pc.dim('Managed identity principal ID:')} ${output.managedIdentityPrincipalId}`);
  if (output.messagingEndpoint) {
    logger.info(`${pc.dim('Messaging endpoint:')} ${output.messagingEndpoint}`);
  } else {
    logger.info(
      `${pc.dim('Messaging endpoint:')} not set yet — run ${pc.cyan('teams agent blueprint update --endpoint <url>')} once your agent is deployed.`
    );
  }
  logger.info(`${pc.dim('Generated config:')} ${output.generatedConfigPath}`);
  if (output.credentialsFile) {
    logger.info(
      `${pc.dim('Teams SDK credentials:')} ${output.credentialsFile} ${pc.dim('(CLIENT_ID/CLIENT_SECRET/TENANT_ID)')}`
    );
  }
  if (output.graphPermissions?.length) {
    logger.info(`${pc.dim('Inheritable Microsoft Graph permissions:')} ${output.graphPermissions.join(', ')}`);
  }
  logger.info('');
  logger.info(
    `${pc.dim('Tip:')} to also create an Agent 365 identity and agentic user for this blueprint, run ${pc.cyan(
      agentUserCreateHintFor(output.agentBlueprintId, cwd)
    )}.`
  );
  if (output.credentials) {
    outputCredentials(undefined, output.credentials, 'Teams SDK credentials:');
  }
}

export async function runAgentBlueprintCreate(
  nameArg: string | undefined,
  options: AgentBlueprintCreateOptions
): Promise<AgentBlueprintCreateOutput> {
  const silent = !!options.json;
  const cwd = options.cwd ?? process.cwd();
  await assertNoExistingConfig(cwd, silent);

  if (options.endpoint?.trim()) {
    assertHttpsEndpoint(options.endpoint.trim());
  }

  const credentialPath = await resolveCredentialDestination({
    explicit: options.env,
    interactive: !silent && isInteractive(),
    json: options.json,
    cwd,
  });

  const name = await resolveAgentName(nameArg, silent);
  const account = await requireAgentAccount(silent);

  const graphScopes = await resolveGraphPermissionsDefault(options.permissions, silent);
  const blueprint = await runCreateAgentBlueprint(name, account, silent, graphScopes);

  const config: AgentGeneratedConfig = {
    agentBlueprintName: name,
    agentBlueprintId: blueprint.agentBlueprintId,
    agentBlueprintObjectId: blueprint.agentBlueprintObjectId,
    agentBlueprintServicePrincipalObjectId: blueprint.agentBlueprintServicePrincipalObjectId,
    ...(blueprint.graphPermissions?.length ? { graphPermissions: blueprint.graphPermissions } : {}),
    completedAt: new Date().toISOString(),
  };

  const credentials: AgentCredentials = {
    CLIENT_ID: blueprint.agentBlueprintId,
    CLIENT_SECRET: blueprint.agentBlueprintClientSecret,
    TENANT_ID: account.tenantId,
  };
  try {
    writeGeneratedConfig(cwd, config);
    writeAgentCredentials(credentialPath, credentials);
    ensureGitignoreEntries(cwd, AGENT_GITIGNORE_ENTRIES);
    if (credentialPath) {
      ensureCredentialFileIgnored(cwd, credentialPath);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new CliError(
      'AGENT_CONFIG_WRITE_FAILED',
      `Agent blueprint ${blueprint.agentBlueprintId} (object ID ${blueprint.agentBlueprintObjectId}) was created in Microsoft Graph, but writing the local config/credentials in ${cwd} failed: ${reason}`,
      `The blueprint already exists -- don't retry this command, or you'll create a duplicate. Fix the local write issue, then manually record agentBlueprintId ${blueprint.agentBlueprintId} and agentBlueprintObjectId ${blueprint.agentBlueprintObjectId} in ${getGeneratedConfigPath(cwd)}, or delete the blueprint with \`teams agent blueprint delete ${blueprint.agentBlueprintId}\` and retry from scratch.`
    );
  }

  const endpoint = await resolveOptionalEndpoint(options.endpoint, silent);
  if (endpoint) {
    assertHttpsEndpoint(endpoint);
    await registerAgentBlueprintEndpoint(config.agentBlueprintId, endpoint, silent, options.dev);
    updateGeneratedConfig(cwd, { messagingEndpoint: endpoint });
    config.messagingEndpoint = endpoint;
  }

  const output = toAgentBlueprintCreateOutput(config, getGeneratedConfigPath(cwd), credentialPath, credentials);

  if (options.json) {
    outputJson(output);
    return output;
  }

  renderAgentBlueprintCreateResult(output, cwd);

  return output;
}

export const agentBlueprintCreateCommand = new Command('create')
  .description('Create an Agent 365 agent blueprint')
  .argument('[name]', 'Agent name')
  .option('--endpoint <url>', '[OPTIONAL] HTTPS messaging endpoint to register right away')
  .option(
    '--permissions <scopes>',
    '[OPTIONAL] Comma-separated Microsoft Graph delegated scopes (e.g. Mail.ReadWrite,Chat.ReadWrite) to grant and make inheritable by every agent identity created from this blueprint. Falls back to `teams config` agent-default-permissions when omitted.'
  )
  .option('--env <path>', '[OPTIONAL] Path to credentials file (.env or C# appsettings.json)')
  .option(
    '--dev',
    '[OPTIONAL] Register the messaging endpoint against the dev-int TDP environment instead of production'
  )
  .option('--json', '[OPTIONAL] Output as JSON')
  .action(
    wrapAction(async (nameArg: string | undefined, options: AgentBlueprintCreateOptions) => {
      await runAgentBlueprintCreate(nameArg, options);
    })
  );
