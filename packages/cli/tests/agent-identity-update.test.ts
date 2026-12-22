import type { AccountInfo } from '@azure/msal-node';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as configApi from '../src/apps/agent-config.js';

const mocks = vi.hoisted(() => ({
  identity: vi.fn(), update: vi.fn(), token: vi.fn(), input: vi.fn(),
  interactive: vi.fn(), json: vi.fn(), info: vi.fn(), account: vi.fn(),
}));
vi.mock('../src/apps/graph.js', () => ({
  getAgentIdentity: mocks.identity,
  updateServicePrincipal: mocks.update,
}));
vi.mock('../src/utils/az.js', () => ({ getAzAccessToken: mocks.token }));
vi.mock('@inquirer/prompts', () => ({ input: mocks.input }));
vi.mock('../src/utils/interactive.js', () => ({ isInteractive: mocks.interactive }));
vi.mock('../src/utils/json-output.js', () => ({ outputJson: mocks.json }));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: mocks.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/commands/agent/shared.js', () => ({
  requireAgentAccount: mocks.account,
  withAgentSpinner: async <T>(_text: unknown, _silent: boolean, action: () => Promise<T>): Promise<T> => action(),
}));

const account: AccountInfo = {
  homeAccountId: 'home', environment: 'login.microsoftonline.com', tenantId: 'tenant',
  localAccountId: 'sponsor', username: 'admin@example.com',
};
const identity = {
  id: 'identity-object', appId: 'identity-client', displayName: 'Old name',
  agentIdentityBlueprintId: 'blueprint',
};
const config: configApi.AgentGeneratedConfig = {
  agentBlueprintId: 'blueprint', agentBlueprintObjectId: 'blueprint-object',
  agentBlueprintServicePrincipalObjectId: 'blueprint-principal',
  agentBlueprintName: 'Blueprint name', completedAt: '2026-12-17T00:00:00Z',
  agentIdentities: [
    { agentIdentityObjectId: identity.id, agentIdentityName: 'Old name', agentIdentityApplicationId: identity.appId },
  ],
  agentUsers: [{
    agentIdentityObjectId: identity.id, agenticUserId: 'user', agenticUserName: 'AU name',
    userPrincipalName: 'au@example.com',
  }],
  agentBots: [{
    agentIdentityObjectId: identity.id, agentIdentityApplicationId: identity.appId, manifestId: 'manifest',
    name: 'Bot name', endpoint: 'https://example.com/api/messages', stage: 'complete',
    azure: { subscriptionId: 'subscription', resourceGroup: 'group', location: 'eastus' },
  }],
};
let cwd: string;
beforeEach(() => {
  vi.resetAllMocks();
  cwd = mkdtempSync(join(tmpdir(), 'teams-identity-update-'));
  configApi.writeGeneratedConfig(cwd, config);
  mocks.account.mockResolvedValue(account);
  mocks.token.mockResolvedValue('token');
  mocks.identity.mockResolvedValue(identity);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
});

describe('agent identity update', () => {
  it('renames only the identity and its local record, returning distinct IDs in JSON', async () => {
    const { runAgentIdentityUpdate } = await import('../src/commands/agent/identity/update.js');
    writeFileSync(join(cwd, '.env'), 'CLIENT_SECRET=unchanged\n');
    mocks.interactive.mockReturnValue(true);
    const output = await runAgentIdentityUpdate(undefined, {
      identityName: '  New name  ', json: true,
    }, account, cwd);
    expect(mocks.identity).toHaveBeenCalledWith('token', identity.id);
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith('token', identity.id, { displayName: 'New name' });
    expect(output).toMatchObject({
      agentIdentityObjectId: identity.id, agentIdentityApplicationId: identity.appId, identityName: 'New name',
    });
    expect(configApi.readGeneratedConfig(cwd)).toEqual({
      ...config, agentIdentities: [{ ...config.agentIdentities![0], agentIdentityName: 'New name' }],
    });
    expect(readFileSync(join(cwd, '.env'), 'utf8')).toBe('CLIENT_SECRET=unchanged\n');
    expect(mocks.json).toHaveBeenCalledWith(output);
    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.input).not.toHaveBeenCalled();
  });

  it('resolves an identity recorded only by AU creation and saves its own name separately', async () => {
    const { runAgentIdentityUpdate } = await import('../src/commands/agent/identity/update.js');
    configApi.writeGeneratedConfig(cwd, { ...config, agentIdentities: [], agentBots: [] });
    await runAgentIdentityUpdate(undefined, { identityName: 'Identity name' }, account, cwd);
    expect(configApi.readGeneratedConfig(cwd)).toMatchObject({
      agentUsers: config.agentUsers,
      agentIdentities: [{
        agentIdentityObjectId: identity.id, agentIdentityApplicationId: identity.appId, agentIdentityName: 'Identity name',
      }],
    });
  });

  it('updates an explicit identity from any folder without changing unrelated local config', async () => {
    const { runAgentIdentityUpdate } = await import('../src/commands/agent/identity/update.js');
    const other = { ...identity, id: 'other-identity', agentIdentityBlueprintId: 'other-blueprint' };
    mocks.identity.mockResolvedValue(other);
    await runAgentIdentityUpdate(other.id, { identityName: 'New' }, account, cwd);
    expect(mocks.update).toHaveBeenCalledWith('token', other.id, { displayName: 'New' });
    expect(configApi.readGeneratedConfig(cwd)).toEqual(config);
    rmSync(configApi.getGeneratedConfigPath(cwd));
    await runAgentIdentityUpdate(other.id, { identityName: 'New' }, account, cwd);
    expect(mocks.update).toHaveBeenCalledTimes(2);
  });

  it('rejects ambiguous local identities and missing or blank names before remote operations', async () => {
    const { runAgentIdentityUpdate } = await import('../src/commands/agent/identity/update.js');
    configApi.writeGeneratedConfig(cwd, {
      ...config, agentIdentities: [
        ...config.agentIdentities!, { agentIdentityObjectId: 'other', agentIdentityName: 'Other' },
      ],
    });
    await expect(runAgentIdentityUpdate(undefined, { identityName: 'New' }, account, cwd))
      .rejects.toMatchObject({ code: 'VALIDATION_MISSING' });
    for (const identityName of [undefined, '', '   ']) {
      await expect(runAgentIdentityUpdate(identity.id, { identityName, json: true }, account, cwd))
        .rejects.toMatchObject({ code: 'AGENT_NAME_REQUIRED' });
    }
    expect(mocks.token).not.toHaveBeenCalled();
    expect(mocks.input).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('prompts once for a name interactively, using the live name as the default', async () => {
    const { runAgentIdentityUpdate } = await import('../src/commands/agent/identity/update.js');
    mocks.interactive.mockReturnValue(true);
    mocks.input.mockResolvedValue('  New name  ');
    await runAgentIdentityUpdate(identity.id, {}, account, cwd);
    expect(mocks.input).toHaveBeenCalledWith(expect.objectContaining({
      message: 'New identity name:', default: 'Old name',
    }));
    expect(mocks.update).toHaveBeenCalledWith('token', identity.id, { displayName: 'New name' });
  });

  it('preserves local records on a Graph failure and reports a typed error', async () => {
    const { runAgentIdentityUpdate } = await import('../src/commands/agent/identity/update.js');
    mocks.update.mockRejectedValue(new Error('Forbidden'));
    await expect(runAgentIdentityUpdate(identity.id, { identityName: 'New' }, account, cwd))
      .rejects.toMatchObject({ code: 'AGENT_IDENTITY_UPDATE_FAILED', message: expect.stringContaining('Forbidden') });
    expect(configApi.readGeneratedConfig(cwd)).toEqual(config);
  });

  it('does not PATCH a missing or non-agent identity', async () => {
    const { runAgentIdentityUpdate } = await import('../src/commands/agent/identity/update.js');
    mocks.identity.mockRejectedValue(new Error('Not an agent identity'));
    await expect(runAgentIdentityUpdate(identity.id, { identityName: 'New' }, account, cwd))
      .rejects.toMatchObject({ code: 'AGENT_IDENTITY_UPDATE_FAILED' });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('explains that the remote rename succeeded if saving the local record fails', async () => {
    const { runAgentIdentityUpdate } = await import('../src/commands/agent/identity/update.js');
    vi.spyOn(configApi, 'saveAgentIdentity').mockImplementationOnce(() => { throw new Error('Disk full'); });
    await expect(runAgentIdentityUpdate(identity.id, { identityName: 'New' }, account, cwd))
      .rejects.toMatchObject({
        code: 'AGENT_CONFIG_WRITE_FAILED', message: expect.stringMatching(/renamed.*Disk full/),
      });
    expect(mocks.update).toHaveBeenCalledOnce();
  });
});
