import type { AccountInfo } from '@azure/msal-node';
import type { Command } from 'commander';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  account: vi.fn(), token: vi.fn(), identity: vi.fn(), user: vi.fn(), blueprint: vi.fn(),
  grants: vi.fn(), resource: vi.fn(), find: vi.fn(), grant: vi.fn(), revoke: vi.fn(), set: vi.fn(),
  inherited: vi.fn(), addInherited: vi.fn(), removeInherited: vi.fn(), setInherited: vi.fn(),
  json: vi.fn(), info: vi.fn(),
}));
vi.mock('../src/apps/graph.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/apps/graph.js')>(),
  getAgentIdentity: mocks.identity,
  getAgenticUserByIdOrUpn: mocks.user,
  listDelegatedPermissionGrants: mocks.grants,
  getServicePrincipalById: mocks.resource,
  findDelegatedPermissionGrant: mocks.find,
  grantDelegatedPermissions: mocks.grant,
  revokeDelegatedPermissions: mocks.revoke,
  setDelegatedPermissions: mocks.set,
  listInheritablePermissions: mocks.inherited,
  addInheritableResourcePermissions: mocks.addInherited,
  removeInheritableResourcePermissions: mocks.removeInherited,
  setInheritableResourcePermissions: mocks.setInherited,
}));
vi.mock('../src/commands/agent/blueprint/actions.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/commands/agent/blueprint/actions.js')>(),
  resolveBlueprintCleanupTarget: mocks.blueprint,
}));
vi.mock('../src/utils/az.js', () => ({ getAzAccessToken: mocks.token }));
vi.mock('../src/utils/json-output.js', () => ({ outputJson: mocks.json }));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: mocks.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/commands/agent/shared.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/commands/agent/shared.js')>(),
  requireAgentAccount: mocks.account,
  withAgentSpinner: async <T>(_text: unknown, _silent: boolean, action: () => Promise<T>): Promise<T> => action(),
}));
vi.mock('../src/utils/errors.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/utils/errors.js')>(),
  wrapAction: <T extends unknown[]>(action: (...args: T) => Promise<void>): ((...args: T) => Promise<void>) => action,
}));

const identityId = '11111111-1111-4111-8111-111111111111';
const applicationId = '22222222-2222-4222-8222-222222222222';
const blueprintId = '33333333-3333-4333-8333-333333333333';
const graphId = '00000003-0000-0000-c000-000000000000';
const account: AccountInfo = {
  homeAccountId: 'home', environment: 'login.microsoftonline.com', tenantId: 'tenant',
  localAccountId: 'admin', username: 'admin@example.com',
};
const targets = [
  { flag: '--identity-object-id', id: identityId, principal: identityId },
  { flag: '--user', id: 'au@example.com', principal: identityId },
  { flag: '--blueprint-id', id: blueprintId, principal: 'blueprint-sp' },
];
let agent: Command;
let directScopes: string[];

function permissions(): Command {
  const command = agent.commands.find((entry) => entry.name() === 'permissions');
  if (!command) throw new Error('teams agent permissions is not registered');
  return command;
}

async function run(...args: string[]): Promise<void> {
  await permissions().parseAsync([...args, '--json'], { from: 'user' });
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  directScopes = ['Mail.Read'];
  mocks.account.mockResolvedValue(account);
  mocks.token.mockResolvedValue('admin-token');
  mocks.identity.mockResolvedValue({
    id: identityId, appId: applicationId, displayName: 'Agent', agentIdentityBlueprintId: blueprintId,
  });
  mocks.user.mockResolvedValue({ id: 'au', identityParentId: identityId });
  mocks.blueprint.mockResolvedValue({
    agentBlueprintId: blueprintId, agentBlueprintObjectId: 'blueprint-object',
    agentBlueprintServicePrincipalObjectId: 'blueprint-sp',
  });
  mocks.grants.mockResolvedValue([{ resourceId: 'graph-sp', scope: 'Mail.Read' }]);
  mocks.resource.mockResolvedValue({ appId: graphId });
  mocks.find.mockImplementation(async () =>
    directScopes.length ? { id: 'grant', scope: directScopes.join(' ') } : undefined
  );
  mocks.grant.mockImplementation(async (_token: string, _identity: string, _resource: string, scopes: string[]) => {
    directScopes = [...new Set([...directScopes, ...scopes])];
  });
  mocks.revoke.mockImplementation(async (_token: string, _identity: string, _resource: string, scopes: string[]) => {
    directScopes = directScopes.filter((scope) => !scopes.includes(scope));
  });
  mocks.set.mockImplementation(async (_token: string, _identity: string, _resource: string, scopes: string[]) => {
    directScopes = scopes;
  });
  mocks.inherited.mockResolvedValue([{
    resourceAppId: graphId, inheritableScopes: { kind: 'enumerated', scopes: ['Mail.Read'] },
  }]);
  ({ agentCommand: agent } = await import('../src/commands/agent/index.js'));
});

describe('unified agent permissions', () => {
  it('replaces nested permission groups while preserving lifecycle commands', () => {
    expect(permissions().commands.map((command) => command.name())).toEqual(['list', 'add', 'remove', 'set']);
    for (const name of ['blueprint', 'identity', 'user']) {
      const group = agent.commands.find((command) => command.name() === name);
      expect(group?.commands.map((command) => command.name())).toEqual(expect.arrayContaining(['create', 'update', 'delete']));
      expect(group?.commands.map((command) => command.name())).not.toContain('permissions');
    }
    for (const command of permissions().commands) {
      expect(command.options.map((option) => option.long)).toEqual(expect.arrayContaining([
        '--blueprint-id', '--identity-object-id', '--user', '--json',
      ]));
      expect(command.options.find((option) => option.long === '--json')).toMatchObject({
        required: false, optional: false,
      });
    }
  });

  it.each(targets)('lists the correct grant target for $flag without writes or human output', async ({ flag, id, principal }) => {
    await run('list', flag, id);
    expect(mocks.grants).toHaveBeenCalledWith('admin-token', principal);
    expect(mocks.account).toHaveBeenCalledWith(true);
    expect(mocks.json).toHaveBeenCalledOnce();
    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
    if (flag === '--blueprint-id') {
      expect(mocks.json).toHaveBeenCalledWith([{
        resourceAppId: graphId, resourceAppName: 'Microsoft Graph',
        scopes: [{ scope: 'Mail.Read', inheritable: true }],
      }]);
    } else {
      expect(mocks.json).toHaveBeenCalledWith([{
        resourceAppId: graphId, resourceAppName: 'Microsoft Graph', scopes: ['Mail.Read'],
      }]);
      expect(mocks.inherited).not.toHaveBeenCalled();
    }
  });

  it.each(targets)('adds normalized scopes to only the selected $flag target', async ({ flag, id, principal }) => {
    await run('add', 'Mail.Send, Mail.Send', flag, id);
    expect(mocks.grant).toHaveBeenCalledExactlyOnceWith('admin-token', principal, graphId, ['Mail.Send']);
    expect(directScopes).toEqual(['Mail.Read', 'Mail.Send']);
    expect(mocks.addInherited).not.toHaveBeenCalled();
    expect(mocks.setInherited).not.toHaveBeenCalled();
    expect(mocks.json).toHaveBeenCalledOnce();
    expect(mocks.info).not.toHaveBeenCalled();
    if (flag === '--user') {
      expect(mocks.user).toHaveBeenCalledWith('admin-token', id);
    } else {
      expect(mocks.user).not.toHaveBeenCalled();
    }
    if (flag === '--identity-object-id') {
      expect(mocks.identity).toHaveBeenCalledWith('admin-token', identityId);
      expect(mocks.token).toHaveBeenCalledExactlyOnceWith('https://graph.microsoft.com', 'tenant');
      expect(mocks.json).toHaveBeenCalledWith({
        resourceAppId: graphId, resourceAppName: 'Microsoft Graph', scopes: ['Mail.Read', 'Mail.Send'],
      });
    }
  });

  it.each(targets)('removes scopes only from the selected $flag target', async ({ flag, id, principal }) => {
    directScopes = ['Mail.Read', 'Mail.Send'];
    await run('remove', 'Mail.Send', flag, id);
    expect(mocks.revoke).toHaveBeenCalledExactlyOnceWith('admin-token', principal, graphId, ['Mail.Send']);
    expect(directScopes).toEqual(['Mail.Read']);
    if (flag === '--blueprint-id') {
      expect(mocks.removeInherited).toHaveBeenCalledWith('admin-token', 'blueprint-object', graphId, ['Mail.Send']);
    } else {
      expect(mocks.removeInherited).not.toHaveBeenCalled();
    }
  });

  it.each(targets)('sets the exact scope list for $flag, including removal of omitted scopes', async ({ flag, id, principal }) => {
    await run('set', 'Mail.Send', flag, id);
    expect(directScopes).toEqual(['Mail.Send']);
    if (flag === '--blueprint-id') {
      expect(mocks.set).toHaveBeenCalledWith('admin-token', principal, graphId, ['Mail.Send']);
      expect(mocks.setInherited).toHaveBeenCalledWith('admin-token', 'blueprint-object', graphId, []);
    } else {
      expect(mocks.grant).toHaveBeenCalledWith('admin-token', principal, graphId, ['Mail.Send']);
      expect(mocks.revoke).toHaveBeenCalledWith('admin-token', principal, graphId, ['Mail.Read']);
      expect(mocks.setInherited).not.toHaveBeenCalled();
    }
  });

  it.each(['add', 'set'])('opts into Blueprint inheritance explicitly with %s --inheritable', async (operation) => {
    await run(operation, 'Mail.Send', '--blueprint-id', blueprintId, '--inheritable');
    const change = operation === 'add' ? mocks.addInherited : mocks.setInherited;
    expect(change).toHaveBeenCalledWith('admin-token', 'blueprint-object', graphId, ['Mail.Send']);
  });

  it.each(['--identity-object-id', '--user'])('rejects inheritance for %s before authentication', async (flag) => {
    await expect(run('add', 'Mail.Send', flag, identityId, '--inheritable'))
      .rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    expect(mocks.account).not.toHaveBeenCalled();
    expect(mocks.grant).not.toHaveBeenCalled();
  });

  it.each([
    { flags: [] },
    { flags: ['--blueprint-id', blueprintId, '--identity-object-id', identityId] },
    { flags: ['--identity-object-id', identityId, '--user', 'au@example.com'] },
    { flags: ['--blueprint-id', blueprintId, '--user', 'au@example.com'] },
  ])('requires exactly one target ($flags)', async ({ flags }) => {
    await expect(run('list', ...flags)).rejects.toMatchObject({
      code: flags.length ? 'VALIDATION_CONFLICT' : 'VALIDATION_MISSING',
    });
    expect(mocks.account).not.toHaveBeenCalled();
  });

  it.each(['add', 'remove'])('rejects empty scope lists for %s before authentication', async (operation) => {
    await expect(run(operation, ' , ', '--identity-object-id', identityId))
      .rejects.toMatchObject({ code: 'VALIDATION_MISSING' });
    expect(mocks.account).not.toHaveBeenCalled();
  });

  it('clears only direct AAI grants when set receives an empty list', async () => {
    await run('set', '', '--identity-object-id', identityId);
    expect(directScopes).toEqual([]);
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.setInherited).not.toHaveBeenCalled();
    expect(mocks.json).toHaveBeenCalledWith({
      resourceAppId: graphId, resourceAppName: 'Microsoft Graph', scopes: [],
    });
  });

  it('supports an explicit resource application ID without substituting Graph', async () => {
    await run('add', 'Resource.Read', '--identity-object-id', identityId, '--resource', applicationId);
    expect(mocks.grant).toHaveBeenCalledWith('admin-token', identityId, applicationId, ['Resource.Read']);
  });

  it('rejects unknown resource aliases before authentication', async () => {
    await expect(run('add', 'Mail.Send', '--identity-object-id', identityId, '--resource', 'not-an-api'))
      .rejects.toMatchObject({ code: 'VALIDATION_FORMAT' });
    expect(mocks.account).not.toHaveBeenCalled();
  });

  it('rejects empty targets and malformed identity Object IDs before Graph reads', async () => {
    await expect(run('list', '--user', ' ')).rejects.toMatchObject({ code: 'VALIDATION_MISSING' });
    await expect(run('add', 'Mail.Send', '--identity-object-id', 'not-an-object-id'))
      .rejects.toMatchObject({ code: 'VALIDATION_FORMAT' });
    expect(mocks.identity).not.toHaveBeenCalled();
    expect(mocks.grant).not.toHaveBeenCalled();
  });

  it('requires a live matching AAI and never falls back to another object or AU', async () => {
    mocks.identity.mockResolvedValue({
      id: applicationId, appId: 'other-app', displayName: 'Wrong agent', agentIdentityBlueprintId: blueprintId,
    });
    await expect(run('add', 'Mail.Send', '--identity-object-id', identityId))
      .rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.user).not.toHaveBeenCalled();
  });

  it('reports identity lookup failures without mutation or success JSON', async () => {
    mocks.identity.mockRejectedValue(new Error('Not an agent identity'));
    await expect(run('add', 'Mail.Send', '--identity-object-id', identityId)).rejects.toMatchObject({
      code: 'AGENT_IDENTITY_PERMISSIONS_FAILED', message: 'Not an agent identity',
    });
    expect(mocks.grant).not.toHaveBeenCalled();
    expect(mocks.json).not.toHaveBeenCalled();
  });

  it('reports Graph write failures without success JSON', async () => {
    mocks.grant.mockRejectedValue(new Error('Graph forbidden'));
    await expect(run('add', 'Mail.Send', '--identity-object-id', identityId)).rejects.toMatchObject({
      code: 'AGENT_IDENTITY_PERMISSIONS_FAILED', message: 'Graph forbidden',
    });
    expect(mocks.json).not.toHaveBeenCalled();
    expect(mocks.revoke).not.toHaveBeenCalled();
  });
});
