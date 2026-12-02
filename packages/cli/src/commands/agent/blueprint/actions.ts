import type { AccountInfo } from '@azure/msal-node';
import { getTokenSilent, teamsDevPortalScopes } from '../../../auth/index.js';
import {
  addBlueprintSecret,
  addInheritableResourcePermissions,
  createAgentBlueprint,
  createAgentBlueprintPrincipal,
  deleteApplication,
  deleteServicePrincipal,
  deleteUser,
  findAgentIdentitiesForBlueprint,
  findAgenticUserForIdentity,
  getAadAppByClientId,
  getServicePrincipalByAppId,
  grantAgentIdentityCreateAsManagerRole,
  grantDelegatedPermissions,
  grantSmbaAgentDataPermission,
  MICROSOFT_GRAPH_APP_ID,
  SMBA_APP_ID,
  updateAadApp,
} from '../../../apps/graph.js';
import {
  clearAgentBlueprintBackendConfiguration,
  setAgentBlueprintBackendConfiguration,
} from '../../../apps/tdp.js';
import { getAzAccessToken } from '../../../utils/az.js';
import { CliError } from '../../../utils/errors.js';
import { withAgentSpinner } from '../shared.js';

export interface AgentBlueprintResult {
  agentBlueprintId: string;
  agentBlueprintObjectId: string;
  agentBlueprintServicePrincipalObjectId: string;
  agentBlueprintClientSecret: string;
  /** Microsoft Graph delegated scopes granted and made inheritable, if any were requested. */
  graphPermissions?: string[];
}

/**
 * Creates an agent identity blueprint via Microsoft Graph: the blueprint
 * application, a client secret, and its service principal (the "managed
 * identity"). Uses an admin-delegated token from `az account get-access-token`
 * since the shared public MSAL client isn't consented for the required
 * `AgentIdentityBlueprint.*` permissions.
 *
 * `graphScopes` are additional Graph delegated scopes (e.g. `Mail.ReadWrite`)
 * to grant and make inheritable by every agent identity created from this
 * blueprint.
 */
export async function runCreateAgentBlueprint(
  agentName: string,
  account: AccountInfo,
  silent: boolean,
  graphScopes?: string[]
): Promise<AgentBlueprintResult> {
  // Tracked outside the try block so the catch handler can attempt a
  // rollback and surface the orphaned blueprint's ID if a later Graph
  // call fails after the blueprint app itself was already created.
  let rollbackInfo: { adminToken: string; blueprintObjectId: string; blueprintAppId: string } | undefined;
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

    const blueprint = await withAgentSpinner(
      {
        start: 'Creating agent blueprint...',
        success: 'Agent blueprint created.',
        error: 'Failed to create agent blueprint.',
      },
      silent,
      () =>
        createAgentBlueprint(adminToken, {
          displayName: agentName,
          sponsorObjectId: account.localAccountId,
        })
    );
    rollbackInfo = { adminToken, blueprintObjectId: blueprint.id, blueprintAppId: blueprint.appId };

    const secret = await withAgentSpinner(
      {
        start: 'Generating client secret...',
        success: 'Client secret generated.',
        error: 'Failed to generate client secret.',
      },
      silent,
      () => addBlueprintSecret(adminToken, blueprint.id)
    );

    const principal = await withAgentSpinner(
      {
        start: 'Creating blueprint service principal...',
        success: 'Blueprint service principal created.',
        error: 'Failed to create blueprint service principal.',
      },
      silent,
      () => createAgentBlueprintPrincipal(adminToken, blueprint.appId)
    );

    // Required so `createAgentIdentity` doesn't 401 with Authorization_IdentityNotFound.
    await withAgentSpinner(
      {
        start: 'Granting AgentIdentity.CreateAsManager role...',
        success: 'AgentIdentity.CreateAsManager role granted.',
        error: 'Failed to grant the AgentIdentity.CreateAsManager role.',
      },
      silent,
      () => grantAgentIdentityCreateAsManagerRole(adminToken, principal.id)
    );

    // Required for the agentic user's own messaging traffic, else `invalid_grant` on OBO token exchange.
    await withAgentSpinner(
      {
        start: 'Granting Messaging Bot API AgentData.ReadWrite permission...',
        success: 'Messaging Bot API permission granted.',
        error: 'Failed to grant the Messaging Bot API permission.',
      },
      silent,
      () => grantSmbaAgentDataPermission(adminToken, principal.id)
    );

    // Makes every future agent identity under this blueprint inherit the scope above automatically.
    await withAgentSpinner(
      {
        start: 'Configuring inheritable Messaging Bot API permissions...',
        success: 'Inheritable permissions configured.',
        error: 'Failed to configure inheritable permissions.',
      },
      silent,
      () => addInheritableResourcePermissions(adminToken, blueprint.id, SMBA_APP_ID, ['AgentData.ReadWrite'])
    );

    // Equivalent of RSC permissions in a Teams app manifest: grants and marks inheritable so every agent identity gets them.
    const dedupedGraphScopes = graphScopes?.length ? [...new Set(graphScopes)] : undefined;
    if (dedupedGraphScopes?.length) {
      await withAgentSpinner(
        {
          start: `Granting Microsoft Graph permission(s): ${dedupedGraphScopes.join(', ')}...`,
          success: 'Microsoft Graph permission(s) granted.',
          error: 'Failed to grant the requested Microsoft Graph permission(s).',
        },
        silent,
        () => grantDelegatedPermissions(adminToken, principal.id, MICROSOFT_GRAPH_APP_ID, dedupedGraphScopes)
      );

      await withAgentSpinner(
        {
          start: 'Configuring inheritable Microsoft Graph permissions...',
          success: 'Inheritable Microsoft Graph permissions configured.',
          error: 'Failed to configure inheritable Microsoft Graph permissions.',
        },
        silent,
        () => addInheritableResourcePermissions(adminToken, blueprint.id, MICROSOFT_GRAPH_APP_ID, dedupedGraphScopes)
      );
    }

    return {
      agentBlueprintId: blueprint.appId,
      agentBlueprintObjectId: blueprint.id,
      agentBlueprintServicePrincipalObjectId: principal.id,
      agentBlueprintClientSecret: secret.secretText,
      ...(dedupedGraphScopes?.length ? { graphPermissions: dedupedGraphScopes } : {}),
    };
  } catch (error) {
    if (error instanceof CliError) throw error;

    const reason = error instanceof Error ? error.message : String(error);
    const suggestion =
      'Verify your account has the AgentIdentityBlueprint.Create/AddRemoveCreds.All/AgentIdentityBlueprintPrincipal.Create/AppRoleAssignment.ReadWrite.All/DelegatedPermissionGrant.ReadWrite.All permissions (or an Agent ID Developer/Administrator role), then retry.';

    // The blueprint app (and its one-time secret) is only orphaned if it was
    // created but a later step failed -- try to clean it up so a retry
    // doesn't pile up duplicate blueprints.
    if (rollbackInfo) {
      const { adminToken, blueprintObjectId, blueprintAppId } = rollbackInfo;
      try {
        await deleteApplication(adminToken, blueprintObjectId);
        throw new CliError(
          'AGENT_BLUEPRINT_FAILED',
          `${reason} (blueprint ${blueprintAppId} was created and has been rolled back)`,
          suggestion
        );
      } catch (rollbackError) {
        if (rollbackError instanceof CliError) throw rollbackError;
        throw new CliError(
          'AGENT_BLUEPRINT_FAILED',
          `${reason} (blueprint ${blueprintAppId} was created but could not be rolled back: ${
            rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
          })`,
          `Delete the orphaned blueprint yourself with \`teams agent blueprint delete ${blueprintAppId}\`, then retry.`
        );
      }
    }

    throw new CliError('AGENT_BLUEPRINT_FAILED', reason, suggestion);
  }
}

export interface AgentBlueprintCleanupTarget {
  agentBlueprintId: string;
  agentBlueprintObjectId: string;
  agentBlueprintServicePrincipalObjectId: string;
}

/**
 * Like `AgentBlueprintCleanupTarget`, but for `blueprint delete`, which must
 * tolerate either the application or the service principal already being
 * gone (e.g. a prior delete attempt removed one but failed on the other).
 * A required `AgentBlueprintCleanupTarget` satisfies this type too, so both
 * resolvers below can feed `runDeleteAgentBlueprint`.
 */
export interface AgentBlueprintDeleteTarget {
  agentBlueprintId: string;
  agentBlueprintObjectId?: string;
  agentBlueprintServicePrincipalObjectId?: string;
}

export interface ResolvedAgentBlueprint extends AgentBlueprintCleanupTarget {
  agentBlueprintName: string;
}

/** Look up and validate a blueprint before resolving its service principal. */
export async function resolveAgentBlueprint(
  blueprintId: string,
  adminToken: string,
  silent: boolean
): Promise<ResolvedAgentBlueprint> {
  const app = await withAgentSpinner(
    {
      start: 'Looking up agent blueprint...',
      success: 'Agent blueprint found.',
      error: 'Could not find an agent blueprint with that ID.',
    },
    silent,
    () => getAadAppByClientId(adminToken, blueprintId)
  );

  if (app['@odata.type'] !== '#microsoft.graph.agentIdentityBlueprint') {
    throw new CliError(
      'AGENT_BLUEPRINT_NOT_FOUND',
      `The application '${blueprintId}' is not an Agent 365 blueprint.`,
      'Verify the blueprint ID is correct.'
    );
  }

  const principal = await withAgentSpinner(
    {
      start: 'Looking up blueprint service principal...',
      success: 'Blueprint service principal found.',
      error: 'Could not find the blueprint service principal.',
    },
    silent,
    () => getServicePrincipalByAppId(adminToken, blueprintId)
  );

  return {
    agentBlueprintId: blueprintId,
    agentBlueprintObjectId: app.id,
    agentBlueprintServicePrincipalObjectId: principal.id,
    agentBlueprintName: app.displayName,
  };
}

/**
 * Resolves the object IDs `runDeleteAgentBlueprint` needs for a blueprint ID
 * given on the command line, by looking it up via Graph instead of requiring
 * a local `agent.generated.config.json`.
 */
export async function resolveBlueprintCleanupTarget(
  blueprintId: string,
  account: AccountInfo,
  silent: boolean
): Promise<AgentBlueprintCleanupTarget> {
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

    return await resolveAgentBlueprint(blueprintId, adminToken, silent);
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      'AGENT_BLUEPRINT_NOT_FOUND',
      error instanceof Error ? error.message : String(error),
      'Verify the blueprint ID is correct and your account can read/manage it.'
    );
  }
}

/** Polymorphic type annotation Graph returns for an agent blueprint's service principal. */
const AGENT_IDENTITY_BLUEPRINT_PRINCIPAL_TYPE = '#microsoft.graph.agentIdentityBlueprintPrincipal';

/** Returns `undefined` only for the lookup's own "not found" error; rethrows anything else (403s, throttling, etc). */
async function lookupOrUndefinedIfNotFound<T>(lookup: () => Promise<T>, notFoundPrefix: string): Promise<T | undefined> {
  try {
    return await lookup();
  } catch (error) {
    if (error instanceof Error && error.message.startsWith(notFoundPrefix)) return undefined;
    throw error;
  }
}

/**
 * Resolves `blueprint delete`'s target, tolerating either the app or
 * service principal already being gone (partial prior delete). Validates
 * each found resource's `@odata.type` so a non-blueprint ID is rejected.
 */
export async function resolveBlueprintDeleteTarget(
  blueprintId: string,
  account: AccountInfo,
  silent: boolean
): Promise<AgentBlueprintDeleteTarget> {
  const adminToken = await withAgentSpinner(
    {
      start: 'Acquiring an admin token via Azure CLI...',
      success: 'Admin token acquired.',
      error: 'Could not get an admin token from the Azure CLI.',
    },
    silent,
    () => getAzAccessToken('https://graph.microsoft.com', account.tenantId)
  );

  const [app, principal] = await Promise.all([
    lookupOrUndefinedIfNotFound(() => getAadAppByClientId(adminToken, blueprintId), 'No AAD app found'),
    lookupOrUndefinedIfNotFound(() => getServicePrincipalByAppId(adminToken, blueprintId), 'No service principal found'),
  ]);

  if (!app && !principal) {
    throw new CliError(
      'AGENT_BLUEPRINT_NOT_FOUND',
      `Could not find an agent blueprint application or service principal with ID '${blueprintId}'.`,
      'Verify the blueprint ID is correct, or it may already be fully deleted.'
    );
  }

  if (app && app['@odata.type'] !== '#microsoft.graph.agentIdentityBlueprint') {
    throw new CliError(
      'AGENT_BLUEPRINT_NOT_FOUND',
      `The application '${blueprintId}' is not an Agent 365 blueprint.`,
      'Verify the blueprint ID is correct.'
    );
  }

  if (!app && principal && principal['@odata.type'] !== AGENT_IDENTITY_BLUEPRINT_PRINCIPAL_TYPE) {
    throw new CliError(
      'AGENT_BLUEPRINT_NOT_FOUND',
      `The service principal for '${blueprintId}' is not an Agent 365 blueprint principal.`,
      'Verify the blueprint ID is correct.'
    );
  }

  return {
    agentBlueprintId: blueprintId,
    agentBlueprintObjectId: app?.id,
    agentBlueprintServicePrincipalObjectId: principal?.id,
  };
}

/** Renames an existing agent blueprint's AAD application `displayName`. Graph-level only. */
export async function runRenameAgentBlueprint(
  blueprintId: string,
  account: AccountInfo,
  name: string,
  silent: boolean
): Promise<void> {
  const target = await resolveBlueprintCleanupTarget(blueprintId, account, silent);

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

    await withAgentSpinner(
      {
        start: `Renaming agent blueprint to "${name}"...`,
        success: 'Agent blueprint renamed.',
        error: 'Failed to rename the agent blueprint.',
      },
      silent,
      () => updateAadApp(adminToken, target.agentBlueprintObjectId, { displayName: name })
    );
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('AGENT_BLUEPRINT_FAILED', error instanceof Error ? error.message : String(error));
  }
}

/**
 * Deletes all Agent 365 resources for a blueprint via Microsoft Graph:
 * explicitly deletes each agent identity's user first (cascade deletion
 * doesn't always clean those up), then the blueprint's service principal
 * (defensively, 404s ignored), and best-effort clears its TDP backend
 * configuration first so a reused blueprint ID doesn't inherit a stale
 * endpoint. The application and service principal deletes are each
 * skipped when `target` doesn't have that object ID (already deleted by
 * a prior attempt), so a retry can finish off whichever resource remains.
 */
export async function runDeleteAgentBlueprint(
  target: AgentBlueprintDeleteTarget,
  account: AccountInfo,
  silent: boolean
): Promise<void> {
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

    try {
      const tdpToken = await getTokenSilent(teamsDevPortalScopes);
      if (tdpToken) {
        await clearAgentBlueprintBackendConfiguration(tdpToken, target.agentBlueprintId);
      }
    } catch {
      // Best-effort cleanup only -- the Graph deletion below is authoritative.
    }

    await withAgentSpinner(
      {
        start: 'Looking up agent identities and agentic users...',
        success: 'Agent identities and agentic users cleaned up.',
        error: 'Failed to clean up the agent identities/agentic users.',
      },
      silent,
      async () => {
        const identities = await findAgentIdentitiesForBlueprint(adminToken, target.agentBlueprintId);

        for (const identity of identities) {
          const user = await findAgenticUserForIdentity(adminToken, identity.id);
          if (user) await deleteUser(adminToken, user.id);

          await deleteServicePrincipal(adminToken, identity.id);
        }
      }
    );

    await withAgentSpinner(
      {
        start: 'Deleting agent blueprint...',
        success: 'Agent blueprint deleted.',
        error: 'Failed to delete agent blueprint.',
      },
      silent,
      async () => {
        if (target.agentBlueprintObjectId) await deleteApplication(adminToken, target.agentBlueprintObjectId);
      }
    );

    await withAgentSpinner(
      {
        start: 'Deleting blueprint service principal...',
        success: 'Blueprint service principal deleted.',
        error: 'Failed to delete blueprint service principal.',
      },
      silent,
      async () => {
        if (target.agentBlueprintServicePrincipalObjectId) {
          await deleteServicePrincipal(adminToken, target.agentBlueprintServicePrincipalObjectId);
        }
      }
    );
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      'AGENT_BLUEPRINT_DELETE_FAILED',
      error instanceof Error ? error.message : String(error),
      'Verify your account has permission to delete this application/service principal, then retry.'
    );
  }
}

export function assertHttpsEndpoint(endpoint: string): void {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new CliError(
      'AGENT_ENDPOINT_INVALID',
      `"${endpoint}" is not a valid URL.`,
      'Pass a full HTTPS URL, e.g. https://your-tunnel.devtunnels.ms/api/messages'
    );
  }
  if (url.protocol !== 'https:') {
    throw new CliError(
      'AGENT_ENDPOINT_INVALID',
      `The messaging endpoint must use HTTPS: "${endpoint}"`,
      'Pass a full HTTPS URL, e.g. https://your-tunnel.devtunnels.ms/api/messages'
    );
  }
}

/** Registers/updates an agent blueprint's messaging endpoint via TDP's `backendConfiguration` API.
 *  Pass `dev: true` to target the dev-int TDP environment instead of production. */
export async function registerAgentBlueprintEndpoint(
  agentBlueprintId: string,
  endpoint: string,
  silent: boolean,
  dev?: boolean
): Promise<void> {
  await withAgentSpinner(
    {
      start: `Updating messaging endpoint${dev ? ' (dev-int)' : ''}...`,
      success: 'Messaging endpoint updated.',
      error: 'Messaging endpoint update failed.',
    },
    silent,
    async () => {
      try {
        const token = await getTokenSilent(teamsDevPortalScopes);
        if (!token) {
          throw new CliError('AUTH_TOKEN_FAILED', 'Failed to get token.', 'Try `teams login` again.');
        }
        await setAgentBlueprintBackendConfiguration(token, agentBlueprintId, endpoint, dev);
      } catch (error) {
        if (error instanceof CliError) throw error;
        throw new CliError(
          'AGENT_ENDPOINT_UPDATE_FAILED',
          error instanceof Error ? error.message : String(error)
        );
      }
    }
  );
}

