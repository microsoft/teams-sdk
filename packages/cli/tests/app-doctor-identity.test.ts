import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  details: vi.fn(), identity: vi.fn(), agent: vi.fn(), blueprint: vi.fn(), fullApp: vi.fn(),
  location: vi.fn(), bot: vi.fn(), discover: vi.fn(), az: vi.fn(), json: vi.fn(),
}));
vi.mock('../src/apps/index.js', () => ({
  fetchAppDetailsV2: mocks.details, findBotEntraIdentity: mocks.identity, getAgentIdentity: mocks.agent,
  getAadAppByClientId: mocks.blueprint, getAadAppFull: mocks.fullApp,
  fetchBot: mocks.bot, getBotLocation: mocks.location, discoverAzureBot: mocks.discover,
  extractDomain: (endpoint: string): string => new URL(endpoint).hostname,
  getBotCommunicationConfiguration: vi.fn().mockResolvedValue(null),
}));
vi.mock('../src/auth/index.js', () => ({
  getAccount: vi.fn().mockResolvedValue({ tenantId: 'tenant' }),
  getTokenSilent: vi.fn().mockResolvedValue('token'), teamsDevPortalScopes: ['tdp'], graphScopes: ['graph'],
}));
vi.mock('../src/utils/az.js', () => ({
  isAzInstalled: vi.fn().mockResolvedValue(true), isAzLoggedIn: vi.fn().mockResolvedValue(true), runAz: mocks.az,
}));
vi.mock('../src/utils/json-output.js', () => ({ outputJson: mocks.json }));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({
    start: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), stop: vi.fn(), error: vi.fn(),
  }),
}));

import { appDoctorCommand } from '../src/commands/app/doctor.js';

interface DiagnosticCheck {
  label: string;
  status: string;
  detail?: string;
}
interface DiagnosticOutput {
  checks: DiagnosticCheck[];
}
async function diagnose(): Promise<DiagnosticCheck[]> {
  await appDoctorCommand.parseAsync(['app', '--json'], { from: 'user' });
  const output: DiagnosticOutput = mocks.json.mock.calls[0]![0];
  return output.checks;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 200 }));
  mocks.details.mockResolvedValue({
    teamsAppId: 'app', appId: 'distinct-manifest', shortName: 'Agent',
    bots: [{ botId: 'aai-application' }], validDomains: ['*.botframework.com', 'example.com'],
    webApplicationInfoId: 'blueprint', webApplicationInfoResource: 'api://botid-aai-application',
  });
  mocks.identity.mockResolvedValue({
    kind: 'agentIdentity', objectId: 'aai-object', applicationId: 'aai-application', displayName: 'Agent',
  });
  mocks.agent.mockResolvedValue({
    id: 'aai-object', appId: 'aai-application', displayName: 'Agent', agentIdentityBlueprintId: 'blueprint',
  });
  mocks.blueprint.mockResolvedValue({
    id: 'blueprint-object', appId: 'blueprint', displayName: 'Blueprint',
    '@odata.type': '#microsoft.graph.agentIdentityBlueprint',
  });
  mocks.fullApp.mockResolvedValue({ passwordCredentials: [] });
  mocks.location.mockResolvedValue('azure');
  mocks.discover.mockResolvedValue({ subscription: 'sub', resourceGroup: 'rg', name: 'custom-bot' });
  mocks.az.mockResolvedValue({ properties: { endpoint: 'https://example.com/api/messages' } });
});

afterEach(() => vi.unstubAllGlobals());

describe('identity-aware app diagnostics', () => {
  it('recognizes the AAI and its Blueprint without ordinary secret checks or false ID mismatch warnings', async () => {
    const checks = await diagnose();
    expect(checks).toContainEqual(expect.objectContaining({ label: 'Agent identity found', status: 'pass' }));
    expect(checks).toContainEqual(expect.objectContaining({ label: 'Parent Blueprint found', status: 'pass' }));
    expect(checks).not.toContainEqual(expect.objectContaining({ label: 'AAD app not found' }));
    expect(checks).not.toContainEqual(expect.objectContaining({ label: 'Bot ID does not match app ID' }));
    expect(checks).not.toContainEqual(expect.objectContaining({ label: 'No client secrets' }));
    expect(checks).toContainEqual(expect.objectContaining({ status: 'warn', detail: expect.stringMatching(/runtime.*not verified/i) }));
    expect(mocks.fullApp).not.toHaveBeenCalled();
    expect(mocks.blueprint).toHaveBeenCalledWith('token', 'blueprint');
  });

  it('flags an AAI SSO manifest that points to the AAI instead of its Blueprint', async () => {
    const details = await mocks.details();
    mocks.details.mockResolvedValue({ ...details, webApplicationInfoId: 'aai-application' });
    expect(await diagnose()).toContainEqual(expect.objectContaining({
      status: 'fail', detail: expect.stringMatching(/Blueprint.*blueprint/),
    }));
  });

  it('distinguishes Graph access failures from a missing ordinary application', async () => {
    mocks.identity.mockRejectedValue(new Error('Graph forbidden'));
    const checks = await diagnose();
    expect(checks).toContainEqual(expect.objectContaining({ status: 'fail', detail: 'Graph forbidden' }));
    expect(checks).not.toContainEqual(expect.objectContaining({ label: 'AAD app not found' }));
  });

  it('preserves ordinary app diagnostics while accepting a distinct Teams manifest ID', async () => {
    mocks.identity.mockResolvedValue({
      kind: 'application', objectId: 'ordinary-object', applicationId: 'aai-application', displayName: 'Normal',
    });
    const details = await mocks.details();
    mocks.details.mockResolvedValue({ ...details, webApplicationInfoId: '' });
    const checks = await diagnose();
    expect(mocks.fullApp).toHaveBeenCalledWith('token', 'ordinary-object');
    expect(checks).toContainEqual(expect.objectContaining({ label: 'No client secrets', status: 'warn' }));
    expect(checks).not.toContainEqual(expect.objectContaining({ label: 'Bot ID does not match app ID' }));
  });
});
