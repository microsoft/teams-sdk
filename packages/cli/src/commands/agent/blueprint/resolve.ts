import type { AccountInfo } from '@azure/msal-node';
import { input, select } from '@inquirer/prompts';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import pc from 'picocolors';
import { getGeneratedConfigPath, readGeneratedConfig, type AgentGeneratedConfig } from '../../../apps/agent-config.js';
import { addBlueprintSecret } from '../../../apps/graph.js';
import { getAzAccessToken } from '../../../utils/az.js';
import { readCredentialValue } from '../../../utils/env.js';
import { CliError } from '../../../utils/errors.js';
import { confirmAction, isInteractive } from '../../../utils/interactive.js';
import { logger } from '../../../utils/logger.js';
import { withAgentSpinner } from '../shared.js';
import { resolveAgentBlueprint } from './actions.js';

export interface ResolvedBlueprint {
  agentBlueprintId: string;
  agentBlueprintObjectId: string;
  agentBlueprintServicePrincipalObjectId: string;
  agentBlueprintName: string;
  clientSecret: string;
  secretMinted: boolean;
}

export async function confirmBlueprintReuse(
  config: AgentGeneratedConfig | undefined,
  silent: boolean
): Promise<string | undefined> {
  if (!config?.agentBlueprintId) return undefined;
  if (silent || !isInteractive()) return config.agentBlueprintId;
  const useLocal = await confirmAction(
    `Use blueprint ${pc.cyan(config.agentBlueprintId)} (${config.agentBlueprintName}) from agent.generated.config.json?`,
    silent
  );
  return useLocal ? config.agentBlueprintId : undefined;
}

export async function resolveBlueprintIdForCreate(
  config: AgentGeneratedConfig | undefined,
  silent: boolean
): Promise<string | undefined> {
  const localBlueprintId = await confirmBlueprintReuse(config, silent);
  if (localBlueprintId) return localBlueprintId;
  if (silent || !isInteractive()) return undefined;
  const choice = await select({
    message: 'Agent blueprint:',
    choices: [
      { name: 'Enter an existing blueprint ID', value: 'existing' as const },
      { name: 'Create a new blueprint', value: 'new' as const },
    ],
  });
  if (choice === 'new') return undefined;
  return (await input({
    message: 'Agent blueprint ID:',
    validate: (value) => value.trim() ? true : 'Agent blueprint ID cannot be empty.',
  })).trim();
}

export async function confirmBlueprintOverwrite(
  config: AgentGeneratedConfig | undefined,
  targetBlueprintId: string | undefined,
  cwd: string,
  silent: boolean
): Promise<void> {
  if (!config || config.agentBlueprintId.toLowerCase() === targetBlueprintId?.toLowerCase()) return;
  if (!silent) {
    logger.info(pc.yellow(
      `${getGeneratedConfigPath(cwd)} already records blueprint ${config.agentBlueprintId} (${config.agentBlueprintName}). Continuing will overwrite it, and its credentials, with ${targetBlueprintId ? `blueprint ${targetBlueprintId}` : 'a new blueprint'}.`
    ));
  }
  if (!await confirmAction('Overwrite the local config with the new blueprint?', silent)) {
    throw new CliError(
      'AGENT_CONFIG_CONFLICT',
      `${getGeneratedConfigPath(cwd)} already records a different blueprint (${config.agentBlueprintId}).`,
      'Run this command from a different folder to preserve its configuration and credentials.'
    );
  }
}

function tryReadLocalBlueprintSecret(
  cwd: string,
  blueprintId: string,
  credentialPath: string | undefined
): Pick<
  ResolvedBlueprint,
  'agentBlueprintObjectId' | 'agentBlueprintServicePrincipalObjectId' | 'agentBlueprintName' | 'clientSecret'
> | undefined {
  if (!existsSync(getGeneratedConfigPath(cwd))) return undefined;

  const config = readGeneratedConfig(cwd);
  if (config.agentBlueprintId !== blueprintId) return undefined;

  const candidatePaths = [...new Set([credentialPath, join(cwd, '.env')].filter((p): p is string => !!p))];
  for (const path of candidatePaths) {
    if (readCredentialValue(path, 'CLIENT_ID') !== blueprintId) continue;
    const clientSecret = readCredentialValue(path, 'CLIENT_SECRET');
    if (!clientSecret) continue;
    return {
      agentBlueprintObjectId: config.agentBlueprintObjectId,
      agentBlueprintServicePrincipalObjectId: config.agentBlueprintServicePrincipalObjectId,
      agentBlueprintName: config.agentBlueprintName,
      clientSecret,
    };
  }
  return undefined;
}

/** Reuse the local blueprint credential; mint a new secret only when none is available. */
export async function resolveExistingBlueprint(
  blueprintId: string,
  cwd: string,
  account: AccountInfo,
  silent: boolean,
  credentialPath?: string
): Promise<ResolvedBlueprint> {
  const local = tryReadLocalBlueprintSecret(cwd, blueprintId, credentialPath);
  if (local) {
    for (const path of [credentialPath, join(cwd, '.env')]) {
      if (!path || readCredentialValue(path, 'CLIENT_ID') !== blueprintId) continue;
      const credentialTenantId = readCredentialValue(path, 'TENANT_ID');
      if (credentialTenantId && credentialTenantId.toLowerCase() !== account.tenantId.toLowerCase()) {
        throw new CliError(
          'TENANT_MISMATCH',
          `Blueprint credentials in ${path} belong to tenant ${credentialTenantId}, not the signed-in tenant ${account.tenantId}.`,
          'Sign in to the recorded tenant with both `teams login` and `az login`, or use a different project folder.'
        );
      }
    }
    return { agentBlueprintId: blueprintId, secretMinted: false, ...local };
  }

  try {
    const adminToken = await withAgentSpinner(
      {
        start: 'Acquiring an admin token via Azure CLI...',
        success: 'Admin token acquired.',
        error: 'Could not get an admin token from the Azure CLI.',
      },
      silent,
      () => getAzAccessToken('https://graph.microsoft.com', account.tenantId)
    );
    const blueprint = await resolveAgentBlueprint(blueprintId, adminToken, silent);
    const secret = await withAgentSpinner(
      {
        start: 'No local secret found -- minting a new client secret for the blueprint...',
        success: 'Client secret minted.',
        error: 'Failed to mint a client secret.',
      },
      silent,
      () => addBlueprintSecret(adminToken, blueprint.agentBlueprintObjectId)
    );
    return { ...blueprint, clientSecret: secret.secretText, secretMinted: true };
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      'AGENT_BLUEPRINT_NOT_FOUND',
      error instanceof Error ? error.message : String(error),
      'Verify the blueprint ID is correct and your account can read/manage it.'
    );
  }
}
