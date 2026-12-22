import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readGeneratedConfig, writeGeneratedConfig, type AgentBotRecord } from '../src/apps/agent-config.js';
import type { AppDetails } from '../src/apps/types.js';
import { deleteBotRegistration, resolveAzureBotDeleteTarget } from '../src/apps/bot-delete.js';
import { executeAppBotDelete, prepareAppBotDelete } from '../src/commands/app/delete-bot.js';

const mocks = vi.hoisted(() => ({
  az: vi.fn(), tenant: vi.fn(), deleteManaged: vi.fn(), location: vi.fn(),
  graphToken: vi.fn(), findEntra: vi.fn(), deleteApplication: vi.fn(), confirm: vi.fn(),
}));
vi.mock('@inquirer/prompts', () => ({ confirm: mocks.confirm }));
vi.mock('../src/utils/az.js', () => ({
  runAz: mocks.az, ensureAz: vi.fn(), getAzAccessToken: mocks.graphToken,
}));
vi.mock('../src/apps/graph.js', () => ({
  findBotEntraIdentity: mocks.findEntra, deleteApplication: mocks.deleteApplication,
}));
vi.mock('../src/utils/az-prompts.js', () => ({
  ensureTenantMatch: mocks.tenant,
  resolveSubscription: vi.fn().mockResolvedValue('subscription'),
  resolveResourceGroup: vi.fn().mockResolvedValue('group'),
}));
vi.mock('../src/apps/tdp.js', () => ({ deleteBot: mocks.deleteManaged }));
vi.mock('../src/apps/bot-location.js', () => ({ getBotLocation: mocks.location }));
vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({
    start: vi.fn().mockReturnThis(), success: vi.fn(), error: vi.fn(),
  }),
}));

const botId = '33333333-3333-4333-8333-333333333333';
const azureOptions = { subscription: 'subscription', resourceGroup: 'group', azureName: 'friendly-bot' };
const app: AppDetails = {
  teamsAppId: 'app', appId: 'manifest', shortName: 'Support', bots: [{ botId }],
  longName: '', shortDescription: '', longDescription: '', version: '1.0.0', manifestVersion: '1.25',
  developerName: '', websiteUrl: '', privacyUrl: '', termsOfUseUrl: '',
  webApplicationInfoId: '', mpnId: '', accentColor: '#ffffff',
};
let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'teams-bot-cleanup-'));
  vi.clearAllMocks();
  mocks.location.mockResolvedValue('azure');
  mocks.graphToken.mockResolvedValue('graph-token');
  mocks.findEntra.mockResolvedValue({
    kind: 'application', objectId: 'app-object', applicationId: botId, displayName: 'Support identity',
  });
  mocks.deleteApplication.mockResolvedValue(undefined);
  mocks.az.mockImplementation(async (args: string[]) => {
    if (args[0] === 'account') return { tenantId: 'tenant' };
    if (args[0] === 'resource' && args[1] === 'list') return [{ name: 'friendly-bot' }];
    if (args[0] === 'resource' && args[1] === 'show') return { properties: { msaAppId: botId } };
    return undefined;
  });
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe('shared bot deletion', () => {
  it('checks tenant and live Microsoft App ID before deleting the exact Azure resource', async () => {
    const target = await resolveAzureBotDeleteTarget(botId, azureOptions, 'tenant');
    await deleteBotRegistration(target);
    expect(mocks.tenant).toHaveBeenCalledWith('tenant');
    expect(mocks.az).toHaveBeenCalledWith(['account', 'show', '--subscription', 'subscription']);
    expect(mocks.az).toHaveBeenLastCalledWith([
      'bot', 'delete', '--name', 'friendly-bot', '--resource-group', 'group', '--subscription', 'subscription',
    ]);
    expect(mocks.deleteManaged).not.toHaveBeenCalled();
  });

  it('refuses a named Azure resource with a different Microsoft App ID', async () => {
    mocks.az.mockResolvedValueOnce({ tenantId: 'tenant' }).mockResolvedValueOnce([
      { name: 'friendly-bot' },
    ]).mockResolvedValueOnce({ properties: { msaAppId: 'different-client' } });
    await expect(resolveAzureBotDeleteTarget(botId, azureOptions, 'tenant'))
      .rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    expect(mocks.az.mock.calls.some(([args]) => args.includes('delete'))).toBe(false);
  });

  it('refuses cross-tenant subscriptions and ambiguous Azure registrations', async () => {
    mocks.az.mockResolvedValueOnce({ tenantId: 'other-tenant' });
    await expect(resolveAzureBotDeleteTarget(botId, azureOptions, 'tenant'))
      .rejects.toMatchObject({ code: 'TENANT_MISMATCH' });
    mocks.az.mockResolvedValueOnce({ tenantId: 'tenant' }).mockResolvedValueOnce([
      { name: 'first' }, { name: 'second' },
    ]).mockResolvedValueOnce({ properties: { msaAppId: botId } })
      .mockResolvedValueOnce({ properties: { msaAppId: botId } });
    await expect(resolveAzureBotDeleteTarget(botId, { ...azureOptions, azureName: undefined }, 'tenant'))
      .rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    expect(mocks.az.mock.calls.some(([args]) => args.includes('delete'))).toBe(false);
  });

  it('allows a retry when the Azure resource is already missing, without issuing a delete', async () => {
    mocks.az.mockResolvedValueOnce({ tenantId: 'tenant' }).mockResolvedValueOnce([]);
    const target = await resolveAzureBotDeleteTarget(botId, azureOptions, 'tenant');
    expect(target.alreadyDeleted).toBe(true);
    await deleteBotRegistration(target);
    expect(mocks.az.mock.calls.some(([args]) => args.includes('delete'))).toBe(false);
  });

  it('propagates Azure read failures instead of treating inaccessible resources as absent', async () => {
    mocks.az.mockRejectedValueOnce(new Error('Forbidden'));
    await expect(resolveAzureBotDeleteTarget(botId, azureOptions, 'tenant')).rejects.toThrow('Forbidden');
    expect(mocks.az.mock.calls.some(([args]) => args.includes('delete'))).toBe(false);
  });
});

describe('bot cleanup during app deletion', () => {
  it('keeps Entra applications without a separate opt-in or cleanup prompt', async () => {
    const plan = await prepareAppBotDelete(app, 'token', 'tenant', { ...azureOptions, json: true, deleteEntraApp: false });
    await executeAppBotDelete(plan, cwd, true);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.findEntra).not.toHaveBeenCalled();
    expect(mocks.deleteApplication).not.toHaveBeenCalled();
  });

  it('preflights the ordinary application and deletes it only after its Azure bot', async () => {
    const plan = await prepareAppBotDelete(app, 'token', 'tenant', { ...azureOptions, json: true, deleteEntraApp: true });
    expect(mocks.az.mock.calls.some(([args]) => args.includes('delete'))).toBe(false);
    await executeAppBotDelete(plan, cwd, true);
    expect(mocks.findEntra).toHaveBeenCalledWith('graph-token', botId);
    expect(mocks.findEntra.mock.invocationCallOrder[0]).toBeLessThan(mocks.az.mock.invocationCallOrder.at(-1)!);
    expect(mocks.deleteApplication).toHaveBeenCalledWith('graph-token', 'app-object');
    expect(mocks.az.mock.invocationCallOrder.at(-1)!).toBeLessThan(mocks.deleteApplication.mock.invocationCallOrder[0]!);
  });

  it('protects AAIs even when explicit Entra cleanup is requested', async () => {
    mocks.findEntra.mockResolvedValue({ kind: 'agentIdentity', objectId: 'identity-object', applicationId: botId, displayName: 'Agent' });
    await expect(prepareAppBotDelete(app, 'token', 'tenant', { ...azureOptions, json: true, deleteEntraApp: true }))
      .rejects.toMatchObject({ code: 'VALIDATION_CONFLICT', suggestion: expect.stringContaining('teams agent identity delete') });
    expect(mocks.deleteApplication).not.toHaveBeenCalled();
    expect(mocks.az.mock.calls.some(([args]) => args.includes('delete'))).toBe(false);
  });

  it('stops before bot deletion on Graph failure and reports partial Entra cleanup failures', async () => {
    const options = { ...azureOptions, json: true, deleteEntraApp: true };
    mocks.findEntra.mockRejectedValueOnce(new Error('Graph forbidden'));
    await expect(prepareAppBotDelete(app, 'token', 'tenant', options)).rejects.toThrow('Graph forbidden');
    expect(mocks.az.mock.calls.some(([args]) => args.includes('delete'))).toBe(false);
    const plan = await prepareAppBotDelete(app, 'token', 'tenant', options);
    mocks.deleteApplication.mockRejectedValueOnce(new Error('Entra forbidden'));
    await expect(executeAppBotDelete(plan, cwd, true)).rejects.toMatchObject({
      code: 'API_ERROR', message: expect.stringMatching(/bot.*deleted.*Entra forbidden/i),
    });
  });

  it('deletes only the Teams-managed registration and rejects unsupported Entra cleanup', async () => {
    mocks.location.mockResolvedValue('tm');
    await expect(prepareAppBotDelete(app, 'token', 'tenant', { json: true, deleteEntraApp: true }))
      .rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    const plan = await prepareAppBotDelete(app, 'token', 'tenant', { json: true, deleteEntraApp: false });
    await executeAppBotDelete(plan, cwd, true);
    expect(mocks.deleteManaged).toHaveBeenCalledWith('token', botId);
    expect(mocks.az).not.toHaveBeenCalled();
    expect(mocks.findEntra).not.toHaveBeenCalled();
  });

  it('marks only the deleted Azure resource while preserving other registration and Teams app records', async () => {
    const record: AgentBotRecord = {
      agentIdentityObjectId: 'identity', agentIdentityApplicationId: botId, manifestId: 'manifest', teamsAppId: 'app',
      name: 'Support', endpoint: 'https://example.com/api/messages', stage: 'complete',
      azure: { subscription: 'subscription', resourceGroup: 'group', tenantId: 'tenant', region: 'global', name: 'friendly-bot' },
    };
    writeGeneratedConfig(cwd, {
      agentBlueprintId: 'blueprint', agentBlueprintObjectId: 'object',
      agentBlueprintServicePrincipalObjectId: 'principal', agentBlueprintName: 'Support', completedAt: '2026-12-08',
      agentBots: [record, { ...record, agentIdentityObjectId: 'other', azure: { ...record.azure, name: 'other-bot' } }],
    });
    const plan = await prepareAppBotDelete(app, 'token', 'tenant', { ...azureOptions, json: true, deleteEntraApp: false });
    await executeAppBotDelete(plan, cwd, true);
    expect(readGeneratedConfig(cwd).agentBots?.[0]).toMatchObject({ ...record, botDeleted: true });
    expect(readGeneratedConfig(cwd).agentBots?.[1]).not.toHaveProperty('botDeleted');
  });
});
