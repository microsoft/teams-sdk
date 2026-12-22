import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { CliError } from '../utils/errors.js';
import type { AzureContext } from './bot-handler.js';
import type { AzureBotDeleteTarget } from './bot-delete.js';

const GENERATED_CONFIG_FILENAME = 'agent.generated.config.json';

/** One agentic user created under a blueprint via `teams agent user create`. */
export interface AgentUserRecord {
  agentIdentityObjectId: string;
  agentIdentityApplicationId?: string;
  agenticUserId: string;
  /** Display name of the agentic user. */
  agenticUserName: string;
  userPrincipalName: string;
}

export interface AgentIdentityRecord {
  agentIdentityObjectId: string;
  agentIdentityName: string;
  agentIdentityApplicationId?: string;
}

export interface AgentBotRecord {
  agentIdentityObjectId: string;
  agentIdentityApplicationId: string;
  manifestId: string;
  teamsAppId?: string;
  name: string;
  endpoint: string;
  azure: AzureContext;
  stage: 'pending' | 'registered' | 'complete';
  botDeleted?: true;
  appDeleted?: true;
}

/** Shape of `agent.generated.config.json`, written by `teams agent blueprint create`. */
export interface AgentGeneratedConfig {
  /** Display name of the agent blueprint. */
  agentBlueprintName: string;
  agentBlueprintId: string;
  agentBlueprintObjectId: string;
  /** Object ID of the blueprint's service principal -- the managed identity used for the agent. */
  agentBlueprintServicePrincipalObjectId: string;
  messagingEndpoint?: string;
  /** Agentic users created under this blueprint via `teams agent user create`, in creation order. A blueprint can be reused across many. */
  agentUsers?: AgentUserRecord[];
  agentIdentities?: AgentIdentityRecord[];
  agentBots?: AgentBotRecord[];
  /** Microsoft Graph delegated scopes granted and made inheritable at create time via --permissions. */
  graphPermissions?: string[];
  completedAt: string;
}

interface StoredIdentityIds {
  agentIdentityObjectId?: string;
  agentIdentityApplicationId?: string;
  agentIdentityId?: string;
  agentIdentityClientId?: string;
}

type StoredIdentityRecord<T> = Omit<T, 'agentIdentityObjectId' | 'agentIdentityApplicationId'> & StoredIdentityIds;
type StoredAgentConfig = Omit<AgentGeneratedConfig, 'agentIdentities' | 'agentUsers' | 'agentBots'> & {
  agentIdentities?: StoredIdentityRecord<AgentIdentityRecord>[];
  agentUsers?: StoredIdentityRecord<AgentUserRecord>[];
  agentBots?: StoredIdentityRecord<AgentBotRecord>[];
};

function resolveStoredIdentityId(
  current: string | undefined,
  legacy: string | undefined,
  currentKey: string,
  legacyKey: string
): string | undefined {
  if ((current !== undefined && (typeof current !== 'string' || !current.trim())) ||
    (legacy !== undefined && (typeof legacy !== 'string' || !legacy.trim()))) {
    throw new Error(`Invalid identity identifier in ${currentKey} or ${legacyKey}.`);
  }
  if (current !== undefined && legacy !== undefined && current.toLowerCase() !== legacy.toLowerCase()) {
    throw new Error(`Conflicting ${currentKey} and ${legacyKey}; repair the file before continuing.`);
  }
  return current ?? legacy;
}

function normalizeIdentityRecord<T extends StoredIdentityIds>(
  record: T
): Omit<T, 'agentIdentityId' | 'agentIdentityClientId'> & { agentIdentityObjectId: string } {
  const { agentIdentityId, agentIdentityClientId, ...rest } = record;
  const objectId = resolveStoredIdentityId(record.agentIdentityObjectId, agentIdentityId, 'agentIdentityObjectId', 'agentIdentityId');
  const applicationId = resolveStoredIdentityId(record.agentIdentityApplicationId, agentIdentityClientId, 'agentIdentityApplicationId', 'agentIdentityClientId');
  if (!objectId) throw new Error('An identity record is missing agentIdentityObjectId.');
  return {
    ...rest, agentIdentityObjectId: objectId,
    ...(applicationId !== undefined ? { agentIdentityApplicationId: applicationId } : {}),
  };
}

function normalizeAgentConfig(config: StoredAgentConfig): AgentGeneratedConfig {
  const { agentIdentities, agentUsers, agentBots, ...rest } = config;
  return {
    ...rest,
    ...(agentIdentities !== undefined ? { agentIdentities: agentIdentities.map(normalizeIdentityRecord) } : {}),
    ...(agentUsers !== undefined ? { agentUsers: agentUsers.map(normalizeIdentityRecord) } : {}),
    ...(agentBots !== undefined ? {
      agentBots: agentBots.map((record): AgentBotRecord => {
        const bot = normalizeIdentityRecord(record);
        if (!bot.agentIdentityApplicationId) throw new Error('A bot record is missing agentIdentityApplicationId.');
        return { ...bot, agentIdentityApplicationId: bot.agentIdentityApplicationId };
      }),
    } : {}),
  };
}

export function resolveAgentIdentityId(id: string | undefined, config: AgentGeneratedConfig | undefined): string {
  if (id?.trim()) return id.trim();
  const ids = [...new Set([
    ...(config?.agentIdentities ?? []),
    ...(config?.agentUsers ?? []),
    ...(config?.agentBots ?? []),
  ].map((record) => record.agentIdentityObjectId.toLowerCase()))];
  if (id !== undefined || ids.length !== 1) {
    throw new CliError(
      'VALIDATION_MISSING',
      'An agent identity object ID is required unless exactly one identity is recorded locally.',
      'Pass the identity object ID as an argument.'
    );
  }
  return ids[0];
}

export function getGeneratedConfigPath(cwd: string): string {
  return join(cwd, GENERATED_CONFIG_FILENAME);
}

/**
 * Read and parse `agent.generated.config.json` from the given directory.
 * Throws CliError('AGENT_CONFIG_NOT_FOUND', ...) if missing or unreadable.
 */
export function readGeneratedConfig(cwd: string): AgentGeneratedConfig {
  const path = getGeneratedConfigPath(cwd);

  if (!existsSync(path)) {
    throw new CliError(
      'AGENT_CONFIG_NOT_FOUND',
      `${GENERATED_CONFIG_FILENAME} was not found in ${cwd}.`,
      'Run `teams agent blueprint create <name>` from this folder first.'
    );
  }

  try {
    const raw = readFileSync(path, 'utf-8');
    return normalizeAgentConfig(JSON.parse(raw) as StoredAgentConfig);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Unknown error';
    throw new CliError(
      'AGENT_CONFIG_NOT_FOUND',
      `Failed to read ${path}: ${reason}`,
      'Repair this file, or explicitly move it aside to start fresh. The existing config has not been overwritten.'
    );
  }
}

export function writeGeneratedConfig(cwd: string, config: AgentGeneratedConfig): void {
  writeFileSync(getGeneratedConfigPath(cwd), `${JSON.stringify(config, null, 2)}\n`);
}

/** Merge `patch` into the existing generated config and write it back. */
export function updateGeneratedConfig(cwd: string, patch: Partial<AgentGeneratedConfig>): AgentGeneratedConfig {
  const config = { ...readGeneratedConfig(cwd), ...patch };
  writeGeneratedConfig(cwd, config);
  return config;
}

export function readBlueprintConfig(cwd: string, blueprintId: string): AgentGeneratedConfig | undefined {
  if (!existsSync(getGeneratedConfigPath(cwd))) return undefined;
  const config = readGeneratedConfig(cwd);
  if (config.agentBlueprintId.toLowerCase() !== blueprintId.toLowerCase()) {
    throw new CliError(
      'AGENT_CONFIG_CONFLICT',
      `${getGeneratedConfigPath(cwd)} already records blueprint ${config.agentBlueprintId}, not ${blueprintId}.`,
      'Run this command from a separate folder to preserve the existing configuration and credentials.'
    );
  }
  return config;
}

export function saveAgentIdentity(cwd: string, identity: AgentIdentityRecord): void {
  const config = readGeneratedConfig(cwd);
  const identities = config.agentIdentities ?? [];
  updateGeneratedConfig(cwd, {
    agentIdentities: [
      ...identities.filter((item) => item.agentIdentityObjectId !== identity.agentIdentityObjectId),
      identity,
    ],
  });
}

export function saveAgentBot(cwd: string, bot: AgentBotRecord): void {
  const config = readGeneratedConfig(cwd);
  updateGeneratedConfig(cwd, {
    agentBots: [
      ...(config.agentBots ?? []).filter((item) => item.agentIdentityObjectId !== bot.agentIdentityObjectId),
      bot,
    ],
  });
}

function updateCompletedAgentBots(cwd: string, update: (bot: AgentBotRecord) => AgentBotRecord): void {
  if (!existsSync(getGeneratedConfigPath(cwd))) return;
  try {
    const config = readGeneratedConfig(cwd);
    const current = config.agentBots ?? [];
    const updated = current.map((bot) =>
      bot.stage === 'complete' && !bot.botDeleted && !bot.appDeleted ? update(bot) : bot
    );
    if (updated.some((bot, index) => bot !== current[index])) {
      updateGeneratedConfig(cwd, { agentBots: updated });
    }
  } catch (error) {
    throw new CliError(
      'AGENT_CONFIG_WRITE_FAILED',
      `The remote update succeeded, but synchronizing its local agentic checkpoint failed: ${error instanceof Error ? error.message : String(error)}`,
      'Repair agent.generated.config.json and retry the update to synchronize its completed checkpoint. Do not recreate the identity or bot.'
    );
  }
}

export function syncAgentAppName(cwd: string, teamsAppId: string, manifestId: string, name: string): void {
  updateCompletedAgentBots(cwd, (bot) => {
    const matches = bot.teamsAppId
      ? bot.teamsAppId.toLowerCase() === teamsAppId.toLowerCase()
      : bot.manifestId.toLowerCase() === manifestId.toLowerCase();
    return matches && bot.name !== name ? { ...bot, name } : bot;
  });
}

export function syncAgentBotEndpoint(cwd: string, azure: AzureContext, botId: string, endpoint: string): void {
  updateCompletedAgentBots(cwd, (bot) => {
    const matches = bot.agentIdentityApplicationId.toLowerCase() === botId.toLowerCase() &&
      bot.azure.subscription.toLowerCase() === azure.subscription.toLowerCase() &&
      bot.azure.resourceGroup.toLowerCase() === azure.resourceGroup.toLowerCase() &&
      bot.azure.tenantId.toLowerCase() === azure.tenantId.toLowerCase() &&
      (!azure.name || (bot.azure.name ?? bot.agentIdentityApplicationId).toLowerCase() === azure.name.toLowerCase());
    return matches && bot.endpoint !== endpoint ? { ...bot, endpoint } : bot;
  });
}

export function markAgentBotDeleted(cwd: string, target: AzureBotDeleteTarget): void {
  if (!existsSync(getGeneratedConfigPath(cwd))) return;
  const config = readGeneratedConfig(cwd);
  const matches = (bot: AgentBotRecord): boolean =>
    bot.agentIdentityApplicationId.toLowerCase() === target.botId.toLowerCase() &&
    bot.azure.subscription.toLowerCase() === target.subscription.toLowerCase() &&
    bot.azure.resourceGroup.toLowerCase() === target.resourceGroup.toLowerCase() &&
    (!target.azureName || (bot.azure.name ?? bot.agentIdentityApplicationId).toLowerCase() === target.azureName.toLowerCase());
  if (!config.agentBots?.some(matches)) return;
  try {
    updateGeneratedConfig(cwd, {
      agentBots: config.agentBots.map((bot) => matches(bot) ? { ...bot, botDeleted: true } : bot),
    });
  } catch (error) {
    throw new CliError(
      'AGENT_CONFIG_WRITE_FAILED',
      `Bot ${target.botId} was deleted, but updating its local recovery record failed: ${error instanceof Error ? error.message : String(error)}`,
      'Fix the local write issue and retry deletion with the same Azure scope. Keep the Teams app cleanup record.'
    );
  }
}

export function markAgentAppDeleted(cwd: string, teamsAppId: string, manifestId: string): void {
  if (!existsSync(getGeneratedConfigPath(cwd))) return;
  try {
    const config = readGeneratedConfig(cwd);
    const matches = (bot: AgentBotRecord): boolean => bot.teamsAppId
      ? bot.teamsAppId.toLowerCase() === teamsAppId.toLowerCase()
      : bot.manifestId.toLowerCase() === manifestId.toLowerCase();
    if (!config.agentBots?.some(matches)) return;
    updateGeneratedConfig(cwd, {
      agentBots: config.agentBots.map((bot) => matches(bot) ? { ...bot, teamsAppId, appDeleted: true } : bot),
    });
  } catch (error) {
    throw new CliError(
      'AGENT_CONFIG_WRITE_FAILED',
      `Teams app ${teamsAppId} was deleted, but updating its local recovery record failed: ${error instanceof Error ? error.message : String(error)}`,
      'Repair the local write issue and mark the matching app record appDeleted: true. Any selected bot or Entra app cleanup may already have completed.'
    );
  }
}

/** Append a newly-created agentic user record to the config's `agentUsers` list. */
export function appendAgentUser(cwd: string, user: AgentUserRecord): AgentGeneratedConfig {
  const config = readGeneratedConfig(cwd);
  return updateGeneratedConfig(cwd, { agentUsers: [...(config.agentUsers ?? []), user] });
}

/** Patch the `agentUsers` record matching `agenticUserId` in place (e.g. after a rename). No-op if not found. */
export function updateAgentUser(
  cwd: string,
  agenticUserId: string,
  patch: Partial<AgentUserRecord>
): AgentGeneratedConfig {
  const config = readGeneratedConfig(cwd);
  const agentUsers = (config.agentUsers ?? []).map((user) =>
    user.agenticUserId === agenticUserId ? { ...user, ...patch } : user
  );
  return updateGeneratedConfig(cwd, { agentUsers });
}

/** Remove the `agentUsers` record matching `agenticUserId` (e.g. after deletion). No-op if not found. */
export function removeAgentUser(cwd: string, agenticUserId: string): AgentGeneratedConfig {
  const config = readGeneratedConfig(cwd);
  const agentUsers = (config.agentUsers ?? []).filter((user) => user.agenticUserId !== agenticUserId);
  return updateGeneratedConfig(cwd, { agentUsers });
}

/** Config file `teams agent blueprint create` writes that should never be committed. */
export const AGENT_GITIGNORE_ENTRIES = [GENERATED_CONFIG_FILENAME];

/**
 * Append any of `entries` missing from `cwd`'s `.gitignore` (created if
 * absent). Used so the generated config/secret files -- and the .env Teams
 * SDK credentials merged alongside them -- never get committed.
 */
export function ensureGitignoreEntries(cwd: string, entries: string[]): void {
  const gitignorePath = join(cwd, '.gitignore');
  const existing = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf-8') : '';
  const existingLines = new Set(existing.split('\n').map((line) => line.trim()));

  const missing = entries.filter((entry) => !existingLines.has(entry));
  if (missing.length === 0) return;

  const prefix = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  writeFileSync(gitignorePath, `${existing}${prefix}${missing.join('\n')}\n`);
}

/**
 * Ignore a credential file wherever a `.gitignore` can actually reach it. A
 * `.gitignore` pattern can't ignore a path outside the directory tree it
 * lives in -- `cwd`'s `.gitignore` has no effect on `--env ../creds.env`,
 * so that file would stay a plain untracked-but-uncovered file one
 * `git add -A` away from being committed to whatever repo contains it.
 * When `filePath` is outside `cwd`, this writes to a `.gitignore` next to
 * the file itself instead.
 */
export function ensureCredentialFileIgnored(cwd: string, filePath: string): void {
  const resolvedPath = resolve(filePath);
  const relativeToCwd = relative(cwd, resolvedPath);
  const isInsideCwd = !relativeToCwd.startsWith('..') && !isAbsolute(relativeToCwd);

  if (isInsideCwd) {
    ensureGitignoreEntries(cwd, [relativeToCwd.split(sep).join('/')]);
  } else {
    ensureGitignoreEntries(dirname(resolvedPath), [basename(resolvedPath)]);
  }
}
