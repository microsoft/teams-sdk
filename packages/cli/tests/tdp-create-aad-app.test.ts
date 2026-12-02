import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

const calls: RecordedCall[] = [];

vi.mock('../src/utils/http.js', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(
      JSON.stringify({ id: 'obj-id', appId: 'client-id', displayName: 'My Bot' }),
      {
        status: 201,
      }
    );
  }),
}));

import { createAadAppViaTdp, setAgentBlueprintBackendConfiguration, clearAgentBlueprintBackendConfiguration } from '../src/apps/tdp.js';
import { apiFetch } from '../src/utils/http.js';

describe('createAadAppViaTdp', () => {
  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
  });

  it('uses production TDP v2 app creation to make the caller an owner', async () => {
    const app = await createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: undefined,
      signInAudience: 'AzureADMultipleOrgs',
    });

    expect(app).toEqual({ id: 'obj-id', appId: 'client-id', displayName: 'My Bot' });
    expect(calls).toEqual([
      {
        url: 'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/aadapplications',
        method: 'POST',
        body: { displayName: 'My Bot', signInAudience: 'AzureADMultipleOrgs' },
      },
    ]);
  });

  it('falls back to legacy aadapp/v2 when a serviceManagementReference is set', async () => {
    await createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: 'smr-id',
      signInAudience: 'AzureADMultipleOrgs',
    });

    expect(calls).toEqual([
      {
        url: 'https://dev.teams.microsoft.com/api/aadapp/v2',
        method: 'POST',
        body: {
          displayName: 'My Bot',
          signInAudience: 'AzureADMultipleOrgs',
          serviceManagementReference: 'smr-id',
        },
      },
    ]);
  });

  it('preserves the requested sign-in audience on v2', async () => {
    await createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: undefined,
      signInAudience: 'AzureADMyOrg',
    });

    expect(calls[0]!.body).toEqual({ displayName: 'My Bot', signInAudience: 'AzureADMyOrg' });
  });

  it('surfaces a v2 failure without retrying app creation on the legacy API', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));

    await expect(createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: undefined,
      signInAudience: 'AzureADMultipleOrgs',
    })).rejects.toThrow('Failed to create AAD app: 403 Forbidden');
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith(
      'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/aadapplications',
      expect.objectContaining({ method: 'POST' })
    );
  });
});

describe('agent blueprint backend configuration routing', () => {
  const originalEnv = process.env.TEAMS_TDP_DEV;

  beforeEach(() => {
    calls.length = 0;
    vi.clearAllMocks();
    delete process.env.TEAMS_TDP_DEV;
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.TEAMS_TDP_DEV;
    } else {
      process.env.TEAMS_TDP_DEV = originalEnv;
    }
  });

  it('targets production by default', async () => {
    await setAgentBlueprintBackendConfiguration('token', 'bp-id', 'https://example.com/api/messages');

    expect(calls[0]!.url).toBe(
      'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/agentblueprints/bp-id/backendConfiguration'
    );
  });

  it('targets dev-int when TEAMS_TDP_DEV=1, without affecting other TDP calls', async () => {
    process.env.TEAMS_TDP_DEV = '1';
    await setAgentBlueprintBackendConfiguration('token', 'bp-id', 'https://example.com/api/messages');

    expect(calls[0]!.url).toBe(
      'https://dev-int.teams.microsoft.com/cosmictestamer/v1.0/agentblueprints/bp-id/backendConfiguration'
    );

    delete process.env.TEAMS_TDP_DEV;
    await createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: undefined,
      signInAudience: 'AzureADMultipleOrgs',
    });
    expect(calls[1]!.url).toBe('https://dev.teams.microsoft.com/cosmicprodamer/v1.0/aadapplications');
  });

  it('clear also targets dev-int when TEAMS_TDP_DEV=1', async () => {
    process.env.TEAMS_TDP_DEV = '1';
    await clearAgentBlueprintBackendConfiguration('token', 'bp-id');

    expect(calls[0]!.url).toBe(
      'https://dev-int.teams.microsoft.com/cosmictestamer/v1.0/agentblueprints/bp-id/backendConfiguration'
    );
  });
});
