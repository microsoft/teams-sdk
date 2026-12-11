import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliError } from '../src/utils/errors.js';
import {
  createAadApp, createClientSecret, getAadAppByClientId, getAadAppFull, updateAadApp,
  addBlueprintSecret, assignLicense, createAgentBlueprint, createAgentBlueprintPrincipal,
  createAgentIdentity, createAgenticUser, deleteApplication, deleteServicePrincipal, deleteUser,
  getAgenticUserByIdOrUpn, getBlueprintToken, getServicePrincipalByAppId,
  listDelegatedPermissionGrants, listInheritablePermissions, listSubscribedSkus,
  setInheritableResourcePermissions, updateServicePrincipal, updateUser,
} from '../src/apps/graph.js';

interface GraphFailureCase {
  action: string;
  run: () => Promise<unknown>;
}

const cases: GraphFailureCase[] = [
  { action: 'create AAD app', run: () => createAadApp('token', 'Test app') },
  { action: 'look up AAD app', run: () => getAadAppByClientId('token', 'client-id') },
  { action: 'get AAD app', run: () => getAadAppFull('token', 'object-id') },
  { action: 'update AAD app', run: () => updateAadApp('token', 'object-id', { displayName: 'Updated' }) },
  { action: 'create client secret', run: () => createClientSecret('token', 'object-id') },
  { action: 'look up service principal', run: () => getServicePrincipalByAppId('token', 'client-id') },
  { action: 'authenticate as the agent blueprint', run: () => getBlueprintToken('tenant', 'client', 'mock-secret') },
  { action: 'create agent identity', run: () => createAgentIdentity('token', {
    displayName: 'Test', agentIdentityBlueprintId: 'blueprint', sponsorObjectId: 'sponsor',
  }) },
  { action: 'create agentic user', run: () => createAgenticUser('token', {
    displayName: 'Test', mailNickname: 'test', userPrincipalName: 'test@example.invalid',
    identityParentId: 'identity', usageLocation: 'US',
  }) },
  { action: 'create agent blueprint', run: () => createAgentBlueprint('token', {
    displayName: 'Test', sponsorObjectId: 'sponsor',
  }) },
  { action: 'add blueprint client secret', run: () => addBlueprintSecret('token', 'blueprint') },
  { action: 'create agent blueprint principal', run: () => createAgentBlueprintPrincipal('token', 'client-id') },
  { action: 'list delegated permission grants', run: () => listDelegatedPermissionGrants('token', 'principal') },
  { action: 'list inheritable permissions', run: () => listInheritablePermissions('token', 'blueprint') },
  { action: 'configure inheritable permissions for resource app resource', run: () =>
    setInheritableResourcePermissions('token', 'blueprint', 'resource', ['Mail.Read'], []) },
  { action: 'delete agentic user', run: () => deleteUser('token', 'user') },
  { action: 'delete agent blueprint', run: () => deleteApplication('token', 'blueprint') },
  { action: 'delete service principal', run: () => deleteServicePrincipal('token', 'principal') },
  { action: 'look up subscribed SKUs', run: () => listSubscribedSkus('token') },
  { action: 'assign license', run: () => assignLicense('token', 'user', 'sku') },
  { action: 'update user', run: () => updateUser('token', 'user', { displayName: 'Test' }) },
  { action: 'update service principal', run: () => updateServicePrincipal('token', 'principal', { displayName: 'Test' }) },
];

describe('Graph HTTP errors', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(cases)('labels the original server response when failing to $action', async ({ action, run }) => {
    const body = { error: { code: 'Authorization_RequestDenied', message: 'Insufficient privileges' } };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(body, { status: 403, statusText: 'Forbidden' })
    );
    vi.stubGlobal('fetch', fetchMock);
    const failure: unknown = await run().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(CliError);
    expect(failure).toMatchObject({
      name: 'Error',
      message: `Failed to ${action}: 403 Forbidden. Server response: ${JSON.stringify(body)}`,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('preserves token replication retries when the server error body is labeled', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error_description: 'AADSTS7000215: replication delay' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access_token: 'mock-blueprint-token' }));
    vi.stubGlobal('fetch', fetchMock);
    const result = expect(getBlueprintToken('tenant', 'client', 'mock-secret')).resolves.toBe('mock-blueprint-token');
    await vi.runAllTimersAsync();
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      error: 'Authorization_IdentityNotFound',
      run: () => createAgentIdentity('token', {
        displayName: 'Test', agentIdentityBlueprintId: 'blueprint', sponsorObjectId: 'sponsor',
      }),
      success: { id: 'identity' },
    },
    {
      error: 'IdentityParent does not exist',
      run: () => createAgenticUser('token', {
        displayName: 'Test', mailNickname: 'test', userPrincipalName: 'test@example.invalid',
        identityParentId: 'identity', usageLocation: 'US',
      }),
      success: { id: 'user' },
    },
    {
      error: 'Request_ResourceNotFound',
      run: () => listInheritablePermissions('token', 'blueprint'),
      success: { value: [] },
    },
  ])('retains the upstream replication retry for $error', async ({ error, run, success }) => {
    vi.useFakeTimers();
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ error: { code: error, message: error } }, { status: 404 }))
      .mockResolvedValueOnce(Response.json(success));
    vi.stubGlobal('fetch', fetchMock);
    const result = expect(run()).resolves.toEqual('value' in success ? success.value : success);
    await vi.runAllTimersAsync();
    await result;
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps delete and lookup 404 sentinels without retries', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(deleteApplication('token', 'blueprint')).resolves.toBeUndefined();
    await expect(deleteServicePrincipal('token', 'principal')).resolves.toBeUndefined();
    await expect(deleteUser('token', 'user')).resolves.toBeUndefined();
    await expect(getAgenticUserByIdOrUpn('token', 'user')).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
