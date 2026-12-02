import { input, select } from '@inquirer/prompts';
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import pc from 'picocolors';
import {
  AGENT_GITIGNORE_ENTRIES,
  appendAgentUser,
  ensureCredentialFileIgnored,
  ensureGitignoreEntries,
  getGeneratedConfigPath,
  readGeneratedConfig,
  updateGeneratedConfig,
  writeGeneratedConfig,
  type AgentGeneratedConfig,
} from '../../../apps/agent-config.js';
import { agentChatLink } from '../../../apps/links.js';
import { outputCredentials } from '../../../utils/env.js';
import { resolveCredentialDestination } from '../../../utils/credential-destination.js';
import { printLinkBanner } from '../../../utils/browser.js';
import { CliError, wrapAction } from '../../../utils/errors.js';
import { confirmAction, isInteractive } from '../../../utils/interactive.js';
import { outputJson } from '../../../utils/json-output.js';
import { logger } from '../../../utils/logger.js';
import { assertHttpsEndpoint, registerAgentBlueprintEndpoint, runCreateAgentBlueprint } from '../blueprint/actions.js';
import {
  requireAgentAccount,
  resolveAgentName,
  resolveGraphPermissionsDefault,
  resolveLicenseDefault,
  resolveUsageLocationDefault,
  writeAgentCredentials,
  type AgentCredentials,
} from '../shared.js';
import {
  resolveExistingBlueprint,
  rollbackAgentIdentity,
  runCreateAgentIdentity,
  runCreateAgenticUser,
  validateUsageLocationFormat,
  type AgenticUserResult,
} from './actions.js';

export interface AgentUserCreateOptions {
  json?: boolean;
  /** [OPTIONAL] Name for a newly created blueprint. Only valid when no `blueprintId` argument is given. */
  blueprintName?: string;
  /** [OPTIONAL] Display name for the agentic user. Defaults to the blueprint's name when omitted. */
  userName?: string;
  /** [OPTIONAL] HTTPS messaging endpoint to register on a newly created blueprint. Only valid when no `blueprintId` argument is given. */
  endpoint?: string;
  /** [OPTIONAL] License SKU ID or part number to assign; `false` when `--no-license` was passed. */
  license?: string | false;
  /** [OPTIONAL] Two-letter country code to use as the agentic user's usage location, skipping detection/confirmation. */
  usageLocation?: string;
  /** [OPTIONAL] Working directory for the generated config file. Defaults to process.cwd(). */
  cwd?: string;
  /** [OPTIONAL] Internal: skips the "reuse an existing blueprint" prompt and always creates a new one. Used by `teams project new`. */
  forceNewBlueprint?: boolean;
  /** [OPTIONAL] Path to write CLIENT_ID/CLIENT_SECRET/TENANT_ID to (.env or a C# project's `appsettings.Development.json`). Printed to the terminal/JSON output instead when omitted. */
  env?: string;
  /** [OPTIONAL] Register the messaging endpoint against the dev-int TDP environment instead of production. Temporary workaround while Agent 365 message routing isn't confirmed live in production. */
  dev?: boolean;
}

export interface AgentUserCreateOutput {
  agentBlueprintId: string;
  agentIdentityId: string;
  agenticUserId: string;
  userPrincipalName: string;
  generatedConfigPath: string;
  /** Deep link that opens a 1:1 chat with the agentic user in Teams. */
  chatLink: string;
  /** File CLIENT_ID/CLIENT_SECRET/TENANT_ID were written to, when a destination was chosen (.env, appsettings.Development.json, etc). */
  credentialsFile?: string;
  /** CLIENT_ID/CLIENT_SECRET/TENANT_ID, present only when no credentialsFile destination was chosen (shown in the terminal/JSON output instead). */
  credentials?: AgentCredentials;
  /** Messaging endpoint registered on a newly created blueprint, if provided. */
  messagingEndpoint?: string;
  /** True when no local blueprint secret was found and Graph minted a fresh one for this run. */
  secretMinted?: boolean;
  /** True when a license was assigned automatically (the user picked one interactively). */
  licenseAssigned?: boolean;
  /** `skuPartNumber` of the license assigned, when `licenseAssigned` is true. */
  licenseSkuPartNumber?: string;
  /** True when no license was assigned (no interactive session, no available seats, or the call failed) and still needs to be done manually. */
  needsLicense?: boolean;
  /** True when this blueprint has no messaging endpoint registered (new, with none provided/entered, or reused with none already set), so the chat link has no running bot behind it yet. */
  needsEndpoint?: boolean;
}

export function renderAgentUserCreateResult(output: AgentUserCreateOutput): void {
  logger.info('');
  logger.info(`${pc.dim('Agent blueprint ID:')} ${output.agentBlueprintId}`);
  logger.info(`${pc.dim('Agent identity ID:')} ${output.agentIdentityId}`);
  logger.info(`${pc.dim('Agentic user object ID:')} ${output.agenticUserId}`);
  logger.info(`${pc.dim('Agentic user UPN:')} ${output.userPrincipalName}`);
  logger.info(`${pc.dim('Generated config:')} ${output.generatedConfigPath}`);
  if (output.messagingEndpoint) {
    logger.info(`${pc.dim('Messaging endpoint:')} ${output.messagingEndpoint}`);
  }
  if (output.credentialsFile) {
    logger.info(`${pc.dim('Credentials file:')} ${output.credentialsFile}`);
  }
  if (output.secretMinted) {
    logger.info(pc.dim('Note: no local client secret was found for this blueprint, so Microsoft Graph minted a new one.'));
  }
  if (output.licenseAssigned) {
    logger.info(pc.dim(`License ${output.licenseSkuPartNumber ?? ''} assigned.`.trim()));
  }
  if (output.needsLicense) {
    logger.info(
      pc.dim(
        'Note: no license was assigned. The agentic user needs a Microsoft 365 license with Teams/Exchange capability to be usable -- assign one manually in the Entra admin center.'
      )
    );
  }
  if (output.needsEndpoint) {
    logger.info(
      pc.yellow(
        'No messaging endpoint is registered for this blueprint -- the chat link below opens, but nothing will respond until a bot is running.'
      )
    );
  }
  logger.info('');
  printLinkBanner('Chat with agent in Teams', output.chatLink);
  if (output.credentials) {
    outputCredentials(undefined, output.credentials, 'Blueprint credentials:');
  }
}


/**
 * Resolves the blueprint ID to use when none was passed as an argument.
 *
 * - If `cwd` already has `agent.generated.config.json` (from a prior
 *   `teams agent blueprint create`/`teams agent user create` run), asks
 *   to confirm reusing that blueprint.
 * - If there's no local config, or the user declines reusing it, offers a
 *   choice: type in an existing blueprint ID, or create a brand new
 *   blueprint (returns `undefined`, telling the caller to create one).
 * - In silent/non-interactive mode, returns the local config's blueprint
 *   ID if present, otherwise `undefined` (caller creates a new blueprint).
 */
async function resolveBlueprintIdForUserCreate(cwd: string, silent: boolean): Promise<string | undefined> {
  const localConfig = existsSync(getGeneratedConfigPath(cwd)) ? tryReadGeneratedConfig(cwd) : undefined;

  if (localConfig?.agentBlueprintId) {
    const useLocal = await confirmAction(
      `Use blueprint ${pc.cyan(localConfig.agentBlueprintId)} (${localConfig.agentBlueprintName}) from agent.generated.config.json?`,
      silent
    );
    if (useLocal) return localConfig.agentBlueprintId;
  }

  if (silent || !isInteractive()) return undefined;

  const choice = await select({
    message: 'Agent blueprint:',
    choices: [
      { name: 'Enter an existing blueprint ID', value: 'existing' as const },
      { name: 'Create a new blueprint', value: 'new' as const },
    ],
  });
  if (choice === 'new') return undefined;

  const entered = await input({
    message: 'Agent blueprint ID:',
    validate: (value) => (value.trim() ? true : 'Agent blueprint ID cannot be empty.'),
  });
  return entered.trim();
}

/**
 * Resolves the display name for the agentic user itself, distinct from
 * the blueprint's name since a blueprint can be reused across many
 * agentic users. `--user-name` always wins; defaults to the blueprint
 * name when non-interactive/silent and no override was given.
 */
async function resolveAgenticUserName(
  agentBlueprintName: string,
  userNameOverride: string | undefined,
  silent: boolean
): Promise<string> {
  if (userNameOverride?.trim()) return userNameOverride.trim();
  if (silent || !isInteractive()) return agentBlueprintName;

  const name = await input({ message: 'Agentic user name:', default: agentBlueprintName });
  return name.trim() || agentBlueprintName;
}

/**
 * Asks for the messaging endpoint right after creating a brand new
 * blueprint. Skipped when reusing an existing blueprint. `--endpoint`
 * wins when given; otherwise optional.
 */
async function resolveOptionalEndpoint(endpointFlag: string | undefined, silent: boolean): Promise<string | undefined> {
  if (endpointFlag?.trim()) return endpointFlag.trim();
  if (silent || !isInteractive()) return undefined;

  const endpoint = await input({
    message: 'Messaging endpoint (HTTPS URL, press enter to skip and set it later):',
  });
  return endpoint.trim() || undefined;
}

function tryReadGeneratedConfig(cwd: string): AgentGeneratedConfig | undefined {
  try {
    return readGeneratedConfig(cwd);
  } catch {
    return undefined;
  }
}

/**
 * Warns and confirms before an explicit `[blueprintId]` argument silently
 * replaces a *different* blueprint's local config (its `agentUsers`,
 * permissions, endpoint) and credentials already recorded in `cwd`.
 */
async function assertNoConflictingLocalBlueprint(cwd: string, targetBlueprintId: string, silent: boolean): Promise<void> {
  const path = getGeneratedConfigPath(cwd);
  if (!existsSync(path)) return;

  const existing = tryReadGeneratedConfig(cwd);
  if (!existing || existing.agentBlueprintId === targetBlueprintId) return;

  if (!silent) {
    logger.info(
      pc.yellow(
        `${path} already records blueprint ${existing.agentBlueprintId} (${existing.agentBlueprintName}). Continuing will overwrite it, and its credentials, with blueprint ${targetBlueprintId}.`
      )
    );
  }
  const proceed = await confirmAction('Overwrite the local config with the new blueprint?', silent);
  if (!proceed) {
    throw new CliError(
      'AGENT_CONFIG_CONFLICT',
      `${path} already records a different blueprint (${existing.agentBlueprintId}).`,
      `Run this command from a different folder, or pass ${existing.agentBlueprintId} instead to add another agentic user to it.`
    );
  }
}

/**
 * One-shot command: `teams agent user create [blueprintId]` creates
 * everything needed for an Agent 365 agentic user.
 *
 * - With `blueprintId`: reuses the existing blueprint (local secret fast
 *   path, or a freshly minted Graph secret if run outside the folder that
 *   created it).
 * - Without it: checks `cwd` for a local blueprint to reuse (confirming
 *   first), otherwise offers to enter an existing blueprint ID or create
 *   a brand new one, exactly like `teams agent blueprint create`.
 *
 * Either way, it then creates the agent identity and the agentic user,
 * chaining all three Graph calls in one run, and (re)writes
 * `agent.generated.config.json`/`.env` in `cwd` for the resolved
 * blueprint so a later run in the same folder gets the fast path.
 */
export async function runAgentUserCreate(
  blueprintIdArg: string | undefined,
  options: AgentUserCreateOptions,
  /** Pre-resolved agent name, for callers (e.g. `teams project new`) that already prompted for it. */
  nameArg?: string,
  /** [OPTIONAL] Pre-fill for the "Blueprint name:" prompt when a new blueprint is created. Only used when `nameArg` is omitted. */
  nameDefault?: string
): Promise<AgentUserCreateOutput> {
  const silent = !!options.json;
  const cwd = options.cwd ?? process.cwd();

  if (options.endpoint?.trim()) {
    assertHttpsEndpoint(options.endpoint.trim());
  }
  if (blueprintIdArg) {
    await assertNoConflictingLocalBlueprint(cwd, blueprintIdArg, silent);
  }

  // Resolve license/usage-location defaults (and format-validate usage-location) up front, before any
  // Graph write, so a bad `--usage-location` or a stale config default fails before a blueprint/identity
  // is created instead of after.
  const licenseOption = await resolveLicenseDefault(options.license, silent);
  const usageLocationDefault = await resolveUsageLocationDefault(options.usageLocation, silent);
  const usageLocationOption = usageLocationDefault ? validateUsageLocationFormat(usageLocationDefault) : undefined;

  const credentialPath = await resolveCredentialDestination({
    explicit: options.env,
    interactive: !silent && isInteractive(),
    json: options.json,
    cwd,
  });

  const account = await requireAgentAccount(silent);

  let agentName: string;
  let agentBlueprintId: string;
  let agentBlueprintObjectId: string;
  let agentBlueprintServicePrincipalObjectId: string;
  let clientSecret: string;
  let secretMinted = false;
  let messagingEndpoint: string | undefined;
  /** Graph scopes granted/made inheritable on a brand-new blueprint, resolved from `agent-default-permissions`. Unset when reusing an existing blueprint. */
  let newBlueprintGraphPermissions: string[] | undefined;

  const resolvedBlueprintId =
    blueprintIdArg ?? (options.forceNewBlueprint ? undefined : await resolveBlueprintIdForUserCreate(cwd, silent));

  // Creation-only flags only make sense for a brand new blueprint, regardless of how it was resolved.
  if (resolvedBlueprintId && nameArg) {
    throw new CliError(
      'VALIDATION_CONFLICT',
      '`--blueprint-name` is ignored when reusing an existing blueprint.',
      blueprintIdArg
        ? 'Drop `--blueprint-name`, or omit `[blueprintId]` to create a new blueprint with that name.'
        : 'Drop `--blueprint-name`, or decline reusing the local blueprint when prompted to create a new one instead.'
    );
  }
  if (resolvedBlueprintId && options.endpoint) {
    throw new CliError(
      'VALIDATION_CONFLICT',
      '`--endpoint` is ignored when reusing an existing blueprint.',
      'Drop `--endpoint`, or use `teams agent blueprint update --endpoint <url>` to change an existing blueprint\u2019s endpoint.'
    );
  }

  if (resolvedBlueprintId) {
    const resolved = await resolveExistingBlueprint(resolvedBlueprintId, cwd, account, silent, credentialPath);
    agentName = resolved.agentBlueprintName;
    agentBlueprintId = resolved.agentBlueprintId;
    agentBlueprintObjectId = resolved.agentBlueprintObjectId;
    agentBlueprintServicePrincipalObjectId = resolved.agentBlueprintServicePrincipalObjectId;
    clientSecret = resolved.clientSecret;
    secretMinted = resolved.secretMinted;
  } else {
    agentName = await resolveAgentName(nameArg, silent, nameDefault);
    const graphScopes = await resolveGraphPermissionsDefault(undefined, silent);
    const blueprint = await runCreateAgentBlueprint(agentName, account, silent, graphScopes);
    agentBlueprintId = blueprint.agentBlueprintId;
    agentBlueprintObjectId = blueprint.agentBlueprintObjectId;
    agentBlueprintServicePrincipalObjectId = blueprint.agentBlueprintServicePrincipalObjectId;
    clientSecret = blueprint.agentBlueprintClientSecret;
    newBlueprintGraphPermissions = blueprint.graphPermissions;
  }

  // Persist now so a retry after endpoint-registration failure reuses this blueprint instead of minting another.
  // Preserve an existing config's agentUsers/graphPermissions/messagingEndpoint if it's for the same blueprint.
  // Safe variant: a corrupt config here just means "nothing to preserve", not a crash that strands the
  // already-created blueprint/secret.
  const existingConfig = existsSync(getGeneratedConfigPath(cwd)) ? tryReadGeneratedConfig(cwd) : undefined;
  const preservedConfig = existingConfig?.agentBlueprintId === agentBlueprintId ? existingConfig : undefined;

  const config: AgentGeneratedConfig = {
    ...preservedConfig,
    agentBlueprintName: agentName,
    agentBlueprintId,
    agentBlueprintObjectId,
    agentBlueprintServicePrincipalObjectId,
    ...(newBlueprintGraphPermissions?.length ? { graphPermissions: newBlueprintGraphPermissions } : {}),
    completedAt: new Date().toISOString(),
  };

  const credentials: AgentCredentials = {
    CLIENT_ID: agentBlueprintId,
    CLIENT_SECRET: clientSecret,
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
      `Agent blueprint ${agentBlueprintId} (object ID ${agentBlueprintObjectId}) ${
        resolvedBlueprintId ? 'was reused' : 'was created in Microsoft Graph'
      }, but writing the local config/credentials in ${cwd} failed: ${reason}`,
      resolvedBlueprintId
        ? 'Fix the local write issue, then retry -- this reuses the same blueprint, so running it again is safe.'
        : `The blueprint already exists -- don't retry this command, or you'll create a duplicate. Fix the local write issue, then manually record agentBlueprintId ${agentBlueprintId} and agentBlueprintObjectId ${agentBlueprintObjectId} in ${getGeneratedConfigPath(cwd)}, or delete the blueprint with \`teams agent blueprint delete ${agentBlueprintId}\` and retry from scratch.`
    );
  }

  if (!resolvedBlueprintId) {
    messagingEndpoint = await resolveOptionalEndpoint(options.endpoint, silent);
    if (messagingEndpoint) {
      assertHttpsEndpoint(messagingEndpoint);
      await registerAgentBlueprintEndpoint(agentBlueprintId, messagingEndpoint, silent, options.dev);
      updateGeneratedConfig(cwd, { messagingEndpoint });
    }
  }

  // Whether *any* endpoint is known for this blueprint -- freshly registered above, or already
  // on a reused blueprint's local config -- not just the one set by this run. Drives the
  // "no messaging endpoint" note so the chat link doesn't imply a bot is listening when none is set.
  const hasMessagingEndpoint = !!(messagingEndpoint || preservedConfig?.messagingEndpoint);


  const agenticUserName = await resolveAgenticUserName(agentName, options.userName, silent);
  const identity = await runCreateAgentIdentity(agenticUserName, agentBlueprintId, clientSecret, account, silent);

  // Tracks whether the Entra agentic user itself came into existence, so a later failure (e.g.
  // a bad --license) doesn't roll back an identity that's now legitimately paired with a user.
  let agenticUserCreated = false;
  let user: AgenticUserResult;
  try {
    user = await runCreateAgenticUser(
      agenticUserName,
      identity.agentIdentityId,
      account,
      silent,
      licenseOption,
      usageLocationOption,
      (created) => {
        agenticUserCreated = true;
        try {
          appendAgentUser(cwd, {
            agentIdentityId: identity.agentIdentityId,
            agenticUserId: created.agenticUserId,
            agenticUserName,
            userPrincipalName: created.userPrincipalName,
          });
        } catch (error) {
          throw new CliError(
            'AGENT_CONFIG_WRITE_FAILED',
            `Agentic user ${created.agenticUserId} (${created.userPrincipalName}) and identity ${identity.agentIdentityId} were created, but recording them locally failed: ${error instanceof Error ? error.message : String(error)}`,
            `Fix the local write issue and record these IDs in agent.generated.config.json. Do not rerun creation with the same name -- the user already exists; use \`teams agent user update ${created.agenticUserId}\` to finish setup, or \`teams agent user delete ${created.agenticUserId}\` to remove the created resources.`
          );
        }
      }
    );
  } catch (error) {
    if (!agenticUserCreated) {
      await rollbackAgentIdentity(identity.agentIdentityId, account, silent);
    }
    throw error;
  }

  const output: AgentUserCreateOutput = {
    agentBlueprintId,
    agentIdentityId: identity.agentIdentityId,
    agenticUserId: user.agenticUserId,
    userPrincipalName: user.userPrincipalName,
    generatedConfigPath: getGeneratedConfigPath(cwd),
    chatLink: agentChatLink(user.userPrincipalName),
    ...(credentialPath ? { credentialsFile: credentialPath } : { credentials }),
    ...(messagingEndpoint ? { messagingEndpoint } : {}),
    ...(secretMinted ? { secretMinted: true } : {}),
    ...(user.licenseAssigned ? { licenseAssigned: true } : {}),
    ...(user.licenseSkuPartNumber ? { licenseSkuPartNumber: user.licenseSkuPartNumber } : {}),
    ...(user.needsLicense ? { needsLicense: true } : {}),
    ...(!hasMessagingEndpoint ? { needsEndpoint: true } : {}),
  };

  if (options.json) {
    outputJson(output);
    return output;
  }

  renderAgentUserCreateResult(output);
  return output;
}

export const agentUserCreateCommand = new Command('create')
  .description('Create an Agent 365 agentic user (and its identity + blueprint if needed)')
  .argument('[blueprintId]', '[OPTIONAL] Existing agent blueprint ID to reuse. Creates a new blueprint if omitted.')
  .option(
    '--blueprint-name <name>',
    '[OPTIONAL] Name for a newly created blueprint. Not valid together with [blueprintId].'
  )
  .option('--user-name <name>', "[OPTIONAL] Display name for the agentic user. Defaults to the blueprint's name.")
  .option(
    '--endpoint <url>',
    '[OPTIONAL] HTTPS messaging endpoint to register on a newly created blueprint. Not valid together with [blueprintId].'
  )
  .option('--license <skuId>', '[OPTIONAL] License SKU ID or part number to assign to the agentic user. Falls back to `teams config` agent-default-license when omitted.')
  .option('--no-license', '[OPTIONAL] Skip license assignment (do it manually later)')
  .option(
    '--usage-location <code>',
    '[OPTIONAL] Two-letter country code for the agentic user\u2019s usage location (e.g. US). Falls back to `teams config` agent-default-usage-location when omitted.'
  )
  .option('--env <path>', '[OPTIONAL] Path to credentials file (.env or C# appsettings.json)')
  .option(
    '--dev',
    '[OPTIONAL] Register the messaging endpoint against the dev-int TDP environment instead of production'
  )
  .option('--json', '[OPTIONAL] Output as JSON')
  .action(
    wrapAction(async (blueprintIdArg: string | undefined, options: AgentUserCreateOptions) => {
      await runAgentUserCreate(blueprintIdArg, options, options.blueprintName);
    })
  );
