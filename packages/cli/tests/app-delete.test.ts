import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readGeneratedConfig, writeGeneratedConfig, type AgentGeneratedConfig } from '../src/apps/agent-config.js';
import { CliError } from '../src/utils/errors.js';
import type { AppDeleteOptions } from '../src/commands/app/delete.js';
import type { AppBotDeleteOutput, PreparedAppBotDelete } from '../src/commands/app/delete-bot.js';

const mocks = vi.hoisted(() => ({
  account: vi.fn(), token: vi.fn(), fetchApp: vi.fn(), deleteApp: vi.fn(),
  pick: vi.fn(), confirm: vi.fn(), json: vi.fn(), info: vi.fn(),
  prepareBot: vi.fn(), executeBot: vi.fn(), interactive: vi.fn(), autoConfirm: vi.fn(), cleanupConfirm: vi.fn(),
}));
vi.mock('@inquirer/prompts', () => ({ confirm: mocks.cleanupConfirm }));
vi.mock('../src/commands/app/delete-bot.js', () => ({
  prepareAppBotDelete: mocks.prepareBot, executeAppBotDelete: mocks.executeBot,
  describeAppBotDelete: () => 'Azure Bot support; identity kept.',
  appBotDeleteOutput: (teamsAppId: string, plan: PreparedAppBotDelete, dryRun: boolean): AppBotDeleteOutput => ({
    teamsAppId, ...plan.target, dryRun,
  }),
  logKeptAgentIdentity: vi.fn(),
}));
vi.mock('../src/auth/index.js', () => ({
  getAccount: mocks.account, getTokenSilent: mocks.token, teamsDevPortalScopes: ['tdp'],
}));
vi.mock('../src/apps/api.js', () => ({
  fetchAppDetailsV2: mocks.fetchApp, deleteApp: mocks.deleteApp,
}));
vi.mock('../src/utils/app-picker.js', () => ({ pickApp: mocks.pick }));
vi.mock('../src/utils/interactive.js', () => ({
  confirmAction: mocks.confirm, isInteractive: mocks.interactive, isAutoConfirm: mocks.autoConfirm,
}));
vi.mock('../src/utils/json-output.js', () => ({ outputJson: mocks.json }));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: mocks.info, warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));
vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({
    start: vi.fn().mockReturnThis(), success: vi.fn(), error: vi.fn(),
  }),
}));

const appId = '44444444-4444-4444-8444-444444444444';
const manifestId = '55555555-5555-4555-8555-555555555555';
const config: AgentGeneratedConfig = {
  agentBlueprintId: 'blueprint', agentBlueprintObjectId: 'object',
  agentBlueprintServicePrincipalObjectId: 'principal', agentBlueprintName: 'Support',
  completedAt: '2026-12-17',
  agentIdentities: [{ agentIdentityObjectId: 'identity', agentIdentityApplicationId: 'client', agentIdentityName: 'Support' }],
  agentUsers: [{
    agentIdentityObjectId: 'identity', agenticUserId: 'user', agenticUserName: 'Support', userPrincipalName: 'support@example.com',
  }],
  agentBots: [
    {
      agentIdentityObjectId: 'identity', agentIdentityApplicationId: 'client', manifestId, teamsAppId: appId,
      name: 'Support', endpoint: 'https://example.com/api/messages', stage: 'complete',
      azure: { subscription: 'subscription', resourceGroup: 'group', region: 'global', tenantId: 'tenant' },
    },
    {
      agentIdentityObjectId: 'other-identity', agentIdentityApplicationId: 'other-client', manifestId: 'other-manifest', teamsAppId: 'other-app',
      name: 'Other', endpoint: 'https://example.com/api/messages', stage: 'complete',
      azure: { subscription: 'subscription', resourceGroup: 'group', region: 'global', tenantId: 'tenant' },
    },
  ],
};
let cwd: string;

beforeEach(() => {
  vi.resetAllMocks();
  cwd = mkdtempSync(join(tmpdir(), 'teams-app-delete-'));
  writeGeneratedConfig(cwd, config);
  mocks.account.mockResolvedValue({ tenantId: 'tenant' });
  mocks.token.mockResolvedValue('token');
  mocks.fetchApp.mockResolvedValue({ teamsAppId: appId, appId: manifestId, shortName: 'Support', bots: [{ botId: 'client' }] });
  mocks.pick.mockResolvedValue({ app: { teamsAppId: appId }, token: 'picked-token' });
  mocks.confirm.mockResolvedValue(true);
  mocks.prepareBot.mockResolvedValue({ target: { botId: 'client', botLocation: 'azure' } });
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe('app delete', () => {
  it('uses shared bot cleanup before deleting the portal app only with explicit opt-in', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    const options: AppDeleteOptions = { json: true, deleteBot: true, deleteEntraApp: true, subscription: 'sub', resourceGroup: 'group' };
    const output = await runAppDelete(appId, options, cwd);
    expect(mocks.prepareBot).toHaveBeenCalledWith(
      expect.objectContaining({ teamsAppId: appId }), 'token', 'tenant', { ...options, botId: 'client' }
    );
    expect(mocks.executeBot).toHaveBeenCalledOnce();
    expect(mocks.executeBot.mock.invocationCallOrder[0]).toBeLessThan(mocks.deleteApp.mock.invocationCallOrder[0]!);
    expect(output).toHaveProperty('bots', [expect.objectContaining({ botId: 'client' })]);
    expect(mocks.json).toHaveBeenCalledExactlyOnceWith(output);
  });

  it('preflights all distinct bots before deleting any and includes every bot in JSON', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.fetchApp.mockResolvedValue({
      teamsAppId: appId, appId: manifestId, shortName: 'Support',
      bots: [{ botId: 'client' }, { botId: 'other-client' }, { botId: 'CLIENT' }],
    });
    const plans: PreparedAppBotDelete[] = [
      { target: { botId: 'client', botLocation: 'tm' }, token: 'token' },
      { target: { botId: 'other-client', botLocation: 'tm' }, token: 'token' },
    ];
    mocks.prepareBot.mockResolvedValueOnce(plans[0]).mockResolvedValueOnce(plans[1]);
    const output = await runAppDelete(appId, { deleteBot: true, json: true }, cwd);
    expect(mocks.prepareBot).toHaveBeenCalledTimes(2);
    expect(mocks.prepareBot).toHaveBeenNthCalledWith(
      2, expect.anything(), 'token', 'tenant', { deleteBot: true, json: true, botId: 'other-client', deleteEntraApp: false }
    );
    expect(mocks.prepareBot.mock.invocationCallOrder[1]).toBeLessThan(mocks.executeBot.mock.invocationCallOrder[0]!);
    expect(mocks.executeBot).toHaveBeenCalledTimes(2);
    expect(mocks.executeBot).toHaveBeenNthCalledWith(1, plans[0], cwd, true);
    expect(mocks.executeBot).toHaveBeenNthCalledWith(2, plans[1], cwd, true);
    expect(mocks.executeBot.mock.invocationCallOrder[1]).toBeLessThan(mocks.deleteApp.mock.invocationCallOrder[0]!);
    expect(output?.bots).toEqual([
      { teamsAppId: appId, botId: 'client', botLocation: 'tm', dryRun: false },
      { teamsAppId: appId, botId: 'other-client', botLocation: 'tm', dryRun: false },
    ]);
  });

  it('does not delete any resource if a later bot fails preflight', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.fetchApp.mockResolvedValue({
      teamsAppId: appId, appId: manifestId, shortName: 'Support',
      bots: [{ botId: 'client' }, { botId: 'other-client' }],
    });
    mocks.prepareBot.mockResolvedValueOnce({ target: { botId: 'client', botLocation: 'tm' } })
      .mockRejectedValueOnce(new Error('Other bot forbidden'));
    await expect(runAppDelete(appId, { deleteBot: true, json: true }, cwd)).rejects.toThrow('Other bot forbidden');
    expect(mocks.executeBot).not.toHaveBeenCalled();
    expect(mocks.deleteApp).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toEqual(config);
  });

  it('reports earlier bot deletions and keeps the app if a later bot deletion fails', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.fetchApp.mockResolvedValue({
      teamsAppId: appId, appId: manifestId, shortName: 'Support',
      bots: [{ botId: 'client' }, { botId: 'other-client' }],
    });
    mocks.executeBot.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Other bot forbidden'));
    await expect(runAppDelete(appId, { deleteBot: true, json: true }, cwd)).rejects.toMatchObject({
      message: expect.stringMatching(/client.*Other bot forbidden/),
    });
    expect(mocks.deleteApp).not.toHaveBeenCalled();
    expect(mocks.json).not.toHaveBeenCalled();
  });

  it('previews all bots without executing cleanup', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.fetchApp.mockResolvedValue({
      teamsAppId: appId, appId: manifestId, shortName: 'Support',
      bots: [{ botId: 'client' }, { botId: 'other-client' }],
    });
    const output = await runAppDelete(appId, { deleteBot: true, dryRun: true, json: true }, cwd);
    expect(mocks.prepareBot).toHaveBeenCalledTimes(2);
    expect(output?.bots).toHaveLength(2);
    expect(output?.bots?.every((bot) => bot.dryRun)).toBe(true);
    expect(mocks.executeBot).not.toHaveBeenCalled();
    expect(mocks.deleteApp).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it('deletes an app with no bots when bot cleanup is requested', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.fetchApp.mockResolvedValue({ teamsAppId: appId, appId: manifestId, shortName: 'Support' });
    const output = await runAppDelete(appId, { deleteBot: true, json: true }, cwd);
    expect(mocks.prepareBot).not.toHaveBeenCalled();
    expect(mocks.executeBot).not.toHaveBeenCalled();
    expect(mocks.deleteApp).toHaveBeenCalledExactlyOnceWith('token', appId);
    expect(output?.bots).toEqual([]);
  });

  it('does not delete the app when bot preflight or cleanup fails', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    const options: AppDeleteOptions = { json: true, deleteBot: true };
    mocks.prepareBot.mockRejectedValueOnce(new Error('Wrong bot'));
    await expect(runAppDelete(appId, options, cwd)).rejects.toThrow('Wrong bot');
    expect(mocks.deleteApp).not.toHaveBeenCalled();
    mocks.executeBot.mockRejectedValueOnce(new Error('Bot cleanup failed'));
    await expect(runAppDelete(appId, options, cwd)).rejects.toThrow('Bot cleanup failed');
    expect(mocks.deleteApp).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toEqual(config);
  });

  it('reports completed bot cleanup if the final portal deletion fails', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    const options: AppDeleteOptions = { json: true, deleteBot: true };
    mocks.deleteApp.mockRejectedValueOnce(new CliError('API_ERROR', 'Portal forbidden'));
    await expect(runAppDelete(appId, options, cwd)).rejects.toMatchObject({
      code: 'API_ERROR',
      message: expect.stringMatching(/bot cleanup.*completed.*Portal forbidden/i),
      suggestion: `Retry \`teams app delete ${appId}\` without --delete-bot or --delete-entra-app to finish Portal app deletion.`,
    });
    expect(mocks.executeBot).toHaveBeenCalledOnce();
    expect(mocks.json).not.toHaveBeenCalled();
  });

  it('requires bot opt-in for Entra cleanup instead of silently ignoring the flag', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    const options: AppDeleteOptions = { json: true, deleteEntraApp: true };
    await expect(runAppDelete(appId, options, cwd)).rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    expect(mocks.deleteApp).not.toHaveBeenCalled();
  });

  it('allows the bot preflight to offer identity cleanup in interactive mode', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.interactive.mockReturnValue(true);
    await runAppDelete(appId, { deleteBot: true }, cwd);
    expect(mocks.prepareBot).toHaveBeenCalledWith(
      expect.anything(), 'token', 'tenant',
      { deleteBot: true, botId: 'client', deleteEntraApp: undefined }
    );
  });

  it('offers bot cleanup interactively and includes accepted cleanup in the final confirmation and output', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.interactive.mockReturnValue(true);
    mocks.cleanupConfirm.mockResolvedValue(true);
    const output = await runAppDelete(appId, {}, cwd);
    expect(mocks.cleanupConfirm).toHaveBeenCalledExactlyOnceWith({
      message: expect.stringMatching(/also delete.*bot registration.*other apps/i),
      default: false,
    });
    expect(mocks.prepareBot).toHaveBeenCalledWith(
      expect.anything(), 'token', 'tenant', { botId: 'client', deleteEntraApp: undefined }
    );
    expect(mocks.confirm).toHaveBeenCalledWith(expect.stringMatching(/also delete all 1 bot/i), false);
    expect(mocks.executeBot).toHaveBeenCalledOnce();
    expect(mocks.executeBot.mock.invocationCallOrder[0]).toBeLessThan(mocks.deleteApp.mock.invocationCallOrder[0]!);
    expect(output?.bots).toEqual([expect.objectContaining({ botId: 'client' })]);
  });

  it('keeps bots when interactive cleanup is declined', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.interactive.mockReturnValue(true);
    mocks.cleanupConfirm.mockResolvedValue(false);
    const output = await runAppDelete(appId, {}, cwd);
    expect(mocks.cleanupConfirm).toHaveBeenCalledOnce();
    expect(mocks.prepareBot).not.toHaveBeenCalled();
    expect(mocks.executeBot).not.toHaveBeenCalled();
    expect(mocks.deleteApp).toHaveBeenCalledExactlyOnceWith('token', appId);
    expect(output).not.toHaveProperty('bots');
  });

  it.each([
    { options: {}, interactive: false, autoConfirm: false },
    { options: {}, interactive: true, autoConfirm: true },
    { options: { json: true }, interactive: true, autoConfirm: false },
    { options: { dryRun: true }, interactive: true, autoConfirm: false },
    { options: { deleteBot: false }, interactive: true, autoConfirm: false },
  ])('does not offer or infer cleanup outside an interactive opt-in (%j)', async ({ options, interactive, autoConfirm }) => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.interactive.mockReturnValue(interactive);
    mocks.autoConfirm.mockReturnValue(autoConfirm);
    mocks.cleanupConfirm.mockResolvedValue(true);
    await runAppDelete(appId, options, cwd);
    expect(mocks.cleanupConfirm).not.toHaveBeenCalled();
    expect(mocks.prepareBot).not.toHaveBeenCalled();
    expect(mocks.executeBot).not.toHaveBeenCalled();
  });

  it('deletes only the portal app and marks its local record without changing bots, identities or users', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    const output = await runAppDelete(appId, { json: true }, cwd);
    expect(mocks.fetchApp).toHaveBeenCalledWith('token', appId, { force: true });
    expect(mocks.deleteApp).toHaveBeenCalledExactlyOnceWith('token', appId);
    expect(output).toEqual({ teamsAppId: appId, appId: manifestId, name: 'Support', dryRun: false });
    expect(mocks.json).toHaveBeenCalledWith(output);
    expect(mocks.info).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toEqual({
      ...config, agentBots: [{ ...config.agentBots![0], appDeleted: true }, config.agentBots![1]],
    });
  });

  it('previews without a delete, confirmation, or local config change', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    const output = await runAppDelete(appId, { dryRun: true, json: true }, cwd);
    expect(output).toMatchObject({ teamsAppId: appId, dryRun: true });
    expect(mocks.deleteApp).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toEqual(config);
  });

  it('describes the exact scope and does nothing if confirmation is declined', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.confirm.mockResolvedValue(false);
    await runAppDelete(appId, {}, cwd);
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.stringMatching(/Support.*44444444.*Developer Portal.*bots.*identit.*kept.*uninstall/i), false
    );
    expect(mocks.deleteApp).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toEqual(config);
  });

  it('uses the picker only when an ID is omitted outside JSON mode', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    await expect(runAppDelete(undefined, { json: true }, cwd))
      .rejects.toMatchObject({ code: 'VALIDATION_MISSING' });
    await expect(runAppDelete('   ', {}, cwd)).rejects.toMatchObject({ code: 'VALIDATION_MISSING' });
    expect(mocks.pick).not.toHaveBeenCalled();
    await runAppDelete(undefined, {}, cwd);
    expect(mocks.pick).toHaveBeenCalledOnce();
    expect(mocks.deleteApp).toHaveBeenCalledWith('picked-token', appId);
    expect(mocks.info).toHaveBeenCalledWith(expect.stringMatching(/not uninstall/i));
  });

  it('requires login and a TDP token before looking up or deleting the app', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.account.mockResolvedValueOnce(null);
    await expect(runAppDelete(appId, { json: true }, cwd)).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    mocks.token.mockResolvedValueOnce(null);
    await expect(runAppDelete(appId, { json: true }, cwd)).rejects.toMatchObject({ code: 'AUTH_TOKEN_FAILED' });
    expect(mocks.fetchApp).not.toHaveBeenCalled();
    expect(mocks.deleteApp).not.toHaveBeenCalled();
  });

  it('does not delete on lookup failure, and preserves local records if remote deletion fails', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    mocks.fetchApp.mockRejectedValueOnce(new CliError('NOT_FOUND_APP', 'App not found'));
    await expect(runAppDelete(appId, { json: true }, cwd)).rejects.toMatchObject({ code: 'NOT_FOUND_APP' });
    expect(mocks.deleteApp).not.toHaveBeenCalled();
    mocks.deleteApp.mockRejectedValueOnce(new CliError('API_ERROR', 'Forbidden'));
    await expect(runAppDelete(appId, { json: true }, cwd)).rejects.toThrow('Forbidden');
    expect(readGeneratedConfig(cwd)).toEqual(config);
    expect(mocks.json).not.toHaveBeenCalled();
  });

  it('rejects corrupt config before any remote call', async () => {
    const { runAppDelete } = await import('../src/commands/app/delete.js');
    writeFileSync(join(cwd, 'agent.generated.config.json'), '{broken');
    await expect(runAppDelete(appId, { json: true }, cwd)).rejects.toMatchObject({ code: 'AGENT_CONFIG_NOT_FOUND' });
    expect(mocks.fetchApp).not.toHaveBeenCalled();
    expect(mocks.deleteApp).not.toHaveBeenCalled();
  });
});
