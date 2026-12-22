import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  account: vi.fn(), token: vi.fn(), app: vi.fn(), identity: vi.fn(), aadApp: vi.fn(),
  secret: vi.fn(), destination: vi.fn(), confirm: vi.fn(), write: vi.fn(), json: vi.fn(),
}));
vi.mock('../src/apps/index.js', () => ({
  fetchApp: mocks.app, findBotEntraIdentity: mocks.identity,
  getAadAppByClientId: mocks.aadApp, createClientSecret: mocks.secret,
}));
vi.mock('../src/auth/index.js', () => ({
  getAccount: mocks.account, getTokenSilent: mocks.token, graphScopes: ['graph'],
}));
vi.mock('../src/utils/interactive.js', () => ({ confirmAction: mocks.confirm }));
vi.mock('../src/utils/credential-destination.js', () => ({ resolveCredentialDestination: mocks.destination }));
vi.mock('../src/utils/env.js', () => ({ writeCredentials: mocks.write, outputCredentials: vi.fn() }));
vi.mock('../src/utils/json-output.js', () => ({ outputJson: mocks.json }));
vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({ start: vi.fn().mockReturnThis(), success: vi.fn(), error: vi.fn() }),
}));

import { generateSecret } from '../src/commands/app/auth/secret/generate.js';

beforeEach(() => {
  vi.resetAllMocks();
  mocks.account.mockResolvedValue({ tenantId: 'tenant' });
  mocks.token.mockResolvedValue('graph-token');
  mocks.app.mockResolvedValue({ bots: [{ botId: 'client-id' }] });
  mocks.identity.mockResolvedValue({
    kind: 'application', objectId: 'application-object', applicationId: 'client-id', displayName: 'Normal bot',
  });
  mocks.aadApp.mockResolvedValue({ id: 'application-object', displayName: 'Normal bot' });
  mocks.confirm.mockResolvedValue(true);
  mocks.secret.mockResolvedValue({ secretText: 'new-secret' });
});

describe('app secret identity compatibility', () => {
  it.each([true, false])('rejects AAI secrets before credential prompts, confirmation or writes (json=%s)', async (json) => {
    mocks.identity.mockResolvedValue({
      kind: 'agentIdentity', objectId: 'identity-object', applicationId: 'client-id', displayName: 'Agent',
    });
    await expect(generateSecret({ tdpToken: 'tdp', appId: 'app', interactive: true, json }))
      .rejects.toMatchObject({
        code: 'VALIDATION_CONFLICT',
        message: expect.stringMatching(/agent identity.*client secret/i),
        suggestion: 'Use the parent Blueprint credentials associated with this agentic identity. Check agent.generated.config.json for the parent Blueprint details.',
      });
    expect(mocks.destination).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.secret).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.json).not.toHaveBeenCalled();
  });

  it('still generates an ordinary app secret using its Object ID and emits one JSON result', async () => {
    await generateSecret({ tdpToken: 'tdp', appId: 'app', json: true });
    expect(mocks.secret).toHaveBeenCalledExactlyOnceWith('graph-token', 'application-object');
    expect(mocks.json).toHaveBeenCalledExactlyOnceWith({
      botId: 'client-id', aadAppName: 'Normal bot',
      credentials: { CLIENT_ID: 'client-id', CLIENT_SECRET: 'new-secret', TENANT_ID: 'tenant' },
    });
  });

  it('does not fall back to ordinary secret creation when identity resolution fails', async () => {
    mocks.identity.mockRejectedValue(new Error('Graph forbidden'));
    await expect(generateSecret({ tdpToken: 'tdp', appId: 'app', json: true })).rejects.toThrow('Graph forbidden');
    expect(mocks.secret).not.toHaveBeenCalled();
    expect(mocks.destination).not.toHaveBeenCalled();
  });
});
