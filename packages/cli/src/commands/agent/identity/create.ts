import { input } from '@inquirer/prompts';
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import pc from 'picocolors';
import {
  AGENT_GITIGNORE_ENTRIES,
  ensureCredentialFileIgnored,
  ensureGitignoreEntries,
  getGeneratedConfigPath,
  readGeneratedConfig,
  saveAgentIdentity,
  writeGeneratedConfig,
} from '../../../apps/agent-config.js';
import { getAgentIdentity } from '../../../apps/graph.js';
import { getAzAccessToken } from '../../../utils/az.js';
import { resolveCredentialDestination } from '../../../utils/credential-destination.js';
import { outputCredentials } from '../../../utils/env.js';
import { CliError, wrapAction } from '../../../utils/errors.js';
import { isInteractive } from '../../../utils/interactive.js';
import { outputJson } from '../../../utils/json-output.js';
import { logger } from '../../../utils/logger.js';
import { runCreateAgentBlueprint } from '../blueprint/actions.js';
import {
  confirmBlueprintOverwrite, resolveBlueprintIdForCreate, resolveExistingBlueprint, type ResolvedBlueprint,
} from '../blueprint/resolve.js';
import {
  requireAgentAccount, resolveAgentName, resolveGraphPermissionsDefault,
  writeAgentCredentials, type AgentCredentials,
} from '../shared.js';
import { runCreateAgentIdentity } from './actions.js';

export interface AgentIdentityCreateOptions {
  identityName?: string;
  blueprintName?: string;
  env?: string;
  json?: boolean;
  cwd?: string;
}

export interface AgentIdentityCreateOutput {
  agentBlueprintId: string;
  agentIdentityObjectId: string;
  agentIdentityApplicationId: string;
  generatedConfigPath: string;
  credentialsFile?: string;
  credentials?: AgentCredentials;
  secretMinted?: boolean;
}

export interface AgentIdentityCreateRunOptions {
  suppressResult?: boolean;
}

export async function runAgentIdentityCreate(
  blueprintIdArg: string | undefined,
  options: AgentIdentityCreateOptions,
  runOptions: AgentIdentityCreateRunOptions = {}
): Promise<AgentIdentityCreateOutput> {
  const cwd = options.cwd ?? process.cwd();
  const silent = !!options.json;
  if (options.identityName !== undefined && !options.identityName.trim()) {
    throw new CliError('AGENT_NAME_REQUIRED', 'Identity name cannot be empty.');
  }
  if (blueprintIdArg !== undefined && !blueprintIdArg.trim()) {
    throw new CliError('AGENT_BLUEPRINT_ID_REQUIRED', 'Agent blueprint ID cannot be empty.');
  }
  const localConfig = existsSync(getGeneratedConfigPath(cwd)) ? readGeneratedConfig(cwd) : undefined;
  const blueprintId = blueprintIdArg?.trim() ?? await resolveBlueprintIdForCreate(localConfig, silent);
  if (blueprintId && options.blueprintName !== undefined) {
    throw new CliError(
      'VALIDATION_CONFLICT', '--blueprint-name is only valid when creating a new blueprint.',
      'Drop --blueprint-name to reuse an existing blueprint.'
    );
  }
  await confirmBlueprintOverwrite(localConfig, blueprintId, cwd, silent);
  const existing = blueprintId?.toLowerCase() === localConfig?.agentBlueprintId.toLowerCase()
    ? localConfig : undefined;
  const credentialPath = await resolveCredentialDestination({
    explicit: options.env, interactive: !silent && isInteractive(), json: options.json, cwd,
  });
  const account = await requireAgentAccount(silent);
  let blueprint: ResolvedBlueprint;
  let graphPermissions: string[] | undefined;
  if (blueprintId) {
    blueprint = await resolveExistingBlueprint(blueprintId, cwd, account, silent, credentialPath);
  } else {
    const name = await resolveAgentName(options.blueprintName, silent, options.identityName);
    const scopes = await resolveGraphPermissionsDefault(undefined, silent);
    const created = await runCreateAgentBlueprint(name, account, silent, scopes);
    graphPermissions = created.graphPermissions;
    blueprint = {
      ...created, agentBlueprintName: name,
      clientSecret: created.agentBlueprintClientSecret, secretMinted: false,
    };
  }
  const credentials: AgentCredentials = {
    CLIENT_ID: blueprint.agentBlueprintId,
    CLIENT_SECRET: blueprint.clientSecret,
    TENANT_ID: account.tenantId,
  };
  // Persist the one-time blueprint credential before making any more remote writes.
  try {
    ensureGitignoreEntries(cwd, AGENT_GITIGNORE_ENTRIES);
    if (credentialPath) ensureCredentialFileIgnored(cwd, credentialPath);
    writeGeneratedConfig(cwd, {
      ...existing,
      agentBlueprintId: blueprint.agentBlueprintId,
      agentBlueprintObjectId: blueprint.agentBlueprintObjectId,
      agentBlueprintServicePrincipalObjectId: blueprint.agentBlueprintServicePrincipalObjectId,
      agentBlueprintName: blueprint.agentBlueprintName,
      ...(graphPermissions?.length ? { graphPermissions } : {}),
      completedAt: existing?.completedAt ?? new Date().toISOString(),
    });
    writeAgentCredentials(credentialPath, credentials);
  } catch (error) {
    throw new CliError(
      'AGENT_CONFIG_WRITE_FAILED',
      `Could not save configuration for blueprint ${blueprint.agentBlueprintId}: ${error instanceof Error ? error.message : String(error)}`,
      `The blueprint still exists; fix the local write issue, then retry with \`teams agent identity create ${blueprint.agentBlueprintId}\`.`
    );
  }
  const name = options.identityName?.trim() ?? (
    !silent && isInteractive()
      ? (await input({
          message: 'Agent identity name:',
          default: blueprint.agentBlueprintName,
          validate: (value) => value.trim() ? true : 'Identity name cannot be empty.',
        })).trim()
      : blueprint.agentBlueprintName
  );
  const created = await runCreateAgentIdentity(name, blueprint.agentBlueprintId, blueprint.clientSecret, account, silent);
  let identityClientId: string;
  try {
    saveAgentIdentity(cwd, { agentIdentityObjectId: created.agentIdentityObjectId, agentIdentityName: name });
    const graphToken = await getAzAccessToken('https://graph.microsoft.com', account.tenantId);
    const identity = await getAgentIdentity(graphToken, created.agentIdentityObjectId);
    identityClientId = identity.appId;
    saveAgentIdentity(cwd, {
      agentIdentityObjectId: created.agentIdentityObjectId,
      agentIdentityApplicationId: identityClientId,
      agentIdentityName: name,
    });
  } catch (error) {
    throw new CliError(
      'AGENT_IDENTITY_FAILED',
      `Identity ${created.agentIdentityObjectId} was created, but recording or resolving it failed: ${error instanceof Error ? error.message : String(error)}`,
      `Do not create another identity. Use \`teams app create --agentic --identity-object-id ${created.agentIdentityObjectId} --endpoint <https-url> --subscription <id> --resource-group <name>\` after resolving the error.`
    );
  }
  const output: AgentIdentityCreateOutput = {
    agentBlueprintId: blueprint.agentBlueprintId,
    agentIdentityObjectId: created.agentIdentityObjectId,
    agentIdentityApplicationId: identityClientId,
    generatedConfigPath: getGeneratedConfigPath(cwd),
    ...(credentialPath ? { credentialsFile: credentialPath } : { credentials }),
    ...(blueprint.secretMinted ? { secretMinted: true } : {}),
  };
  if (runOptions.suppressResult) return output;

  if (options.json) {
    outputJson(output);
  } else {
    logger.info(`${pc.dim('Agent blueprint ID:')} ${output.agentBlueprintId}`);
    logger.info(`${pc.dim('Agent identity Object ID:')} ${output.agentIdentityObjectId}`);
    logger.info(`${pc.dim('Agent identity Application ID:')} ${output.agentIdentityApplicationId}`);
    logger.info(`${pc.dim('Generated config:')} ${output.generatedConfigPath}`);
    if (output.secretMinted) logger.info(pc.dim('A new Blueprint client secret was minted.'));
    if (output.credentialsFile) logger.info(`${pc.dim('Blueprint credentials:')} ${output.credentialsFile}`);
    if (output.credentials) outputCredentials(undefined, output.credentials, 'Blueprint credentials:');
    logger.info(`${pc.dim('Create a Teams app:')} ${pc.cyan(`teams app create --agentic --identity-object-id ${output.agentIdentityObjectId} --endpoint <url> --subscription <id> --resource-group <name>`)}`);
  }
  return output;
}

export const agentIdentityCreateCommand = new Command('create')
  .description('Create an Agent 365 identity, reusing or creating a blueprint, without an agentic user')
  .argument('[blueprintId]', '[OPTIONAL] Parent blueprint client ID; offers local reuse or creates a new blueprint when omitted')
  .option('--identity-name <name>', 'Identity display name; defaults to the blueprint name in non-interactive mode')
  .option('--blueprint-name <name>', '[OPTIONAL] Name for a new blueprint; defaults to the identity name. Invalid when reusing a blueprint.')
  .option('--env <path>', '[OPTIONAL] Path for Blueprint credentials (.env or C# appsettings.json)')
  .option('--json', '[OPTIONAL] Output as JSON')
  .action(wrapAction(async (blueprintId: string | undefined, options: AgentIdentityCreateOptions) => {
    await runAgentIdentityCreate(blueprintId, options);
  }));
