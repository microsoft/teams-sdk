import type { AccountInfo } from '@azure/msal-node';
import {
  findDelegatedPermissionGrant,
  getAgentIdentity,
  getAgenticUserByIdOrUpn,
  getServicePrincipalById,
  grantDelegatedPermissions,
  listDelegatedPermissionGrants,
  revokeDelegatedPermissions,
} from '../../../apps/graph.js';
import { getAzAccessToken } from '../../../utils/az.js';
import { CliError } from '../../../utils/errors.js';
import { withAgentSpinner } from '../shared.js';
import { resourceAppDisplayName } from './blueprint-actions.js';

export interface AgentIdentityPermissionTarget {
  kind: 'identity' | 'user';
  id: string;
}

export interface AgentIdentityPermissionEntry {
  resourceAppId: string;
  resourceAppName: string;
  scopes: string[];
}

async function acquireAdminToken(account: AccountInfo, silent: boolean): Promise<string> {
  return withAgentSpinner(
    {
      start: 'Acquiring an admin token via Azure CLI...',
      success: 'Admin token acquired.',
      error: 'Could not get an admin token from the Azure CLI.',
    },
    silent,
    () => getAzAccessToken('https://graph.microsoft.com', account.tenantId)
  );
}

/**
 * Direct grants use the AAI's service principal Object ID, not its Application ID.
 */
async function resolveIdentityServicePrincipalId(target: AgentIdentityPermissionTarget, adminToken: string, silent: boolean): Promise<string> {
  if (target.kind === 'identity') {
    const identity = await withAgentSpinner(
      {
        start: 'Looking up agent identity...',
        success: 'Agent identity found.',
        error: 'Could not verify the agent identity Object ID.',
      },
      silent,
      () => getAgentIdentity(adminToken, target.id)
    );
    if (identity.id.toLowerCase() !== target.id.toLowerCase()) {
      throw new CliError('VALIDATION_CONFLICT', 'The returned agent identity does not match the requested Object ID; no permissions were changed.');
    }
    return identity.id;
  }
  const user = await withAgentSpinner(
    {
      start: 'Looking up agentic user...',
      success: 'Agentic user found.',
      error: 'Could not find an agentic user with that ID/UPN.',
    },
    silent,
    async () => {
      const result = await getAgenticUserByIdOrUpn(adminToken, target.id);
      if (!result) {
        throw new CliError(
          'AGENT_IDENTITY_USER_NOT_FOUND',
          'No agentic user was found with that ID/UPN.',
          'Verify the agentic user ID or UPN is correct.'
        );
      }
      return result;
    }
  );

  return user.identityParentId;
}

/** List direct delegated scopes across all resource apps, excluding Blueprint inheritance. */
export async function listAgentIdentityPermissions(
  target: AgentIdentityPermissionTarget,
  account: AccountInfo,
  silent: boolean
): Promise<AgentIdentityPermissionEntry[]> {
  try {
    const adminToken = await acquireAdminToken(account, silent);
    const identitySpId = await resolveIdentityServicePrincipalId(target, adminToken, silent);

    const grants = await withAgentSpinner(
      {
        start: 'Fetching granted permissions...',
        success: 'Granted permissions fetched.',
        error: 'Failed to fetch granted permissions.',
      },
      silent,
      () => listDelegatedPermissionGrants(adminToken, identitySpId)
    );

    const entries: AgentIdentityPermissionEntry[] = [];
    for (const grant of grants) {
      const resourceSp = await getServicePrincipalById(adminToken, grant.resourceId);
      entries.push({
        resourceAppId: resourceSp.appId,
        resourceAppName: resourceAppDisplayName(resourceSp.appId),
        scopes: grant.scope.split(' ').filter((s) => s.length > 0),
      });
    }

    return entries;
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('AGENT_IDENTITY_PERMISSIONS_FAILED', error instanceof Error ? error.message : String(error));
  }
}

/**
 * Grants a set of delegated scopes on a resource app directly to an
 * agent identity. `grantDelegatedPermissions` merges these
 * with any scopes already granted for that resource app.
 */
export async function addAgentIdentityPermissions(
  target: AgentIdentityPermissionTarget,
  account: AccountInfo,
  resourceAppId: string,
  scopes: string[],
  silent: boolean
): Promise<AgentIdentityPermissionEntry> {
  try {
    const adminToken = await acquireAdminToken(account, silent);
    const identitySpId = await resolveIdentityServicePrincipalId(target, adminToken, silent);

    await withAgentSpinner(
      {
        start: `Granting ${resourceAppDisplayName(resourceAppId)} permission(s): ${scopes.join(', ')}...`,
        success: 'Permission(s) granted.',
        error: 'Failed to grant the requested permission(s).',
      },
      silent,
      () => grantDelegatedPermissions(adminToken, identitySpId, resourceAppId, scopes)
    );

    const grant = await findDelegatedPermissionGrant(adminToken, identitySpId, resourceAppId);
    const merged = grant ? grant.scope.split(' ').filter((s) => s.length > 0) : scopes;

    return { resourceAppId, resourceAppName: resourceAppDisplayName(resourceAppId), scopes: merged };
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('AGENT_IDENTITY_PERMISSIONS_FAILED', error instanceof Error ? error.message : String(error));
  }
}

/** Revoke direct scopes from the identity without modifying Blueprint inheritance. */
export async function removeAgentIdentityPermissions(
  target: AgentIdentityPermissionTarget,
  account: AccountInfo,
  resourceAppId: string,
  scopes: string[],
  silent: boolean
): Promise<AgentIdentityPermissionEntry> {
  try {
    const adminToken = await acquireAdminToken(account, silent);
    const identitySpId = await resolveIdentityServicePrincipalId(target, adminToken, silent);

    await withAgentSpinner(
      {
        start: `Revoking ${resourceAppDisplayName(resourceAppId)} permission(s): ${scopes.join(', ')}...`,
        success: 'Permission(s) revoked.',
        error: 'Failed to revoke the requested permission(s).',
      },
      silent,
      () => revokeDelegatedPermissions(adminToken, identitySpId, resourceAppId, scopes)
    );

    const remainingGrant = await findDelegatedPermissionGrant(adminToken, identitySpId, resourceAppId);
    const remaining = remainingGrant ? remainingGrant.scope.split(' ').filter((s) => s.length > 0) : [];

    return { resourceAppId, resourceAppName: resourceAppDisplayName(resourceAppId), scopes: remaining };
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('AGENT_IDENTITY_PERMISSIONS_FAILED', error instanceof Error ? error.message : String(error));
  }
}

/**
 * Set a resource app's direct scopes on an agent identity to an exact list, granting newly-added scopes and
 * revoking ones no longer present.
 */
export async function setAgentIdentityPermissions(
  target: AgentIdentityPermissionTarget,
  account: AccountInfo,
  resourceAppId: string,
  scopes: string[],
  silent: boolean
): Promise<AgentIdentityPermissionEntry> {
  try {
    const adminToken = await acquireAdminToken(account, silent);
    const identitySpId = await resolveIdentityServicePrincipalId(target, adminToken, silent);

    const existing = await findDelegatedPermissionGrant(adminToken, identitySpId, resourceAppId);
    const current = existing ? existing.scope.split(' ').filter((s) => s.length > 0) : [];
    const toRevoke = current.filter((s) => !scopes.includes(s));

    if (scopes.length > 0) {
      await withAgentSpinner(
        {
          start: `Granting ${resourceAppDisplayName(resourceAppId)} permission(s): ${scopes.join(', ')}...`,
          success: 'Permission(s) granted.',
          error: 'Failed to grant the requested permission(s).',
        },
        silent,
        () => grantDelegatedPermissions(adminToken, identitySpId, resourceAppId, scopes)
      );
    }

    // `grantDelegatedPermissions` merges rather than replaces, so dropping scopes no
    // longer present in `scopes` always needs an explicit revoke, not just when empty.
    if (toRevoke.length > 0) {
      await withAgentSpinner(
        {
          start: `Revoking ${resourceAppDisplayName(resourceAppId)} permission(s): ${toRevoke.join(', ')}...`,
          success: 'Permission(s) revoked.',
          error: 'Failed to revoke no-longer-requested permission(s).',
        },
        silent,
        () => revokeDelegatedPermissions(adminToken, identitySpId, resourceAppId, toRevoke)
      );
    }

    return { resourceAppId, resourceAppName: resourceAppDisplayName(resourceAppId), scopes };
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError('AGENT_IDENTITY_PERMISSIONS_FAILED', error instanceof Error ? error.message : String(error));
  }
}
