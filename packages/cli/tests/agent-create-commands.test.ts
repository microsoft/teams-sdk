import type { AccountInfo } from '@azure/msal-node';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  readGeneratedConfig,
  writeGeneratedConfig,
  type AgentGeneratedConfig,
} from '../src/apps/agent-config.js';

const mocks = vi.hoisted(() => ({
  account: vi.fn(),
  blueprint: vi.fn(),
  createBlueprint: vi.fn(),
  registerEndpoint: vi.fn(),
  createIdentity: vi.fn(),
  getIdentity: vi.fn(),
  token: vi.fn(),
  graphToken: vi.fn(),
  az: vi.fn(),
  validateBot: vi.fn(),
  createBot: vi.fn(),
  deleteBlueprint: vi.fn(),
  importApp: vi.fn(),
  json: vi.fn(),
  info: vi.fn(),
  input: vi.fn(),
  select: vi.fn(),
  interactive: vi.fn(),
  confirmAction: vi.fn(),
}));

vi.mock('../src/commands/agent/shared.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/commands/agent/shared.js')>(),
  requireAgentAccount: mocks.account,
  resolveGraphPermissionsDefault: vi.fn(),
  withAgentSpinner: async <T>(_text: unknown, _silent: boolean, fn: () => Promise<T>): Promise<T> => fn(),
}));
vi.mock('../src/commands/agent/blueprint/resolve.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/commands/agent/blueprint/resolve.js')>(),
  resolveExistingBlueprint: mocks.blueprint,
}));
vi.mock('../src/commands/agent/blueprint/actions.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/commands/agent/blueprint/actions.js')>(),
  runDeleteAgentBlueprint: mocks.deleteBlueprint,
  runCreateAgentBlueprint: mocks.createBlueprint,
  registerAgentBlueprintEndpoint: mocks.registerEndpoint,
}));
vi.mock('../src/commands/agent/identity/actions.js', () => ({
  runCreateAgentIdentity: mocks.createIdentity,
}));
vi.mock('../src/apps/graph.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/apps/graph.js')>(),
  getAgentIdentity: mocks.getIdentity,
}));
vi.mock('../src/auth/index.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/auth/index.js')>(),
  getTokenSilent: mocks.token,
}));
vi.mock('../src/utils/az.js', () => ({
  getAzAccessToken: mocks.graphToken,
  runAz: mocks.az,
}));
vi.mock('../src/apps/bot-handler.js', () => ({
  createAzureBotHandler: vi.fn(() => ({
    validateCreateBot: mocks.validateBot,
    createBot: mocks.createBot,
  })),
}));
vi.mock('../src/apps/tdp.js', () => ({
  importAppPackage: mocks.importApp,
}));
vi.mock('../src/utils/json-output.js', () => ({ outputJson: mocks.json }));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: mocks.info, warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));
vi.mock('@inquirer/prompts', () => ({ input: mocks.input, select: mocks.select }));
vi.mock('../src/utils/interactive.js', () => ({
  isInteractive: mocks.interactive,
  confirmAction: mocks.confirmAction,
}));

import { agentIdentityCreateCommand, runAgentIdentityCreate } from '../src/commands/agent/identity/create.js';
import { runAgenticAppCreate } from '../src/commands/app/agentic-create.js';
import { runAgentBotCreate } from '../src/commands/agent/bot/create.js';
import { runAgentBlueprintDelete } from '../src/commands/agent/blueprint/delete.js';
import { runAgentBlueprintCreate } from '../src/commands/agent/blueprint/create.js';
import { runAgentUserCreate } from '../src/commands/agent/user/create.js';

const blueprintId = '11111111-1111-4111-8111-111111111111';
const identityId = '22222222-2222-4222-8222-222222222222';
const identityClientId = '33333333-3333-4333-8333-333333333333';
const account: AccountInfo = {
  homeAccountId: 'home',
  environment: 'login.microsoftonline.com',
  tenantId: 'tenant',
  localAccountId: 'sponsor',
  username: 'admin@example.com',
};
const config: AgentGeneratedConfig = {
  agentBlueprintId: blueprintId,
  agentBlueprintName: 'Support',
  agentBlueprintObjectId: 'blueprint-object',
  agentBlueprintServicePrincipalObjectId: 'blueprint-principal',
  completedAt: '2026-12-08T00:00:00Z',
};
const identity = {
  id: identityId,
  appId: identityClientId,
  displayName: 'Support agent',
  agentIdentityBlueprintId: blueprintId,
};
let cwd: string;

beforeEach(() => {
  vi.resetAllMocks();
  cwd = mkdtempSync(join(tmpdir(), 'teams-agent-commands-'));
  writeGeneratedConfig(cwd, config);
  mocks.account.mockResolvedValue(account);
  mocks.confirmAction.mockResolvedValue(true);
  mocks.select.mockResolvedValue('existing');
  mocks.createBlueprint.mockResolvedValue({
    ...config, agentBlueprintClientSecret: 'blueprint-secret',
  });
  mocks.blueprint.mockResolvedValue({
    ...config,
    clientSecret: 'blueprint-secret',
    secretMinted: false,
  });
  mocks.createIdentity.mockResolvedValue({ agentIdentityObjectId: identityId });
  mocks.getIdentity.mockResolvedValue(identity);
  mocks.token.mockResolvedValue('tdp-token');
  mocks.graphToken.mockResolvedValue('graph-token');
  mocks.az.mockImplementation(async (args: string[]) =>
    args[0] === 'account' ? { tenantId: 'tenant' } : []
  );
  mocks.validateBot.mockResolvedValue(undefined);
  mocks.createBot.mockResolvedValue(undefined);
  mocks.importApp.mockImplementation(async (_token: string, zip: Buffer) => {
    const { default: AdmZip } = await import('adm-zip');
    const manifest: { id: string } = JSON.parse(new AdmZip(zip).readAsText('manifest.json'));
    return { teamsAppId: manifest.id };
  });
});

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe('corrupt local agent config', () => {
  const corrupt = '{"agentBlueprintId":';

  it.each([
    { label: 'local reuse', id: undefined, forceNewBlueprint: false },
    { label: 'explicit blueprint', id: blueprintId, forceNewBlueprint: false },
    { label: 'forced new blueprint', id: undefined, forceNewBlueprint: true },
  ])('blocks user creation before authentication or provisioning ($label)', async ({ id, forceNewBlueprint }) => {
    const configPath = join(cwd, 'agent.generated.config.json');
    const credentialPath = join(cwd, '.env');
    writeFileSync(configPath, corrupt);
    writeFileSync(credentialPath, 'CLIENT_SECRET=keep\n');
    let parseError = '';
    try { JSON.parse(corrupt); } catch (error) {
      parseError = error instanceof Error ? error.message : String(error);
    }
    await expect(runAgentUserCreate(id, {
      cwd, json: true, forceNewBlueprint, license: false, usageLocation: 'US', env: credentialPath,
    }, id ? undefined : 'New blueprint')).rejects.toMatchObject({
      code: 'AGENT_CONFIG_NOT_FOUND',
      message: expect.stringContaining(configPath),
      suggestion: expect.stringMatching(/repair|fix/i),
    });
    await expect(runAgentUserCreate(id, { cwd, json: true, forceNewBlueprint }))
      .rejects.toThrow(parseError);
    expect(mocks.account).not.toHaveBeenCalled();
    expect(mocks.confirmAction).not.toHaveBeenCalled();
    expect(mocks.blueprint).not.toHaveBeenCalled();
    expect(mocks.createBlueprint).not.toHaveBeenCalled();
    expect(mocks.createIdentity).not.toHaveBeenCalled();
    expect(readFileSync(configPath, 'utf8')).toBe(corrupt);
    expect(readFileSync(credentialPath, 'utf8')).toBe('CLIENT_SECRET=keep\n');
  });

  it('blocks blueprint creation even when overwrite would be accepted', async () => {
    const configPath = join(cwd, 'agent.generated.config.json');
    const credentialPath = join(cwd, '.env');
    writeFileSync(configPath, corrupt);
    writeFileSync(credentialPath, 'CLIENT_SECRET=keep\n');
    await expect(runAgentBlueprintCreate('New blueprint', {
      cwd, json: true, env: credentialPath,
    })).rejects.toMatchObject({
      code: 'AGENT_CONFIG_NOT_FOUND', message: expect.stringContaining(configPath),
    });
    expect(mocks.confirmAction).not.toHaveBeenCalled();
    expect(mocks.account).not.toHaveBeenCalled();
    expect(mocks.createBlueprint).not.toHaveBeenCalled();
    expect(readFileSync(configPath, 'utf8')).toBe(corrupt);
    expect(readFileSync(credentialPath, 'utf8')).toBe('CLIENT_SECRET=keep\n');
  });
});

describe('agent identity create', () => {
  it.each([true, false])('uses the saved blueprint without prompting in JSON or non-interactive mode (json=%s)', async (json) => {
    mocks.interactive.mockReturnValue(json);
    const output = await runAgentIdentityCreate(undefined, {
      identityName: 'Support', cwd, json, env: join(cwd, '.env'),
    });
    expect(output.agentBlueprintId).toBe(blueprintId);
    expect(mocks.blueprint).toHaveBeenCalledWith(
      blueprintId, cwd, account, json, join(cwd, '.env')
    );
    expect(mocks.confirmAction).not.toHaveBeenCalled();
    expect(mocks.input).not.toHaveBeenCalled();
  });

  it('confirms reuse of the saved blueprint in interactive mode', async () => {
    mocks.interactive.mockReturnValue(true);
    await runAgentIdentityCreate(undefined, {
      identityName: 'Support', cwd, env: join(cwd, '.env'),
    });
    expect(mocks.confirmAction).toHaveBeenCalledWith(
      expect.stringContaining(blueprintId), false
    );
    expect(mocks.input).not.toHaveBeenCalled();
    expect(mocks.blueprint).toHaveBeenCalledWith(
      blueprintId, cwd, account, false, join(cwd, '.env')
    );
  });

  it('asks for an existing blueprint ID when no config exists', async () => {
    rmSync(join(cwd, 'agent.generated.config.json'));
    mocks.interactive.mockReturnValue(true);
    mocks.input.mockResolvedValue(`  ${blueprintId}  `);
    await runAgentIdentityCreate(undefined, {
      identityName: 'Support', cwd, env: join(cwd, '.env'),
    });
    expect(mocks.input).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Agent blueprint ID:',
    }));
    expect(mocks.blueprint).toHaveBeenCalledWith(
      blueprintId, cwd, account, false, join(cwd, '.env')
    );
    expect(mocks.createBlueprint).not.toHaveBeenCalled();
  });

  it.each([true, false])('creates a blueprint when no config exists in JSON or non-interactive mode (json=%s)', async (json) => {
    mocks.interactive.mockReturnValue(json);
    rmSync(join(cwd, 'agent.generated.config.json'));
    const output = await runAgentIdentityCreate(undefined, {
      blueprintName: 'Support blueprint', identityName: 'Support', cwd, json,
    });
    expect(output.agentBlueprintId).toBe(blueprintId);
    expect(mocks.createBlueprint).toHaveBeenCalledWith(
      'Support blueprint', account, json, undefined
    );
    expect(mocks.input).not.toHaveBeenCalled();
    expect(mocks.select).not.toHaveBeenCalled();
    expect(mocks.blueprint).not.toHaveBeenCalled();
    expect(mocks.createIdentity).toHaveBeenCalledWith(
      'Support', blueprintId, 'blueprint-secret', account, json
    );
  });

  it('offers to create a blueprint interactively without registering an AU endpoint', async () => {
    rmSync(join(cwd, 'agent.generated.config.json'));
    mocks.interactive.mockReturnValue(true);
    mocks.select.mockResolvedValue('new');
    await runAgentIdentityCreate(undefined, {
      blueprintName: 'Support blueprint', identityName: 'Support', cwd, env: join(cwd, '.env'),
    });
    expect(mocks.select).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Agent blueprint:',
    }));
    expect(mocks.createBlueprint).toHaveBeenCalledWith('Support blueprint', account, false, undefined);
    expect(mocks.registerEndpoint).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toMatchObject({
      agentIdentities: [expect.objectContaining({ agentIdentityObjectId: identityId })],
    });
  });

  it('prompts after declining reuse and preserves the config when overwrite is declined', async () => {
    mocks.interactive.mockReturnValue(true);
    mocks.confirmAction.mockResolvedValue(false);
    mocks.input.mockResolvedValue('44444444-4444-4444-8444-444444444444');
    await expect(runAgentIdentityCreate(undefined, {
      identityName: 'Support', cwd, env: join(cwd, '.env'),
    })).rejects.toMatchObject({ code: 'AGENT_CONFIG_CONFLICT' });
    expect(mocks.input).toHaveBeenCalled();
    expect(mocks.blueprint).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd)).toEqual(config);
  });

  it('overwrites a different local blueprint only after confirmation', async () => {
    const otherBlueprintId = '44444444-4444-4444-8444-444444444444';
    writeGeneratedConfig(cwd, {
      ...config,
      agentUsers: [{
        agentIdentityObjectId: 'old-identity', agenticUserId: 'old-user',
        agenticUserName: 'Old', userPrincipalName: 'old@example.com',
      }],
    });
    mocks.blueprint.mockResolvedValue({
      ...config, agentBlueprintId: otherBlueprintId, clientSecret: 'new-secret', secretMinted: true,
    });
    const output = await runAgentIdentityCreate(otherBlueprintId, {
      identityName: 'Support', cwd, env: join(cwd, '.env'),
    });
    expect(mocks.confirmAction).toHaveBeenCalledWith(
      'Overwrite the local config with the new blueprint?', false
    );
    expect(mocks.confirmAction.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.blueprint.mock.invocationCallOrder[0]!
    );
    expect(readGeneratedConfig(cwd).agentUsers).toBeUndefined();
    expect(output.agentBlueprintId).toBe(otherBlueprintId);
    expect(readFileSync(join(cwd, '.env'), 'utf8')).toContain(`CLIENT_ID=${otherBlueprintId}`);
  });

  it('accepts --identity-name rather than --name', async () => {
    agentIdentityCreateCommand.exitOverride().setOptionValue('cwd', cwd);
    await agentIdentityCreateCommand.parseAsync(
      [blueprintId, '--identity-name', 'Renamed identity', '--json', '--env', join(cwd, '.env')],
      { from: 'user' }
    );
    expect(mocks.createIdentity).toHaveBeenCalledWith(
      'Renamed identity', blueprintId, 'blueprint-secret', account, true
    );
  });

  it('can compose blueprint creation without prompting for an AU endpoint or rendering intermediate tips', async () => {
    rmSync(join(cwd, 'agent.generated.config.json'));
    mocks.interactive.mockReturnValue(true);
    mocks.input.mockResolvedValue('https://blueprint.example.com/api/messages');
    mocks.createBlueprint.mockResolvedValue({
      ...config, agentBlueprintClientSecret: 'blueprint-secret',
    });
    await runAgentBlueprintCreate('Support', { cwd, env: join(cwd, '.env') }, {
      suppressResult: true, skipEndpointPrompt: true,
    });
    expect(mocks.input).not.toHaveBeenCalled();
    expect(mocks.registerEndpoint).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd).messagingEndpoint).toBeUndefined();
  });

  it('can compose identity creation without rendering intermediate results', async () => {
    await runAgentIdentityCreate(blueprintId, {
      identityName: 'Support', cwd, env: join(cwd, '.env'),
    }, { suppressResult: true });
    expect(mocks.info).not.toHaveBeenCalled();
    expect(readGeneratedConfig(cwd).agentIdentities?.[0].agentIdentityObjectId).toBe(identityId);
  });

  it('creates only an identity and preserves the blueprint credentials and existing config', async () => {
    const credentialsFile = join(cwd, '.env');
    const output = await runAgentIdentityCreate(blueprintId, {
      identityName: 'Support agent', cwd, json: true, env: credentialsFile,
    });

    expect(mocks.createIdentity).toHaveBeenCalledWith(
      'Support agent', blueprintId, 'blueprint-secret', account, true
    );
    expect(output).toMatchObject({
      agentIdentityObjectId: identityId,
      agentIdentityApplicationId: identityClientId,
      agentBlueprintId: blueprintId,
      credentialsFile,
    });
    expect(readGeneratedConfig(cwd)).toMatchObject({
      ...config,
      agentIdentities: [{
        agentIdentityObjectId: identityId,
        agentIdentityApplicationId: identityClientId,
        agentIdentityName: 'Support agent',
      }],
    });
    expect(readGeneratedConfig(cwd).agentUsers).toBeUndefined();
    expect(readFileSync(credentialsFile, 'utf8')).toContain(`CLIENT_ID=${blueprintId}`);
    expect(mocks.createBot).not.toHaveBeenCalled();
    expect(mocks.json).toHaveBeenCalledWith(output);
    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.input).not.toHaveBeenCalled();
  });

  it('rejects a conflicting local blueprint before provisioning', async () => {
    mocks.confirmAction.mockResolvedValue(false);
    await expect(runAgentIdentityCreate('44444444-4444-4444-8444-444444444444', {
      identityName: 'Support', cwd,
    })).rejects.toMatchObject({ code: 'AGENT_CONFIG_CONFLICT' });
    expect(mocks.blueprint).not.toHaveBeenCalled();
    expect(mocks.createIdentity).not.toHaveBeenCalled();
  });

  it('records the created object ID before a later identity lookup fails', async () => {
    mocks.getIdentity.mockRejectedValue(new Error('Graph unavailable'));
    await expect(runAgentIdentityCreate(blueprintId, {
      identityName: 'Support', cwd, json: true,
    })).rejects.toThrow(identityId);
    expect(readGeneratedConfig(cwd).agentIdentities).toEqual([
      { agentIdentityObjectId: identityId, agentIdentityName: 'Support' },
    ]);
  });
});

describe('agentic app create', () => {
  const options = (): {
    cwd: string; agentic: boolean; json: boolean; endpoint: string; subscription: string; resourceGroup: string;
  } => ({
    cwd, agentic: true, json: true, endpoint: 'https://example.com/api/messages',
    subscription: 'subscription', resourceGroup: 'group',
  });

  it('creates an AAI, Azure bot and Teams app with a single JSON result and retained Blueprint credentials', async () => {
    const credentialsFile = join(cwd, '.env');
    const { runAppCreate } = await import('../src/commands/app/create.js');
    const output = await runAppCreate({
      ...options(), blueprintId, identityName: 'Support', env: credentialsFile,
    });
    expect(mocks.createIdentity).toHaveBeenCalledOnce();
    expect(mocks.createBot).toHaveBeenCalledWith(expect.objectContaining({ botId: identityClientId }));
    expect(mocks.importApp).toHaveBeenCalledOnce();
    expect(output).toMatchObject({
      agentIdentityObjectId: identityId, agentIdentityApplicationId: identityClientId,
      botId: identityClientId, teamsAppId: expect.any(String), credentialsFile, needsRuntimeSetup: true,
    });
    expect(readFileSync(credentialsFile, 'utf8')).toContain(`CLIENT_ID=${blueprintId}`);
    expect(mocks.json).toHaveBeenCalledExactlyOnceWith(output);
    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.input).not.toHaveBeenCalled();
  });

  it('reuses an explicitly selected identity without creating an identity or minting Blueprint credentials', async () => {
    const output = await runAgenticAppCreate({
      ...options(), identityObjectId: identityId,
    });
    expect(output).toMatchObject({ agentIdentityObjectId: identityId, botId: identityClientId, teamsAppId: expect.any(String) });
    expect(output).not.toHaveProperty('credentials');
    expect(mocks.createIdentity).not.toHaveBeenCalled();
    expect(mocks.blueprint).not.toHaveBeenCalled();
    expect(mocks.json).toHaveBeenCalledExactlyOnceWith(output);
  });

  it('rejects missing endpoint, Azure scope, invalid app names and incompatible identity options before provisioning', async () => {
    for (const invalid of [
      { ...options(), endpoint: undefined },
      { ...options(), resourceGroup: undefined },
      { ...options(), name: ' ' },
      { ...options(), identityObjectId: identityId, identityName: 'New' },
      { ...options(), teamsManaged: true },
      { ...options(), messagingMode: 'socket' },
      { ...options(), secret: false },
      { ...options(), colorIcon: 'icon.png' },
    ]) {
      await expect(runAgenticAppCreate(invalid)).rejects.toThrow();
    }
    await expect(runAgenticAppCreate({ ...options(), blueprintId, identityObjectId: identityId }))
      .rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    expect(mocks.createIdentity).not.toHaveBeenCalled();
    expect(mocks.createBot).not.toHaveBeenCalled();
  });

  it('rejects a selected cross-tenant Azure subscription before creating an identity', async () => {
    mocks.az.mockResolvedValue({ tenantId: 'other-tenant' });
    await expect(runAgenticAppCreate({ ...options(), blueprintId, identityName: 'Support' }))
      .rejects.toMatchObject({ code: 'TENANT_MISMATCH' });
    expect(mocks.createIdentity).not.toHaveBeenCalled();
  });

  it('names the retained AAI and a runnable reuse command after bot provisioning fails', async () => {
    const credentialsFile = join(cwd, '.env');
    mocks.createBot.mockRejectedValueOnce(new Error('Deployment forbidden'));
    await expect(runAgenticAppCreate({
      ...options(), blueprintId, identityName: 'Support', env: credentialsFile,
    })).rejects.toMatchObject({
      code: 'AGENT_BOT_FAILED',
      message: expect.stringContaining(identityId),
      suggestion: expect.stringContaining(`teams app create --agentic --identity-object-id ${identityId}`),
    });
    expect(readFileSync(credentialsFile, 'utf8')).toContain('CLIENT_SECRET=blueprint-secret');
    expect(readGeneratedConfig(cwd).agentBots?.[0].stage).toBe('pending');
    expect(mocks.json).not.toHaveBeenCalled();
  });

  it('rejects identity options without --agentic rather than silently creating an ordinary app', async () => {
    const { runAppCreate } = await import('../src/commands/app/create.js');
    await expect(runAppCreate({ identityObjectId: identityId, name: 'Support', json: true }))
      .rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    expect(mocks.createIdentity).not.toHaveBeenCalled();
    expect(mocks.createBot).not.toHaveBeenCalled();
  });
});

describe('agent bot create', () => {
  const options = (): {
    cwd: string; json: boolean; endpoint: string; subscription: string; resourceGroup: string;
  } => ({
    cwd, json: true, endpoint: 'https://example.com/api/messages',
    subscription: 'subscription', resourceGroup: 'resource-group',
  });

  it('registers the client ID, not object ID, and creates a separate app without changing credentials', async () => {
    const { default: AdmZip } = await import('adm-zip');
    writeFileSync(join(cwd, '.env'), 'CLIENT_ID=keep-me\nCLIENT_SECRET=keep-secret\n');
    const output = await runAgentBotCreate(identityId, options());
    expect(mocks.getIdentity).toHaveBeenCalledWith('graph-token', identityId);
    expect(mocks.createBot).toHaveBeenCalledWith({
      botId: identityClientId, name: 'Support agent', endpoint: options().endpoint,
    });
    const zip = new AdmZip(mocks.importApp.mock.calls[0][1] as Buffer);
    const manifest: { id: string; bots: { botId: string }[]; webApplicationInfo?: object } =
      JSON.parse(zip.readAsText('manifest.json'));
    expect(manifest.id).not.toBe(identityClientId);
    expect(manifest.bots[0].botId).toBe(identityClientId);
    expect(manifest.webApplicationInfo).toBeUndefined();
    expect(output).toMatchObject({
      agentIdentityObjectId: identityId,
      botId: identityClientId,
      teamsAppId: manifest.id,
      needsRuntimeSetup: true,
      botLocation: 'azure',
    });
    expect(readGeneratedConfig(cwd).agentBots?.[0]).toMatchObject({
      teamsAppId: manifest.id, stage: 'complete',
    });
    expect(readFileSync(join(cwd, '.env'), 'utf8')).toContain('CLIENT_ID=keep-me');
    expect(mocks.createIdentity).not.toHaveBeenCalled();
    expect(mocks.blueprint).not.toHaveBeenCalled();
    expect(mocks.json).toHaveBeenCalledWith(output);
    expect(mocks.info).not.toHaveBeenCalled();
    expect(mocks.input).not.toHaveBeenCalled();
  });

  it('requires Azure flags in JSON mode even when the terminal is interactive', async () => {
    await expect(runAgentBotCreate(identityId, {
      cwd, json: true, endpoint: options().endpoint,
    })).rejects.toMatchObject({ code: 'VALIDATION_MISSING' });
    expect(mocks.createBot).not.toHaveBeenCalled();
    expect(mocks.input).not.toHaveBeenCalled();
  });

  it('rejects a non-HTTPS endpoint before creating resources', async () => {
    await expect(runAgentBotCreate(identityId, {
      ...options(), endpoint: 'http://example.com/api/messages',
    })).rejects.toMatchObject({ code: 'AGENT_ENDPOINT_INVALID' });
    expect(mocks.createBot).not.toHaveBeenCalled();
    expect(mocks.importApp).not.toHaveBeenCalled();
  });

  it('rejects a selected subscription in another tenant', async () => {
    mocks.az.mockResolvedValue({ tenantId: 'other-tenant' });
    await expect(runAgentBotCreate(identityId, options())).rejects.toMatchObject({
      code: 'TENANT_MISMATCH',
    });
    expect(mocks.createBot).not.toHaveBeenCalled();
  });

  it('rejects an identity from another blueprint without mutating config', async () => {
    mocks.getIdentity.mockResolvedValue({ ...identity, agentIdentityBlueprintId: 'different' });
    await expect(runAgentBotCreate(identityId, options())).rejects.toMatchObject({
      code: 'AGENT_CONFIG_CONFLICT',
    });
    expect(readGeneratedConfig(cwd)).toEqual(config);
    expect(mocks.createBot).not.toHaveBeenCalled();
  });

  it('resumes app import with the saved app ID after a failure, without registering the bot again', async () => {
    mocks.importApp.mockRejectedValueOnce(new Error('Import failed'));
    await expect(runAgentBotCreate(identityId, options())).rejects.toThrow('Import failed');
    const saved = readGeneratedConfig(cwd).agentBots?.[0];
    expect(saved).toMatchObject({ stage: 'registered' });

    const output = await runAgentBotCreate(identityId, options());
    expect(output.teamsAppId).toBe(saved?.manifestId);
    expect(mocks.createBot).toHaveBeenCalledTimes(1);
    expect(readGeneratedConfig(cwd).agentBots?.[0].stage).toBe('complete');

    await runAgentBotCreate(identityId, options());
    expect(mocks.importApp).toHaveBeenCalledTimes(2);
    expect(mocks.createBot).toHaveBeenCalledTimes(1);
  });

  it('does not repoint an existing registration when retry flags change', async () => {
    await runAgentBotCreate(identityId, options());
    await expect(runAgentBotCreate(identityId, {
      ...options(), endpoint: 'https://other.example.com/api/messages',
    })).rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    expect(mocks.createBot).toHaveBeenCalledTimes(1);
  });

  it('does not report a deleted bot checkpoint as a successfully provisioned bot', async () => {
    await runAgentBotCreate(identityId, options());
    const current = readGeneratedConfig(cwd);
    writeGeneratedConfig(cwd, {
      ...current, agentBots: current.agentBots!.map((bot) => ({ ...bot, botDeleted: true })),
    });
    mocks.createBot.mockClear();
    mocks.importApp.mockClear();
    await expect(runAgentBotCreate(identityId, options()))
      .rejects.toMatchObject({ code: 'AGENT_CONFIG_CONFLICT', message: expect.stringMatching(/deleted/i) });
    expect(mocks.createBot).not.toHaveBeenCalled();
    expect(mocks.importApp).not.toHaveBeenCalled();
  });

  it('does not report a deleted Teams app checkpoint as successfully provisioned', async () => {
    await runAgentBotCreate(identityId, options());
    const current = readGeneratedConfig(cwd);
    writeGeneratedConfig(cwd, {
      ...current, agentBots: current.agentBots!.map((bot) => ({ ...bot, appDeleted: true })),
    });
    mocks.createBot.mockClear();
    mocks.importApp.mockClear();
    await expect(runAgentBotCreate(identityId, options()))
      .rejects.toMatchObject({ code: 'AGENT_CONFIG_CONFLICT', message: expect.stringMatching(/deleted/i) });
    expect(mocks.createBot).not.toHaveBeenCalled();
    expect(mocks.importApp).not.toHaveBeenCalled();
  });

  it('does not require bot/app cleanup after both resources have already been deleted', async () => {
    await runAgentBotCreate(identityId, options());
    const current = readGeneratedConfig(cwd);
    writeGeneratedConfig(cwd, {
      ...current, agentBots: current.agentBots!.map((bot) => ({ ...bot, botDeleted: true, appDeleted: true })),
    });
    const output = await runAgentBlueprintDelete(undefined, { json: true }, account, cwd);
    expect(output).not.toHaveProperty('needsBotCleanup');
  });

  it('keeps Azure and app cleanup records when their parent blueprint is deleted', async () => {
    await runAgentBotCreate(identityId, options());
    const saved = readGeneratedConfig(cwd).agentBots;
    const output = await runAgentBlueprintDelete(undefined, { json: true }, account, cwd);
    expect(output).toMatchObject({ needsBotCleanup: true });
    expect(readGeneratedConfig(cwd).agentBots).toEqual(saved);
  });

  it('does not overwrite a pre-existing Azure resource without a local registration record', async () => {
    mocks.az.mockImplementation(async (args: string[]) =>
      args[0] === 'account' ? { tenantId: 'tenant' } : [{ id: 'existing-resource' }]
    );
    await expect(runAgentBotCreate(identityId, options())).rejects.toMatchObject({
      code: 'VALIDATION_CONFLICT',
    });
    expect(mocks.createBot).not.toHaveBeenCalled();
  });
});
