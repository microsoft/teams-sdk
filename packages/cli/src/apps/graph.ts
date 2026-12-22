import { apiFetch } from '../utils/http.js';
import { CliError } from '../utils/errors.js';

function authHeader(token: string): string {
  return 'Bearer ' + token;
}

const GRAPH_BASE_URL = 'https://graph.microsoft.com/v1.0';

/** appId of the Microsoft Graph service principal -- fixed across every tenant. */
export const MICROSOFT_GRAPH_APP_ID = '00000003-0000-0000-c000-000000000000';

/**
 * `id` of Microsoft Graph's `AgentIdentity.CreateAsManager` app role --
 * fixed across every tenant (app role IDs are part of the app's own
 * definition, not provisioned per tenant). A blueprint's service principal
 * needs this role granted on itself before it can authenticate as its own
 * agent blueprint and create agent identities; without it,
 * `createAgentIdentity` 401s with `Authorization_IdentityNotFound`.
 */
const AGENT_IDENTITY_CREATE_AS_MANAGER_APP_ROLE_ID = '4c390976-b2b7-42e0-9187-c6be3bead001';

/** appId of the Messaging Bot API (SMBA) service principal -- fixed across every tenant. */
export const SMBA_APP_ID = '5a807f24-c9de-44ee-a3a7-329e88a00ffc';

/** appId of the Power Platform API service principal -- fixed across every tenant. */
export const POWER_PLATFORM_APP_ID = '8578e004-a5c6-46e7-913e-12f58912df43';

export interface AadApp {
  id: string;
  appId: string;
  displayName: string;
  /** Polymorphic type annotation (e.g. `#microsoft.graph.agentIdentityBlueprint`) when the app is a derived type. */
  '@odata.type'?: string;
}

export interface ClientSecret {
  secretText: string;
  displayName: string;
  endDateTime: string;
}

export async function createAadApp(token: string, displayName: string): Promise<AadApp> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/applications`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      displayName,
      signInAudience: 'AzureADMultipleOrgs',
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to create AAD app: ${response.status} ${error}`);
  }

  return response.json();
}

export async function getAadAppByClientId(token: string, clientId: string): Promise<AadApp> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/applications?$filter=appId eq '${clientId}'`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to look up AAD app: ${response.status} ${error}`);
  }

  const data = (await response.json()) as { value: AadApp[] };
  if (data.value.length === 0) {
    throw new Error(`No AAD app found with clientId ${clientId}`);
  }

  return data.value[0];
}

/**
 * Look up an application's service principal ("managed identity") object
 * ID by its `appId`. Used to recover a blueprint's service principal ID
 * when resolving an existing blueprint by ID (e.g. `teams agent user
 * create <blueprintId>` run outside the folder that originally created it).
 */
export async function getServicePrincipalByAppId(
  token: string,
  appId: string
): Promise<{ id: string; '@odata.type'?: string }> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/servicePrincipals?$filter=appId eq '${appId}'`, {
    headers: { Authorization: authHeader(token) },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to look up service principal: ${response.status} ${error}`);
  }

  const data = (await response.json()) as { value: { id: string; '@odata.type'?: string }[] };
  if (data.value.length === 0) {
    throw new Error(`No service principal found for appId ${appId}`);
  }

  return data.value[0];
}

export interface BotEntraObject {
  objectId: string;
  applicationId: string;
  displayName: string;
}

export type BotEntraIdentity =
  | (BotEntraObject & { kind: 'application' | 'agentIdentity' })
  | { kind: 'missing' };

interface BotEntraGraphObject extends AadApp {
  servicePrincipalType?: string;
}

async function findBotEntraObject(
  token: string,
  appId: string,
  collection: 'applications' | 'servicePrincipals'
): Promise<BotEntraGraphObject | undefined> {
  const select = `id,appId,displayName${collection === 'servicePrincipals' ? ',servicePrincipalType' : ''}`;
  const response = await apiFetch(`${GRAPH_BASE_URL}/${collection}?$filter=appId eq '${appId}'&$select=${select}`, {
    headers: { Authorization: authHeader(token) },
  });
  if (!response.ok) {
    throw new CliError('API_ERROR', `Failed to resolve bot Entra ${collection}: ${response.status} ${await response.text()}`);
  }
  const data = (await response.json()) as { value?: BotEntraGraphObject[]; '@odata.nextLink'?: string };
  if (!Array.isArray(data?.value) || data['@odata.nextLink'] || data.value.length > 1) {
    throw new CliError('VALIDATION_SCHEMA', `Graph returned an incomplete or ambiguous ${collection} lookup; nothing was deleted.`);
  }
  const item = data.value[0];
  if (item !== undefined && (
    !item || typeof item.id !== 'string' || !item.id ||
    typeof item.appId !== 'string' || item.appId.toLowerCase() !== appId.toLowerCase() ||
    typeof item.displayName !== 'string' || !item.displayName
  )) {
    throw new CliError('VALIDATION_SCHEMA', `Graph returned an invalid or mismatched ${collection} object; nothing was deleted.`);
  }
  return item;
}

/** Resolve by Application ID; only an ordinary, tenant-owned application is eligible for cleanup. */
export async function findBotEntraIdentity(token: string, appId: string): Promise<BotEntraIdentity> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(appId)) {
    throw new CliError('VALIDATION_FORMAT', 'The bot Microsoft App ID must be a GUID.');
  }
  const principal = await findBotEntraObject(token, appId, 'servicePrincipals');
  if (principal?.['@odata.type'] === '#microsoft.graph.agentIdentity') {
    return { kind: 'agentIdentity', objectId: principal.id, applicationId: principal.appId, displayName: principal.displayName };
  }
  if (principal && (
    (principal['@odata.type'] !== undefined && principal['@odata.type'] !== '#microsoft.graph.servicePrincipal') ||
    principal.servicePrincipalType !== 'Application'
  )) {
    throw new CliError('VALIDATION_CONFLICT', 'The bot uses a protected or unrecognized Entra principal, not an ordinary app registration. Nothing was deleted.');
  }
  const application = await findBotEntraObject(token, appId, 'applications');
  if (!application) return { kind: 'missing' };
  if (application['@odata.type'] !== undefined && application['@odata.type'] !== '#microsoft.graph.application') {
    throw new CliError('VALIDATION_CONFLICT', 'The bot uses a Blueprint or another protected Entra application type. Nothing was deleted.');
  }
  return { kind: 'application', objectId: application.id, applicationId: application.appId, displayName: application.displayName };
}

/**
 * Get the full AAD application object by Graph object ID.
 * Returns all fields (unlike getAadAppByClientId which returns a subset).
 */
export async function getAadAppFull(
  token: string,
  appObjectId: string
): Promise<Record<string, unknown>> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/applications/${appObjectId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to get AAD app: ${response.status} ${error}`);
  }

  return response.json();
}

/**
 * PATCH an AAD application with partial updates.
 */
export async function updateAadApp(
  token: string,
  appObjectId: string,
  updates: Record<string, unknown>
): Promise<void> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/applications/${appObjectId}`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(updates),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to update AAD app: ${response.status} ${error}`);
  }
}

export async function createClientSecret(
  token: string,
  appRegistrationId: string
): Promise<ClientSecret> {
  const expiryDate = new Date();
  expiryDate.setFullYear(expiryDate.getFullYear() + 2);

  const response = await apiFetch(
    `${GRAPH_BASE_URL}/applications/${appRegistrationId}/addPassword`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        passwordCredential: {
          displayName: 'default',
          endDateTime: expiryDate.toISOString(),
        },
      }),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to create client secret: ${response.status} ${error}`);
  }

  return response.json();
}

/**
 * A freshly created/role-assigned Graph object (client secret, service
 * principal, agent identity, blueprint application, etc.) can take a few
 * seconds to replicate across Entra ID before it's visible to downstream
 * calls -- until it is, those calls fail with an error that looks
 * identical to a genuine, permanent failure. Retrying a few times with
 * backoff works around this, rather than failing the whole
 * `teams agent ...` command on what's usually a one-time race.
 */
const REPLICATION_LAG_RETRY_DELAYS_MS = [2000, 4000, 8000];

/**
 * Retry `fn` with backoff while `isReplicationLag` matches the message of
 * the error it throws. Any error that doesn't match is re-thrown
 * immediately on the first attempt -- this only works around transient
 * replication lag, not genuine/permanent failures.
 */
async function retryOnReplicationLag<T>(fn: () => Promise<T>, isReplicationLag: (message: string) => boolean): Promise<T> {
  for (let attempt = 0; attempt <= REPLICATION_LAG_RETRY_DELAYS_MS.length; attempt++) {
    try {
      return await fn();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const delay = REPLICATION_LAG_RETRY_DELAYS_MS[attempt];
      if (!isReplicationLag(message) || delay === undefined) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  // Unreachable: the loop above always either returns or throws.
  throw new Error('retryOnReplicationLag: exhausted retries without a result');
}

/**
 * Exchange an agent blueprint's own client ID/secret for an app-only Graph
 * token via the client-credentials flow. This token carries the
 * `AgentIdentity.CreateAsManager` role and is what's needed to create the
 * agent identity itself -- but it is not authorized to create the agentic
 * user (that call needs a human/admin-delegated token instead).
 */
export async function getBlueprintToken(tenantId: string, clientId: string, clientSecret: string): Promise<string> {
  return retryOnReplicationLag(
    async () => {
      const response = await apiFetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: clientId,
          client_secret: clientSecret,
          scope: 'https://graph.microsoft.com/.default',
        }),
      });

      if (response.ok) {
        const data = (await response.json()) as { access_token: string };
        return data.access_token;
      }

      const error = await response.text();
      throw new Error(`Failed to authenticate as the agent blueprint: ${response.status} ${error}`);
    },
    // AADSTS7000215 right after minting a secret is almost always
    // replication lag, not a genuinely wrong secret -- retry. Any other
    // error (wrong client ID, tenant mismatch, etc.) fails immediately.
    (message) => message.includes('AADSTS7000215')
  );
}

export interface CreateAgentIdentityParams {
  displayName: string;
  agentIdentityBlueprintId: string;
  /** Object ID of the sponsoring user (`sponsors@odata.bind`). */
  sponsorObjectId: string;
}

export interface AgentIdentity {
  id: string;
}

export interface AgentIdentityDetails extends AgentIdentity {
  appId: string;
  displayName: string;
  agentIdentityBlueprintId: string;
}

export async function getAgentIdentity(token: string, objectId: string): Promise<AgentIdentityDetails> {
  return retryOnReplicationLag(
    async () => {
      const identity = await findAgentIdentity(token, objectId);
      if (!identity) throw new Error('Failed to look up agent identity: 404 Request_ResourceNotFound');
      return identity;
    },
    (message) => message.includes('Request_ResourceNotFound')
  );
}

/** Returns undefined only when the identity is already missing (for deletion retries). */
export async function findAgentIdentity(token: string, objectId: string): Promise<AgentIdentityDetails | undefined> {
  const response = await apiFetch(
    `${GRAPH_BASE_URL}/servicePrincipals/${encodeURIComponent(objectId)}/microsoft.graph.agentIdentity?$select=id,appId,displayName,agentIdentityBlueprintId`,
    { headers: { Authorization: authHeader(token) } }
  );
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw new Error(`Failed to look up agent identity: ${response.status} ${await response.text()}`);
  }
  const identity = (await response.json()) as Partial<AgentIdentityDetails>;
  if (
    typeof identity.id !== 'string' || !identity.id ||
    typeof identity.appId !== 'string' || !identity.appId ||
    typeof identity.displayName !== 'string' || !identity.displayName ||
    typeof identity.agentIdentityBlueprintId !== 'string' || !identity.agentIdentityBlueprintId
  ) {
    throw new Error('Agent identity response is missing its id (Object ID), appId (Application ID), displayName, or Blueprint ID.');
  }
  return {
    id: identity.id, appId: identity.appId, displayName: identity.displayName,
    agentIdentityBlueprintId: identity.agentIdentityBlueprintId,
  };
}

/**
 * Create the agent identity service principal for a blueprint, using the
 * blueprint's own client-credentials token. Unlike the agentic user below,
 * this call is authorized for the blueprint's app-only token.
 */
export async function createAgentIdentity(blueprintToken: string, params: CreateAgentIdentityParams): Promise<AgentIdentity> {
  return retryOnReplicationLag(
    async () => {
      const response = await apiFetch(`${GRAPH_BASE_URL}/servicePrincipals/microsoft.graph.agentIdentity`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${blueprintToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          displayName: params.displayName,
          agentIdentityBlueprintId: params.agentIdentityBlueprintId,
          'sponsors@odata.bind': [`${GRAPH_BASE_URL}/users/${params.sponsorObjectId}`],
        }),
      });

      if (!response.ok) {
        const error = await response.text();
        throw new Error(`Failed to create agent identity: ${response.status} ${error}`);
      }

      return response.json();
    },
    (message) => message.includes('Authorization_IdentityNotFound')
  );
}

export interface CreateAgenticUserParams {
  displayName: string;
  mailNickname: string;
  userPrincipalName: string;
  /** Object ID of the agent identity (`AgentIdentity.id`) returned by `createAgentIdentity`. */
  identityParentId: string;
  usageLocation: string;
}

export interface AgenticUser {
  id: string;
}

/**
 * Create the Entra agentic user tied to an agent identity. Requires a
 * human/admin-delegated token (e.g. via `az account get-access-token`) --
 * the blueprint's own client-credentials token is not authorized for this
 * call and returns 403.
 */
export async function createAgenticUser(adminToken: string, params: CreateAgenticUserParams): Promise<AgenticUser> {
  return retryOnReplicationLag(
    async () => {
      // The real `a365` CLI creates this via the derived-type URL segment
      // (`/users/microsoft.graph.agentUser`) rather than a plain
      // `/users` POST with an `@odata.type` body field -- matching that
      // exact route here for parity, even though both are valid Graph forms.
      const response = await apiFetch(`${GRAPH_BASE_URL}/users/microsoft.graph.agentUser`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          accountEnabled: true,
          displayName: params.displayName,
          mailNickname: params.mailNickname,
          userPrincipalName: params.userPrincipalName,
          identityParentId: params.identityParentId,
          usageLocation: params.usageLocation,
        }),
      });

      if (!response.ok) {
        const error = await response.text();
        throw new Error(`Failed to create agentic user: ${response.status} ${error}`);
      }

      return response.json();
    },
    (message) => message.includes('IdentityParent does not exist')
  );
}

export interface AgentBlueprint {
  id: string;
  appId: string;
  displayName: string;
}

export interface CreateAgentBlueprintParams {
  displayName: string;
  /** Object ID of the sponsoring user (`sponsors@odata.bind`). A sponsor is required. */
  sponsorObjectId: string;
}

/**
 * Create an agent identity blueprint (the template used to create agent
 * identities). Sponsored (and owned) by the signed-in `teams login` account.
 * Requires the delegated `AgentIdentityBlueprint.Create` permission -- not
 * something the shared public MSAL client has, so this needs an
 * admin-delegated token (e.g. via `az account get-access-token`), same as
 * `createAgenticUser`.
 */
export async function createAgentBlueprint(
  token: string,
  params: CreateAgentBlueprintParams
): Promise<AgentBlueprint> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/applications/microsoft.graph.agentIdentityBlueprint`, {
    method: 'POST',
    headers: {
      Authorization: authHeader(token),
      'Content-Type': 'application/json',
      'OData-Version': '4.0',
    },
    body: JSON.stringify({
      displayName: params.displayName,
      'sponsors@odata.bind': [`${GRAPH_BASE_URL}/users/${params.sponsorObjectId}`],
      'owners@odata.bind': [`${GRAPH_BASE_URL}/users/${params.sponsorObjectId}`],
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to create agent blueprint: ${response.status} ${error}`);
  }

  return response.json();
}

/**
 * Add a password credential to an agent identity blueprint, returning the
 * plaintext client secret (only ever returned once). Requires the
 * delegated `AgentIdentityBlueprint.AddRemoveCreds.All` permission.
 */
export async function addBlueprintSecret(token: string, blueprintObjectId: string): Promise<ClientSecret> {
  const expiryDate = new Date();
  expiryDate.setFullYear(expiryDate.getFullYear() + 2);

  const response = await apiFetch(`${GRAPH_BASE_URL}/applications/${blueprintObjectId}/addPassword`, {
    method: 'POST',
    headers: {
      Authorization: authHeader(token),
      'Content-Type': 'application/json',
      'OData-Version': '4.0',
    },
    body: JSON.stringify({
      passwordCredential: {
        displayName: 'default',
        endDateTime: expiryDate.toISOString(),
      },
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to add blueprint client secret: ${response.status} ${error}`);
  }

  return response.json();
}

export interface AgentBlueprintPrincipal {
  id: string;
}

/**
 * Create the agent identity blueprint principal (the blueprint's service
 * principal/"managed identity"), used both as the blueprint's app-facing
 * identity and as a required step before agent identities become fully
 * usable. Requires the delegated `AgentIdentityBlueprintPrincipal.Create`
 * permission.
 */
export async function createAgentBlueprintPrincipal(
  token: string,
  appId: string
): Promise<AgentBlueprintPrincipal> {
  const response = await apiFetch(
    `${GRAPH_BASE_URL}/serviceprincipals/microsoft.graph.agentIdentityBlueprintPrincipal`,
    {
      method: 'POST',
      headers: {
        Authorization: authHeader(token),
        'Content-Type': 'application/json',
        'OData-Version': '4.0',
      },
      body: JSON.stringify({ appId }),
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to create agent blueprint principal: ${response.status} ${error}`);
  }

  return response.json();
}

/**
 * Grant a blueprint's own service principal the `AgentIdentity.CreateAsManager`
 * app role on Microsoft Graph. Without this, the blueprint can mint a valid
 * client-credentials token, but using it to create an agent identity 401s
 * with `Authorization_IdentityNotFound` -- the role is what actually
 * authorizes the blueprint to act as itself. Requires the delegated
 * `AppRoleAssignment.ReadWrite.All` permission.
 */
export async function grantAgentIdentityCreateAsManagerRole(
  token: string,
  blueprintServicePrincipalId: string
): Promise<void> {
  const graphSp = await getServicePrincipalByAppId(token, MICROSOFT_GRAPH_APP_ID);

  const response = await apiFetch(`${GRAPH_BASE_URL}/servicePrincipals/${blueprintServicePrincipalId}/appRoleAssignments`, {
    method: 'POST',
    headers: {
      Authorization: authHeader(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      principalId: blueprintServicePrincipalId,
      resourceId: graphSp.id,
      appRoleId: AGENT_IDENTITY_CREATE_AS_MANAGER_APP_ROLE_ID,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to grant AgentIdentity.CreateAsManager role: ${response.status} ${error}`);
  }
}

/**
 * Grant a blueprint's service principal a set of delegated OAuth2 scopes
 * on a resource app, consented tenant-wide (`AllPrincipals`). `scopes` is
 * the *additional* scopes to grant -- merges with whatever's already held
 * for the resource app, then delegates the actual PATCH/POST to
 * {@link setDelegatedPermissions}. Requires the delegated
 * `DelegatedPermissionGrant.ReadWrite.All` permission.
 */
export async function grantDelegatedPermissions(
  token: string,
  blueprintServicePrincipalId: string,
  resourceAppId: string,
  scopes: string[]
): Promise<void> {
  const existing = await findDelegatedPermissionGrant(token, blueprintServicePrincipalId, resourceAppId);
  const currentScopes = existing ? existing.scope.split(' ').filter((s) => s.length > 0) : [];
  const merged = [...new Set([...currentScopes, ...scopes])];

  await setDelegatedPermissions(token, blueprintServicePrincipalId, resourceAppId, merged);
}

/**
 * Set a blueprint's delegated scopes on a resource app to exactly `scopes` (not merged),
 * consented tenant-wide. Deletes the grant if `scopes` is empty, PATCHes it in place if
 * there's already a grant, or POSTs a new one otherwise. Shared by
 * {@link grantDelegatedPermissions} and {@link revokeDelegatedPermissions}, which compute
 * the merged/remaining scope set before delegating the actual write here. Same
 * `DelegatedPermissionGrant.ReadWrite.All` requirement as those callers.
 */
export async function setDelegatedPermissions(
  token: string,
  blueprintServicePrincipalId: string,
  resourceAppId: string,
  scopes: string[]
): Promise<void> {
  const existing = await findDelegatedPermissionGrant(token, blueprintServicePrincipalId, resourceAppId);

  if (scopes.length === 0) {
    if (!existing) return;
    const response = await apiFetch(`${GRAPH_BASE_URL}/oauth2PermissionGrants/${existing.id}`, {
      method: 'DELETE',
      headers: { Authorization: authHeader(token) },
    });
    if (!response.ok && response.status !== 404) {
      const error = await response.text();
      throw new Error(`Failed to revoke delegated permission grant for resource app ${resourceAppId}: ${response.status} ${error}`);
    }
    return;
  }

  if (existing) {
    const response = await apiFetch(`${GRAPH_BASE_URL}/oauth2PermissionGrants/${existing.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: authHeader(token),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ scope: scopes.join(' ') }),
    });
    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Failed to update delegated scope(s) "${scopes.join(', ')}" on resource app ${resourceAppId}: ${response.status} ${error}`);
    }
    return;
  }

  const resourceSp = await getServicePrincipalByAppId(token, resourceAppId);
  const response = await apiFetch(`${GRAPH_BASE_URL}/oauth2PermissionGrants`, {
    method: 'POST',
    headers: {
      Authorization: authHeader(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      clientId: blueprintServicePrincipalId,
      consentType: 'AllPrincipals',
      resourceId: resourceSp.id,
      scope: scopes.join(' '),
    }),
  });
  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to grant delegated scope(s) "${scopes.join(', ')}" on resource app ${resourceAppId}: ${response.status} ${error}`);
  }
}

/**
 * Grant the blueprint's service principal the Messaging Bot API's
 * (SMBA) `AgentData.ReadWrite` delegated scope, consented tenant-wide
 * (`AllPrincipals`). Without this, the agentic user's on-behalf-of token
 * exchange used to post/reply to conversations fails with `invalid_grant`
 * even though `AgentIdentity.CreateAsManager` (a separate, unrelated
 * role) is already granted -- that role only authorizes creating the
 * agent identity itself, not the agentic user's messaging traffic.
 * Requires the delegated `DelegatedPermissionGrant.ReadWrite.All`
 * permission.
 */
export async function grantSmbaAgentDataPermission(token: string, blueprintServicePrincipalId: string): Promise<void> {
  await grantDelegatedPermissions(token, blueprintServicePrincipalId, SMBA_APP_ID, ['AgentData.ReadWrite']);
}

/**
 * List every `oauth2PermissionGrant` directly held by a service
 * principal (a blueprint's or an agent identity's), across all resource
 * apps -- unlike {@link findDelegatedPermissionGrant}, which is scoped to
 * one resource app at a time. Used by `teams agent permissions list`
 * to show direct grants without the caller needing to already know
 * which resource apps to ask about.
 */
export async function listDelegatedPermissionGrants(
  token: string,
  servicePrincipalId: string
): Promise<{ id: string; resourceId: string; scope: string }[]> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/oauth2PermissionGrants?$filter=clientId eq '${servicePrincipalId}'`, {
    headers: { Authorization: authHeader(token) },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to list delegated permission grants: ${response.status} ${error}`);
  }

  const data = (await response.json()) as { value: { id: string; resourceId: string; scope: string }[] };
  return data.value;
}

/**
 * Look up a service principal directly by its Graph object ID, returning
 * just the `appId` needed to resolve a resource app's display name (e.g.
 * turning an `oauth2PermissionGrant`'s `resourceId` back into "Microsoft
 * Graph"/"SMBA"/"Power Platform").
 */
export async function getServicePrincipalById(token: string, id: string): Promise<{ id: string; appId: string }> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/servicePrincipals/${id}?$select=id,appId`, {
    headers: { Authorization: authHeader(token) },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to look up service principal ${id}: ${response.status} ${error}`);
  }

  return (await response.json()) as { id: string; appId: string };
}

/**
 * Find the existing tenant-wide (`AllPrincipals`) `oauth2PermissionGrant`
 * (if any) that grants a blueprint's service principal delegated scopes
 * on a given resource app, so an already-granted scope set can be
 * read/updated/revoked instead of blindly re-granted (which 409s on a
 * duplicate clientId/resourceId pair). Scoped to `AllPrincipals` because
 * Graph allows a separate, independent `Principal` (single-user) grant
 * for the same clientId/resourceId pair -- every caller here manages
 * tenant-wide consent, so a single-user grant must never be matched,
 * patched, or revoked in its place.
 */
export async function findDelegatedPermissionGrant(
  token: string,
  blueprintServicePrincipalId: string,
  resourceAppId: string
): Promise<{ id: string; scope: string } | undefined> {
  const resourceSp = await getServicePrincipalByAppId(token, resourceAppId);

  const response = await apiFetch(
    `${GRAPH_BASE_URL}/oauth2PermissionGrants?$filter=clientId eq '${blueprintServicePrincipalId}' and resourceId eq '${resourceSp.id}' and consentType eq 'AllPrincipals'`,
    {
      headers: { Authorization: authHeader(token) },
    }
  );

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to look up delegated permission grant for resource app ${resourceAppId}: ${response.status} ${error}`);
  }

  const data = (await response.json()) as { value: { id: string; scope: string }[] };
  return data.value[0];
}

/**
 * Revoke a set of delegated scopes previously granted to a blueprint's
 * service principal for a resource app. Scopes not in `scopes` that the
 * blueprint still holds for that resource app are left untouched --
 * subtracts `scopes` from what's currently granted, then delegates the
 * actual PATCH/DELETE to {@link setDelegatedPermissions}.
 */
export async function revokeDelegatedPermissions(
  token: string,
  blueprintServicePrincipalId: string,
  resourceAppId: string,
  scopes: string[]
): Promise<void> {
  const existing = await findDelegatedPermissionGrant(token, blueprintServicePrincipalId, resourceAppId);
  if (!existing) {
    return;
  }

  const remaining = existing.scope.split(' ').filter((s) => s.length > 0 && !scopes.includes(s));

  await setDelegatedPermissions(token, blueprintServicePrincipalId, resourceAppId, remaining);
}

/**
 * Mark additional scopes inheritable for a resource app, so every agent identity created
 * under this blueprint auto-inherits them. Scopes must already be granted on the blueprint
 * (see {@link grantDelegatedPermissions}) first. `scopes` is the *additional* set to mark
 * inheritable -- merges with whatever's already configured before writing. Uses
 * `enumeratedScopes` (an explicit list) rather than `allAllowedScopes` so only the requested
 * scopes cascade down. Delegates the actual write to {@link setInheritableResourcePermissions}
 * (PATCH if an entry already exists, POST otherwise).
 */
export async function addInheritableResourcePermissions(
  token: string,
  blueprintObjectId: string,
  resourceAppId: string,
  scopes: string[]
): Promise<void> {
  const current = await listInheritablePermissions(token, blueprintObjectId);
  const existingScopes = current.find((e) => e.resourceAppId === resourceAppId)?.inheritableScopes?.scopes ?? [];
  const merged = [...new Set([...existingScopes, ...scopes])];

  await setInheritableResourcePermissions(token, blueprintObjectId, resourceAppId, merged, current);
}

/**
 * Stop scopes from being inherited for a resource app, leaving other inheritable scopes
 * untouched. Only updates the inheritable-permissions declaration -- doesn't revoke the
 * scopes directly granted on the blueprint's own service principal (see
 * {@link revokeDelegatedPermissions}). Subtracts `scopes` from what's currently configured,
 * then delete-then-POSTs the remainder (or leaves it deleted if nothing remains).
 */
export async function removeInheritableResourcePermissions(
  token: string,
  blueprintObjectId: string,
  resourceAppId: string,
  scopes: string[]
): Promise<void> {
  const current = await listInheritablePermissions(token, blueprintObjectId);
  const existingScopes = current.find((e) => e.resourceAppId === resourceAppId)?.inheritableScopes?.scopes ?? [];
  const remaining = existingScopes.filter((s) => !scopes.includes(s));

  await setInheritableResourcePermissions(token, blueprintObjectId, resourceAppId, remaining, current);
}

/**
 * Set a resource app's inheritable scopes to exactly `scopes` (not merged). PATCHes the
 * existing entry for `resourceAppId` if one's already configured, or POSTs a new entry if
 * not -- Graph round-trips `inheritableScopes.scopes` correctly either way, so there's no
 * need to delete-then-recreate. Deletes the entry instead if `scopes` is empty. Shared by
 * {@link addInheritableResourcePermissions} and {@link removeInheritableResourcePermissions},
 * which already have the current entries on hand and can pass them via `currentEntries` to
 * skip a redundant list call.
 */
export async function setInheritableResourcePermissions(
  token: string,
  blueprintObjectId: string,
  resourceAppId: string,
  scopes: string[],
  currentEntries?: InheritablePermissionEntry[]
): Promise<void> {
  if (scopes.length === 0) {
    await deleteInheritablePermission(token, blueprintObjectId, resourceAppId);
    return;
  }

  const baseUrl = `${GRAPH_BASE_URL}/applications/${blueprintObjectId}/microsoft.graph.agentIdentityBlueprint/inheritablePermissions`;
  const current = currentEntries ?? (await listInheritablePermissions(token, blueprintObjectId));
  const exists = current.some((e) => e.resourceAppId === resourceAppId);

  const inheritableScopes = {
    '@odata.type': 'microsoft.graph.enumeratedScopes',
    scopes,
  };

  const response = exists
    ? await apiFetch(`${baseUrl}/${resourceAppId}`, {
        method: 'PATCH',
        headers: {
          Authorization: authHeader(token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ inheritableScopes }),
      })
    : await apiFetch(baseUrl, {
        method: 'POST',
        headers: {
          Authorization: authHeader(token),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ resourceAppId, inheritableScopes }),
      });

  if (response.ok) {
    return;
  }

  const error = await response.text();
  throw new Error(`Failed to configure inheritable permissions for resource app ${resourceAppId}: ${response.status} ${error}`);
}

export interface InheritablePermissionEntry {
  resourceAppId: string;
  inheritableScopes?: {
    kind?: string;
    scopes?: string[];
  };
}

/**
 * List every resource app currently configured as inheritable on a
 * blueprint. Called right after the blueprint application is created in
 * some flows, where a transient `Request_ResourceNotFound` can occur if
 * Graph hasn't yet replicated the new application object -- retry that
 * specific case rather than failing immediately.
 */
export async function listInheritablePermissions(token: string, blueprintObjectId: string): Promise<InheritablePermissionEntry[]> {
  return retryOnReplicationLag(
    async () => {
      const response = await apiFetch(
        `${GRAPH_BASE_URL}/applications/${blueprintObjectId}/microsoft.graph.agentIdentityBlueprint/inheritablePermissions`,
        {
          headers: { Authorization: authHeader(token) },
        }
      );

      if (!response.ok) {
        const error = await response.text();
        throw new Error(`Failed to list inheritable permissions: ${response.status} ${error}`);
      }

      const data = (await response.json()) as { value: InheritablePermissionEntry[] };
      return data.value;
    },
    (message) => message.includes('Request_ResourceNotFound')
  );
}

/**
 * Stop a resource app's scopes from being inherited by agent identities
 * created under this blueprint. This only removes the inheritable-permissions
 * declaration -- it doesn't revoke the scopes directly granted on the
 * blueprint's own service principal (see {@link revokeDelegatedPermissions}).
 */
export async function deleteInheritablePermission(token: string, blueprintObjectId: string, resourceAppId: string): Promise<void> {
  const response = await apiFetch(
    `${GRAPH_BASE_URL}/applications/${blueprintObjectId}/microsoft.graph.agentIdentityBlueprint/inheritablePermissions/${resourceAppId}`,
    {
      method: 'DELETE',
      headers: { Authorization: authHeader(token) },
    }
  );

  if (!response.ok && response.status !== 404) {
    const error = await response.text();
    throw new Error(`Failed to remove inheritable permissions for resource app ${resourceAppId}: ${response.status} ${error}`);
  }
}

/**
 * Delete an agent identity blueprint application by its Graph object ID.
 * Deleting the blueprint cascades: Microsoft Entra automatically cleans up
 * all child agent identities and their agents' user accounts, so this is
 * the only delete call `teams agent blueprint delete` needs for those. 404s are
 * swallowed (already deleted).
 */
/**
 * Find every agent identity service principal created under a blueprint,
 * following `@odata.nextLink` pagination. Cascade deletion of a blueprint
 * is async and best-effort -- per Microsoft's own docs, agents' user
 * accounts in particular "aren't [always] automatically cleaned up as
 * part of cascade deletion" -- so `teams agent blueprint delete` looks
 * these up itself and deletes each one (and its agentic user) explicitly
 * rather than relying on the cascade to have already run. A reusable
 * blueprint can have many identities (one per `teams agent user create`
 * against it), not just one.
 */
export async function findAgentIdentitiesForBlueprint(token: string, blueprintId: string): Promise<{ id: string }[]> {
  const identities: { id: string }[] = [];
  let url: string | undefined =
    `${GRAPH_BASE_URL}/servicePrincipals/microsoft.graph.agentIdentity?$filter=agentIdentityBlueprintId eq '${blueprintId}'&$count=true`;

  while (url) {
    const response = await apiFetch(url, {
      headers: { Authorization: authHeader(token), ConsistencyLevel: 'eventual' },
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Failed to look up the blueprint's agent identities: ${response.status} ${error}`);
    }

    const data = (await response.json()) as { value: { id: string }[]; '@odata.nextLink'?: string };
    identities.push(...data.value);
    url = data['@odata.nextLink'];
  }

  return identities;
}

/** Find the agentic user (if any) provisioned for an agent identity. */
export async function findAgenticUserForIdentity(
  token: string,
  agentIdentityObjectId: string
): Promise<{ id: string } | undefined> {
  return (await findAgenticUsersForIdentity(token, agentIdentityObjectId))[0];
}

export async function findAgenticUsersForIdentity(token: string, agentIdentityObjectId: string): Promise<{ id: string }[]> {
  const users: { id: string }[] = [];
  let url: string | undefined =
    `${GRAPH_BASE_URL}/users/microsoft.graph.agentUser?$filter=identityParentId eq '${agentIdentityObjectId.replace(/'/g, "''")}'&$count=true`;
  while (url) {
    const response = await apiFetch(url, {
      headers: { Authorization: authHeader(token), ConsistencyLevel: 'eventual' },
    });
    if (!response.ok) {
      throw new Error(`Failed to look up the agent identity's agentic users: ${response.status} ${await response.text()}`);
    }
    const data = (await response.json()) as { value: { id: string }[]; '@odata.nextLink'?: string };
    users.push(...data.value);
    url = data['@odata.nextLink'];
  }
  return users;
}

/**
 * Look up an agentic user directly by its object ID or UPN, returning the
 * object ID of its parent agent identity (`identityParentId`) alongside
 * its own. Used by `teams agent user delete <userIdOrUpn>` so a specific
 * agentic user (and its identity) can be targeted without first having to
 * know which blueprint created it. Returns undefined on a 404 (not
 * found/already deleted).
 */
export async function getAgenticUserByIdOrUpn(
  token: string,
  userIdOrUpn: string
): Promise<{ id: string; identityParentId: string } | undefined> {
  const response = await apiFetch(
    `${GRAPH_BASE_URL}/users/${encodeURIComponent(userIdOrUpn)}/microsoft.graph.agentUser?$select=id,identityParentId`,
    {
      headers: { Authorization: authHeader(token) },
    }
  );

  if (response.status === 404) return undefined;
  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to look up agentic user: ${response.status} ${error}`);
  }

  return response.json();
}

/** Delete an agentic user by its Graph object ID. 404s are swallowed (already deleted). */
export async function deleteUser(token: string, userObjectId: string): Promise<void> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/users/${userObjectId}`, {
    method: 'DELETE',
    headers: { Authorization: authHeader(token) },
  });

  if (!response.ok && response.status !== 404) {
    const error = await response.text();
    throw new Error(`Failed to delete agentic user: ${response.status} ${error}`);
  }
}

export async function deleteApplication(token: string, appObjectId: string): Promise<void> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/applications/${appObjectId}`, {
    method: 'DELETE',
    headers: { Authorization: authHeader(token) },
  });

  if (!response.ok && response.status !== 404) {
    const error = await response.text();
    throw new Error(`Failed to delete Entra application: ${response.status} ${error}`);
  }
}

/**
 * Delete a service principal by its Graph object ID. Used defensively
 * after `deleteApplication` to clean up the blueprint's own service
 * principal in case the cascade delete doesn't cover it. 404s are
 * swallowed (already deleted).
 */
export async function deleteServicePrincipal(token: string, spObjectId: string): Promise<void> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/serviceprincipals/${spObjectId}`, {
    method: 'DELETE',
    headers: { Authorization: authHeader(token) },
  });

  if (!response.ok && response.status !== 404) {
    const error = await response.text();
    throw new Error(`Failed to delete service principal: ${response.status} ${error}`);
  }
}

export interface OrganizationInfo {
  /** Tenant's default verified domain (e.g. `contoso.onmicrosoft.com`), used to build the agentic user's UPN. */
  defaultDomain?: string;
  /** Tenant's default country/region code (e.g. `US`), used as the agentic user's `usageLocation`. */
  countryLetterCode?: string;
}

/**
 * Look up the tenant's default verified domain and country code, used to
 * derive the agentic user's UPN and `usageLocation` without prompting for
 * them when they can be discovered automatically.
 */
export async function getOrganizationInfo(token: string): Promise<OrganizationInfo> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/organization?$select=verifiedDomains,countryLetterCode`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to look up tenant organization info: ${response.status} ${error}`);
  }

  const data = (await response.json()) as {
    value: Array<{ verifiedDomains?: Array<{ name: string; isDefault?: boolean }>; countryLetterCode?: string }>;
  };
  const org = data.value[0];
  const defaultDomain = org?.verifiedDomains?.find((d) => d.isDefault)?.name ?? org?.verifiedDomains?.[0]?.name;
  return {
    ...(defaultDomain ? { defaultDomain } : {}),
    ...(org?.countryLetterCode ? { countryLetterCode: org.countryLetterCode } : {}),
  };
}

export interface SubscribedSkuServicePlan {
  servicePlanName: string;
  /** `'Success'` means the plan is actually provisioned/active for this SKU, not pending/disabled. */
  provisioningStatus: string;
}

export interface SubscribedSku {
  skuId: string;
  skuPartNumber: string;
  /** Total purchased seats for this SKU. */
  enabledUnits: number;
  consumedUnits: number;
  /** Only `'User'` SKUs are assignable to an individual user; `'Company'` SKUs are tenant-wide and can't be. */
  appliesTo: string;
  /** `'Enabled'` means the SKU currently has at least one usable prepaid unit; `Suspended`/`Deleted`/`LockedOut` SKUs can't be assigned. */
  capabilityStatus: string;
  /** The service plans (capabilities) this SKU grants -- used to detect Teams-enabling (M365/O365) SKUs vs. standalone products like Power BI or Visio. */
  servicePlans: SubscribedSkuServicePlan[];
}

/**
 * List all of a tenant's subscribed SKUs (e.g. `AGENT_365`, `ENTERPRISEPACK`),
 * used to let the user pick which license to assign to a freshly created
 * agentic user -- there's no single fixed SKU that works across tenants
 * (the exact license a tenant has varies), so the caller presents this
 * list instead of assuming one.
 */
export async function listSubscribedSkus(token: string): Promise<SubscribedSku[]> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/subscribedSkus`, {
    headers: { Authorization: authHeader(token) },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to look up subscribed SKUs: ${response.status} ${error}`);
  }

  const data = (await response.json()) as {
    value: Array<{
      skuId: string;
      skuPartNumber: string;
      consumedUnits: number;
      prepaidUnits?: { enabled?: number };
      appliesTo?: string;
      capabilityStatus?: string;
      servicePlans?: Array<{ servicePlanName?: string; provisioningStatus?: string }>;
    }>;
  };

  return data.value.map((sku) => ({
    skuId: sku.skuId,
    skuPartNumber: sku.skuPartNumber,
    enabledUnits: sku.prepaidUnits?.enabled ?? 0,
    consumedUnits: sku.consumedUnits,
    appliesTo: sku.appliesTo ?? 'User',
    capabilityStatus: sku.capabilityStatus ?? 'Enabled',
    servicePlans: (sku.servicePlans ?? [])
      .filter((sp): sp is { servicePlanName: string; provisioningStatus: string } =>
        Boolean(sp.servicePlanName && sp.provisioningStatus)
      )
      .map((sp) => ({ servicePlanName: sp.servicePlanName, provisioningStatus: sp.provisioningStatus })),
  }));
}

/**
 * Assign a license SKU to a user via `POST /users/{id}/assignLicense`.
 * `usageLocation` must already be set on the user (it's a required
 * precondition for license assignment, and `createAgenticUser` always
 * sets it).
 */
export async function assignLicense(token: string, userId: string, skuId: string): Promise<void> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/users/${userId}/assignLicense`, {
    method: 'POST',
    headers: {
      Authorization: authHeader(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      addLicenses: [{ skuId, disabledPlans: [] }],
      removeLicenses: [],
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to assign license: ${response.status} ${error}`);
  }
}

/** Currently assigned license SKU IDs for a user, used to clear them all on `--no-license`. */
export async function getAssignedLicenseSkuIds(token: string, userId: string): Promise<string[]> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/users/${userId}?$select=assignedLicenses`, {
    headers: { Authorization: authHeader(token) },
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to look up assigned licenses: ${response.status} ${error}`);
  }

  const data = (await response.json()) as { assignedLicenses?: Array<{ skuId: string }> };
  return (data.assignedLicenses ?? []).map((l) => l.skuId);
}

/** Removes one or more previously-assigned license SKUs from a user via the same `assignLicense` action. */
export async function removeLicenses(token: string, userId: string, skuIds: string[]): Promise<void> {
  if (skuIds.length === 0) return;

  const response = await apiFetch(`${GRAPH_BASE_URL}/users/${userId}/assignLicense`, {
    method: 'POST',
    headers: {
      Authorization: authHeader(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      addLicenses: [],
      removeLicenses: skuIds,
    }),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to remove license: ${response.status} ${error}`);
  }
}

/** PATCH a user with partial updates (e.g. `displayName`, `usageLocation`, `userPrincipalName`). */
export async function updateUser(token: string, userId: string, updates: Record<string, unknown>): Promise<void> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/users/${userId}`, {
    method: 'PATCH',
    headers: {
      Authorization: authHeader(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(updates),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to update user: ${response.status} ${error}`);
  }
}

/**
 * PATCH a service principal with partial updates. Used to keep an agent
 * identity's `displayName` in sync with its agentic user's name -- the
 * identity is itself a `servicePrincipals/microsoft.graph.agentIdentity`
 * object, so a plain service principal PATCH renames it.
 */
export async function updateServicePrincipal(
  token: string,
  servicePrincipalId: string,
  updates: Record<string, unknown>
): Promise<void> {
  const response = await apiFetch(`${GRAPH_BASE_URL}/servicePrincipals/${servicePrincipalId}`, {
    method: 'PATCH',
    headers: {
      Authorization: authHeader(token),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(updates),
  });

  if (!response.ok) {
    const error = await response.text();
    throw new Error(`Failed to update service principal: ${response.status} ${error}`);
  }
}
