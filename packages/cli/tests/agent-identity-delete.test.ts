import type { AccountInfo } from '@azure/msal-node';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readGeneratedConfig, writeGeneratedConfig, type AgentGeneratedConfig } from '../src/apps/agent-config.js';

const mocks = vi.hoisted(() => ({
  findIdentity: vi.fn(),
  findUsers: vi.fn(),
  lookupUser: vi.fn(),
  deleteUser: vi.fn(),
  deletePrincipal: vi.fn(),
  token: vi.fn(),
  confirm: vi.fn(),
  json: vi.fn(),
  info: vi.fn(),
  account: vi.fn(),
  interactive: vi.fn(),
  autoConfirm: vi.fn(),
  cleanupConfirm: vi.fn(),
  resolveBot: vi.fn(),
  deleteBot: vi.fn(),
}));
vi.mock('@inquirer/prompts', () => ({ confirm: mocks.cleanupConfirm }));
vi.mock('../src/apps/bot-delete.js', () => ({
  resolveAzureBotDeleteTarget: mocks.resolveBot,
  deleteBotRegistration: mocks.deleteBot,
}));
vi.mock('../src/apps/graph.js', () => ({
  findAgentIdentity: mocks.findIdentity,
  findAgenticUsersForIdentity: mocks.findUsers,
  getAgenticUserByIdOrUpn: mocks.lookupUser,
  deleteUser: mocks.deleteUser,
  deleteServicePrincipal: mocks.deletePrincipal,
}));
vi.mock('../src/utils/az.js', () => ({ getAzAccessToken: mocks.token }));
vi.mock('../src/utils/interactive.js', () => ({
  confirmAction: mocks.confirm, isInteractive: mocks.interactive, isAutoConfirm: mocks.autoConfirm,
}));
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
const identityId = '22222222-2222-4222-8222-222222222222';
const config: AgentGeneratedConfig = {
  agentBlueprintId: 'blueprint', agentBlueprintObjectId: 'blueprint-object',
  agentBlueprintServicePrincipalObjectId: 'blueprint-principal',
  agentBlueprintName: 'Support', completedAt: '2026-12-08T00:00:00Z',
  agentIdentities: [{ agentIdentityObjectId: identityId, agentIdentityName: 'Support' }],
  agentUsers: [
    { agentIdentityObjectId: identityId, agenticUserId: 'user-1', agenticUserName: 'One', userPrincipalName: 'one@example.com' },
    { agentIdentityObjectId: 'other-identity', agenticUserId: 'other-user', agenticUserName: 'Other', userPrincipalName: 'other@example.com' },
  ],
  agentBots: [{
    agentIdentityObjectId: identityId, agentIdentityApplicationId: 'client', manifestId: 'manifest',
    name: 'Support', endpoint: 'https://example.com/api/messages', stage: 'complete',
    azure: { subscription: 'subscription', resourceGroup: 'group', region: 'global', tenantId: 'tenant' },
  }],
};
let cwd: string;

beforeEach(() => {
  vi.resetAllMocks();
  cwd = mkdtempSync(join(tmpdir(), 'teams-identity-delete-'));
  writeGeneratedConfig(cwd, config);
  mocks.account.mockResolvedValue(account);
  mocks.token.mockResolvedValue('token');
  mocks.confirm.mockResolvedValue(true);
  mocks.findIdentity.mockResolvedValue({ id: identityId, appId: 'client' });
  mocks.findUsers.mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }]);
  mocks.resolveBot.mockResolvedValue({
    botId: 'client', botLocation: 'azure', azureName: 'client',
    subscription: 'subscription', resourceGroup: 'group',
  });
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe('agent identity delete', () => {
  it('deletes every live associated user before the identity, preserving Blueprint and bot cleanup records', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    const output = await runAgentIdentityDelete(identityId, { json: true }, account, cwd);
    expect(mocks.findUsers).toHaveBeenCalledWith('token', identityId);
    expect(mocks.deleteUser.mock.calls).toEqual([['token', 'user-1'], ['token', 'user-2']]);
    expect(mocks.deleteUser.mock.invocationCallOrder[1]).toBeLessThan(mocks.deletePrincipal.mock.invocationCallOrder[0]!);
    expect(mocks.deletePrincipal).toHaveBeenCalledWith('token', identityId);
    expect(output).toEqual({
      agentIdentityObjectId: identityId, agenticUserIds: ['user-1', 'user-2'],
      dryRun: false, needsBotCleanup: true,
    });
    expect(readGeneratedConfig(cwd)).toMatchObject({
      agentBlueprintId: 'blueprint', agentIdentities: [], agentUsers: [config.agentUsers![1]],
      agentBots: config.agentBots,
    });
    expect(mocks.info).not.toHaveBeenCalled();
  });

  it('resolves an identity created by user create from local config, and previews live users without mutation', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    writeGeneratedConfig(cwd, {
      ...config, agentIdentities: [], agentUsers: [config.agentUsers![0]],
    });
    const before = readGeneratedConfig(cwd);
    const output = await runAgentIdentityDelete(undefined, { dryRun: true, json: true }, account, cwd);
    expect(output).toMatchObject({ agentIdentityObjectId: identityId, agenticUserIds: ['user-1', 'user-2'], dryRun: true });
    expect(mocks.deleteUser).not.toHaveBeenCalled();
    expect(mocks.deletePrincipal).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toEqual(before);
  });

  it('retains config and identity on partial user deletion failure, then allows a retry', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    mocks.deleteUser.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(runAgentIdentityDelete(identityId, { json: true }, account, cwd))
      .rejects.toMatchObject({ code: 'AGENT_IDENTITY_DELETE_FAILED', message: expect.stringContaining('Forbidden') });
    expect(mocks.deletePrincipal).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toEqual(config);
    mocks.findUsers.mockResolvedValue([]);
    await runAgentIdentityDelete(identityId, { json: true }, account, cwd);
    expect(mocks.deletePrincipal).toHaveBeenCalledWith('token', identityId);
    expect(readGeneratedConfig(cwd).agentIdentities).toEqual([]);
  });

  it('fails closed when the target is not an agent identity or users cannot be enumerated', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    mocks.findIdentity.mockRejectedValueOnce(new Error('Not an agent identity'));
    await expect(runAgentIdentityDelete(identityId, {}, account, cwd)).rejects.toThrow('Not an agent identity');
    expect(mocks.findUsers).not.toHaveBeenCalled();
    mocks.findUsers.mockRejectedValueOnce(new Error('Cannot list users'));
    await expect(runAgentIdentityDelete(identityId, {}, account, cwd)).rejects.toThrow('Cannot list users');
    expect(mocks.deleteUser).not.toHaveBeenCalled();
    expect(mocks.deletePrincipal).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toEqual(config);
  });

  it('cleans up stranded users and local records if the identity was already deleted', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    mocks.findIdentity.mockResolvedValue(undefined);
    await runAgentIdentityDelete(identityId, {}, account, cwd);
    expect(mocks.deleteUser).toHaveBeenCalledTimes(2);
    expect(mocks.deletePrincipal).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd).agentUsers).toEqual([config.agentUsers![1]]);
  });

  it('requires an explicit ID when several identities are recorded', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    await expect(runAgentIdentityDelete(undefined, { json: true }, account, cwd))
      .rejects.toMatchObject({ code: 'VALIDATION_MISSING' });
    expect(mocks.token).not.toHaveBeenCalled();
  });

  it('checks cached user object IDs live when the eventually-consistent listing misses them', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    mocks.findUsers.mockResolvedValue([]);
    mocks.lookupUser.mockResolvedValue({ id: 'user-1', identityParentId: identityId });
    const output = await runAgentIdentityDelete(identityId, { json: true }, account, cwd);
    expect(mocks.lookupUser).toHaveBeenCalledExactlyOnceWith('token', 'user-1');
    expect(mocks.deleteUser).toHaveBeenCalledWith('token', 'user-1');
    expect(output.agenticUserIds).toEqual(['user-1']);
  });

  it('does not delete a cached user whose live parent is a different identity', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    mocks.findUsers.mockResolvedValue([]);
    mocks.lookupUser.mockResolvedValue({ id: 'user-1', identityParentId: 'other-identity' });
    await runAgentIdentityDelete(identityId, { json: true }, account, cwd);
    expect(mocks.lookupUser).toHaveBeenCalledWith('token', 'user-1');
    expect(mocks.deleteUser).not.toHaveBeenCalled();
  });

  it('retains recovery records when deleting the service principal fails', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    mocks.deletePrincipal.mockRejectedValueOnce(new Error('Cannot delete identity'));
    await expect(runAgentIdentityDelete(identityId, { json: true }, account, cwd))
      .rejects.toMatchObject({ code: 'AGENT_IDENTITY_DELETE_FAILED' });
    expect(readGeneratedConfig(cwd)).toEqual(config);
  });

  it('warns about deleting all associated users and bots, and performs no deletion when declined', async () => {
    const { agentIdentityDeleteCommand } = await import('../src/commands/agent/identity/delete.js');
    mocks.confirm.mockResolvedValue(false);
    await agentIdentityDeleteCommand.parseAsync([identityId], { from: 'user' });
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.stringMatching(/associated agentic users.*bots/i), false
    );
    expect(mocks.deleteUser).not.toHaveBeenCalled();
    expect(mocks.token).not.toHaveBeenCalled();
  });

  it('never offers or performs bot deletion, even interactively', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    mocks.interactive.mockReturnValue(true);
    mocks.cleanupConfirm.mockResolvedValue(true);
    const output = await runAgentIdentityDelete(identityId, {}, account, cwd);
    expect(mocks.cleanupConfirm).not.toHaveBeenCalled();
    expect(mocks.resolveBot).not.toHaveBeenCalled();
    expect(mocks.deleteBot).not.toHaveBeenCalled();
    expect(output).toMatchObject({ needsBotCleanup: true });
    expect(readGeneratedConfig(cwd).agentBots).toEqual(config.agentBots);
  });

  it('keeps the bot when optional cleanup is declined or --yes is used alone', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    mocks.interactive.mockReturnValue(true);
    mocks.cleanupConfirm.mockResolvedValue(false);
    await runAgentIdentityDelete(identityId, {}, account, cwd);
    expect(mocks.deleteBot).not.toHaveBeenCalled();
    writeGeneratedConfig(cwd, config);
    mocks.cleanupConfirm.mockClear();
    mocks.autoConfirm.mockReturnValue(true);
    await runAgentIdentityDelete(identityId, {}, account, cwd);
    expect(mocks.cleanupConfirm).not.toHaveBeenCalled();
    expect(mocks.deleteBot).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd).agentBots).toEqual(config.agentBots);
  });

  it('does not expose bot deletion flags on identity deletion', async () => {
    const { agentIdentityDeleteCommand } = await import('../src/commands/agent/identity/delete.js');
    expect(agentIdentityDeleteCommand.options.map((option) => option.long)).not.toContain('--delete-bot');
    expect(agentIdentityDeleteCommand.options.map((option) => option.long)).not.toContain('--no-delete-bot');
  });

  it('does not request Teams app cleanup when its deletion has already been recorded', async () => {
    const { runAgentIdentityDelete } = await import('../src/commands/agent/identity/delete.js');
    writeGeneratedConfig(cwd, {
      ...config, agentBots: config.agentBots!.map((bot) => ({ ...bot, botDeleted: true, appDeleted: true })),
    });
    const output = await runAgentIdentityDelete(identityId, { json: true }, account, cwd);
    expect(output).not.toHaveProperty('needsAppCleanup');
    expect(output).not.toHaveProperty('needsBotCleanup');
  });
});
