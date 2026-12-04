import { beforeEach, describe, expect, it, vi } from 'vitest';

interface RecordedCall {
  url: string;
  method: string;
  body: unknown;
}

const calls: RecordedCall[] = [];
const serviceTreeId = '12345678-1234-1234-1234-123456789abc';
const createdApp = { id: 'obj-id', appId: 'client-id', displayName: 'My Bot' };

vi.mock('../src/utils/http.js', () => ({
  apiFetch: vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({
      url,
      method: init?.method ?? 'GET',
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    return new Response(
      JSON.stringify(createdApp),
      {
        status: 201,
      }
    );
  }),
}));

import { createAadAppViaTdp } from '../src/apps/tdp.js';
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

  it('creates a Service Tree-attributed app through the Microsoft-tenant route', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({
      ...createdApp, signInAudience: 'AzureADMyOrg', serviceManagementReference: serviceTreeId,
    }, { status: 201 }));
    const app = await createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: serviceTreeId,
      signInAudience: 'AzureADMyOrg',
    });

    expect(app).toEqual(createdApp);
    expect(apiFetch).toHaveBeenCalledExactlyOnceWith(
      'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/aadapplications/microsoftTenantBots',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer t', 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          displayName: 'My Bot',
          serviceManagementReference: serviceTreeId,
        }),
      })
    );
  });

  it('rejects a conflicting Service Tree audience without sending a creation request', async () => {
    await expect(createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: serviceTreeId,
      signInAudience: 'AzureADMultipleOrgs',
    })).rejects.toMatchObject({ name: 'CliError', code: 'VALIDATION_CONFLICT' });
    expect(apiFetch).not.toHaveBeenCalled();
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
    })).rejects.toThrow('Failed to create AAD app: 403. Server response: Forbidden');
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith(
      'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/aadapplications',
      expect.objectContaining({ method: 'POST' })
    );
  });

  it.each([400, 403, 404, 429, 500])(
    'preserves a Microsoft-tenant creation HTTP %s failure without retrying or falling back', async status => {
      vi.mocked(apiFetch).mockResolvedValueOnce(new Response('creation rejected', { status }));
      await expect(createAadAppViaTdp('t', 'My Bot', {
        serviceManagementReference: serviceTreeId, signInAudience: 'AzureADMyOrg',
      })).rejects.toMatchObject({
        name: 'CliError', code: 'API_ERROR', statusCode: status,
        message: `Failed to create AAD app: ${status}. Server response: creation rejected`,
      });
      expect(apiFetch).toHaveBeenCalledExactlyOnceWith(
        'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/aadapplications/microsoftTenantBots',
        expect.objectContaining({ method: 'POST' })
      );
    }
  );

  it.each([
    null,
    { ...createdApp, id: '' },
    { ...createdApp, appId: null },
    { ...createdApp, displayName: 42 },
  ])('rejects invalid creation responses rather than continuing provisioning: %j', async body => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(body, { status: 201 }));
    await expect(createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: serviceTreeId, signInAudience: 'AzureADMyOrg',
    })).rejects.toMatchObject({ name: 'CliError', code: 'API_ERROR', statusCode: 201 });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('reports malformed success JSON without retrying a possibly completed creation', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response('{broken', { status: 201 }));
    await expect(createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: serviceTreeId, signInAudience: 'AzureADMyOrg',
    })).rejects.toMatchObject({ name: 'CliError', code: 'API_ERROR', statusCode: 201 });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('does not retry or fall back after an ambiguous connection failure', async () => {
    vi.mocked(apiFetch).mockRejectedValueOnce(new TypeError('connection closed'));
    await expect(createAadAppViaTdp('t', 'My Bot', {
      serviceManagementReference: serviceTreeId, signInAudience: 'AzureADMyOrg',
    })).rejects.toThrow('connection closed');
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});
