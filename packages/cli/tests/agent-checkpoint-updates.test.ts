import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readGeneratedConfig, writeGeneratedConfig, type AgentBotRecord, type AgentGeneratedConfig } from '../src/apps/agent-config.js';
import { invalidateAppDetails } from '../src/apps/app-details-cache.js';
import { updateAppDetails } from '../src/apps/api.js';
import { createAzureBotHandler, type AzureContext } from '../src/apps/bot-handler.js';

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), az: vi.fn() }));
vi.mock('../src/utils/http.js', () => ({ apiFetch: mocks.fetch }));
vi.mock('../src/utils/az.js', () => ({ runAz: mocks.az }));

const azure: AzureContext = { subscription: 'sub', resourceGroup: 'rg', region: 'global', tenantId: 'tenant' };
const bot: AgentBotRecord = {
  agentIdentityObjectId: 'identity', agentIdentityApplicationId: 'client', manifestId: 'manifest', teamsAppId: 'app',
  name: 'Original', endpoint: 'https://old.example.com/messages', azure, stage: 'complete',
};
const config: AgentGeneratedConfig = {
  agentBlueprintId: 'blueprint', agentBlueprintObjectId: 'object', agentBlueprintName: 'Blueprint',
  agentBlueprintServicePrincipalObjectId: 'principal', completedAt: '2026-12-18',
  agentBots: [
    bot, { ...bot, teamsAppId: 'other-app', manifestId: 'other-manifest' },
    { ...bot, azure: { ...azure, resourceGroup: 'other-rg' }, teamsAppId: 'outside-scope' },
    { ...bot, stage: 'pending', teamsAppId: 'pending-app' },
    { ...bot, stage: 'registered', teamsAppId: 'registered-app' },
    { ...bot, botDeleted: true, teamsAppId: 'deleted-app' },
  ],
};
let cwd: string;
let originalCwd: string;
beforeEach(() => {
  vi.resetAllMocks();
  invalidateAppDetails();
  originalCwd = process.cwd();
  cwd = mkdtempSync(join(tmpdir(), 'teams-checkpoint-update-'));
  process.chdir(cwd);
  writeGeneratedConfig(cwd, config);
  mocks.fetch.mockImplementation(async (_url: string, init?: RequestInit): Promise<Response> => Response.json({
    teamsAppId: 'app', appId: 'manifest', version: '1.0.0', shortName: 'Original',
    ...(init?.body ? JSON.parse(String(init.body)) : {}),
  }));
});
afterEach(() => {
  process.chdir(originalCwd);
  rmSync(cwd, { recursive: true, force: true });
});

describe('completed agentic app checkpoints', () => {
  it('synchronizes a successful app rename without renaming other apps sharing the bot', async () => {
    await updateAppDetails('token', 'app', { shortName: 'Renamed' });
    expect(readGeneratedConfig(cwd).agentBots).toEqual([
      { ...bot, name: 'Renamed' }, ...config.agentBots!.slice(1),
    ]);
  });

  it('synchronizes an Azure endpoint across completed records sharing the exact bot and Azure scope', async () => {
    await createAzureBotHandler(azure).updateEndpoint('CLIENT', 'https://new.example.com/messages');
    const updated = readGeneratedConfig(cwd).agentBots!;
    expect(updated[0]?.endpoint).toBe('https://new.example.com/messages');
    expect(updated[1]?.endpoint).toBe('https://new.example.com/messages');
    expect(updated.slice(2)).toEqual(config.agentBots!.slice(2));
  });

  it('leaves checkpoints unchanged if the remote update fails', async () => {
    mocks.az.mockRejectedValueOnce(new Error('Azure forbidden'));
    await expect(createAzureBotHandler(azure).updateEndpoint('client', 'https://new.example.com'))
      .rejects.toThrow('Azure forbidden');
    expect(readGeneratedConfig(cwd)).toEqual(config);
  });

  it('reports successful remote mutation followed by a local synchronization failure', async () => {
    writeFileSync(join(cwd, 'agent.generated.config.json'), '{broken');
    await expect(createAzureBotHandler(azure).updateEndpoint('client', 'https://new.example.com'))
      .rejects.toMatchObject({ code: 'AGENT_CONFIG_WRITE_FAILED', message: expect.stringMatching(/remote.*succeeded/i) });
    expect(mocks.az).toHaveBeenCalledOnce();
  });
});
