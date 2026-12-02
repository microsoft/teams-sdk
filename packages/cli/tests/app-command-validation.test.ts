import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import type { OrbitApplicationManifest, OrbitAppResponse, OrbitManifestUpdates } from '../src/apps/orbit-types.js';

const mockFetchApp = vi.fn();
const mockFetchBot = vi.fn();
const mockUpdateBot = vi.fn();
const mockUpdateAppDetails = vi.fn();
const mockFetchAppDetailsV2 = vi.fn();
const mockFetchAppDetail = vi.fn();
const mockCreateBot = vi.fn();
const mockCreateAadAppViaTdp = vi.fn();
const mockCreateManifestZip = vi.fn();
const mockImportAppPackage = vi.fn();
const mockSetSocketMode = vi.fn();
const mockGetBotLocation = vi.fn().mockResolvedValue('tm');
const mockDiscoverAzureBot = vi.fn();
const mockGetAzureBotEndpoint = vi.fn();
const mockAzureUpdateEndpoint = vi.fn().mockResolvedValue(undefined);
const mockIsAzInstalled = vi.fn().mockResolvedValue(true);
const mockIsAzLoggedIn = vi.fn().mockResolvedValue(true);
let definitionChanges: OrbitManifestUpdates | undefined;

function orbitProfile(): OrbitAppResponse {
  return {
    appId: 'some-app-id',
    appProfile: { appDetails: { applicationManifest: {
      id: 'aad-object-id', version: '1.0.0', name: { short: 'Existing Name' },
      validDomains: ['*.botframework.com'],
      bots: [{ botId: 'bot-id', scopes: ['personal'] }],
    } } },
  };
}
vi.mock('../src/apps/orbit-api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/apps/orbit-api.js')>(),
  fetchOrbitApp: vi.fn(async () => ({ app: orbitProfile(), etag: '"read"' })),
  updateOrbitApp: vi.fn(async (
    _token: string, _id: string, build: (manifest: OrbitApplicationManifest) => OrbitManifestUpdates
  ) => {
    const app = orbitProfile();
    definitionChanges = build(app.appProfile.appDetails.applicationManifest);
    return { app, etag: '"saved"', changed: true, versionBumped: false };
  }),
}));

vi.mock('../src/apps/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/apps/index.js')>();
  return {
    ...actual,
    fetchApp: mockFetchApp,
    fetchBot: mockFetchBot,
    updateBot: mockUpdateBot,
    updateAppDetails: mockUpdateAppDetails,
    fetchAppDetailsV2: mockFetchAppDetailsV2,
    fetchAppDetail: mockFetchAppDetail,
    showBasicInfoEditor: vi.fn(),
    getBotLocation: mockGetBotLocation,
    createTdpBotHandler: vi.fn().mockReturnValue({
      createBot: mockCreateBot,
    }),
    createAzureBotHandler: vi.fn().mockReturnValue({
      createBot: vi.fn().mockResolvedValue(undefined),
      updateEndpoint: mockAzureUpdateEndpoint,
    }),
    discoverAzureBot: mockDiscoverAzureBot,
    getAzureBotEndpoint: mockGetAzureBotEndpoint,
    uploadIcon: vi.fn(),
    createAadAppViaTdp: mockCreateAadAppViaTdp,
    createClientSecret: vi.fn().mockResolvedValue({ secretText: 'fake-secret-text' }),
    getAadAppByClientId: vi.fn().mockResolvedValue({ id: 'aad-object-id' }),
    createManifestZip: mockCreateManifestZip,
    importAppPackage: mockImportAppPackage,
    setSocketMode: mockSetSocketMode,
    installLink: vi.fn((id: string, tenantId: string) =>
      `https://teams.microsoft.com/l/app/${id}?installAppPackage=true&appTenantId=${tenantId}`
    ),
    portalLink: vi.fn((id: string) => `https://dev.teams.microsoft.com/apps/${id}`),
  };
});

const mockGetAccount = vi.fn().mockResolvedValue({ tenantId: 'fake-tenant-id' });
vi.mock('../src/auth/index.js', () => ({
  getAccount: mockGetAccount,
  getTokenSilent: vi.fn().mockResolvedValue('fake-token'),
  graphScopes: ['https://graph.microsoft.com/.default'],
  teamsDevPortalScopes: ['https://dev.teams.microsoft.com/.default'],
}));

vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({
    start: vi.fn().mockReturnThis(),
    stop: vi.fn(),
    success: vi.fn(),
    error: vi.fn(),
  }),
}));

vi.mock('../src/utils/interactive.js', () => ({
  confirmAction: vi.fn().mockResolvedValue(true),
  isInteractive: vi.fn().mockReturnValue(false),
}));

vi.mock('../src/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock('../src/utils/config.js', () => ({
  getConfig: vi.fn().mockResolvedValue(null),
}));

vi.mock('../src/utils/browser.js', () => ({
  printLinkBanner: vi.fn(),
  openInBrowser: vi.fn(),
}));

vi.mock('../src/utils/az.js', () => ({
  ensureAz: vi.fn(),
  runAz: vi.fn(),
  isAzInstalled: mockIsAzInstalled,
  isAzLoggedIn: mockIsAzLoggedIn,
}));

vi.mock('../src/utils/az-prompts.js', () => ({
  resolveSubscription: vi.fn(),
  resolveResourceGroup: vi.fn(),
  ensureTenantMatch: vi.fn(),
}));

let jsonOutput: unknown = null;
vi.mock('../src/utils/json-output.js', () => ({
  outputJson: vi.fn((data: unknown) => {
    jsonOutput = data;
  }),
}));

const mockExit = vi.spyOn(process, 'exit').mockImplementation((code) => {
  throw new Error(`process.exit(${code})`);
});

afterAll(() => {
  mockExit.mockRestore();
});

describe('shared command validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    jsonOutput = null;
    mockGetAccount.mockResolvedValue({ tenantId: 'fake-tenant-id' });
    mockCreateBot.mockResolvedValue(undefined);
    mockCreateAadAppViaTdp.mockResolvedValue({
      id: 'aad-object-id',
      appId: 'fake-client-id',
      displayName: 'TestAadApp',
    });
    mockCreateManifestZip.mockReturnValue(Buffer.from('fake-zip'));
    mockImportAppPackage.mockResolvedValue({ teamsAppId: 'fake-teams-app-id' });
    mockFetchApp.mockResolvedValue({
      appId: 'aad-object-id',
      appName: 'Test App',
      teamsAppId: 'some-app-id',
      version: '1.0.0',
      updatedAt: null,
      bots: [{ botId: 'bot-id' }],
    });
    mockFetchBot.mockResolvedValue({
      botId: 'bot-id',
      name: 'Test Bot',
      messagingEndpoint: '',
      callingEndpoint: null,
      description: '',
      configuredChannels: ['msteams'],
      isSingleTenant: true,
    });
    mockUpdateBot.mockResolvedValue(undefined);
    mockUpdateAppDetails.mockResolvedValue(undefined);
    mockFetchAppDetailsV2.mockResolvedValue({
      teamsAppId: 'some-app-id',
      appId: 'aad-object-id',
      shortName: 'Existing Name',
      longName: '',
      shortDescription: 'Existing short description',
      longDescription: 'Existing long description',
      version: '1.0.0',
      developerName: 'Existing Developer',
      websiteUrl: 'https://existing.example.com',
      privacyUrl: 'https://existing.example.com/privacy',
      termsOfUseUrl: 'https://existing.example.com/terms',
      manifestVersion: '1.25',
      webApplicationInfoId: '',
      mpnId: '',
      accentColor: '#FFFFFF',
      validDomains: ['*.botframework.com'],
      bots: [{ botId: 'bot-id', scopes: ['personal'] }],
    });
  });

  it('rejects app create names that exceed the short-name limit before auth', async () => {
    const { appCreateCommand } = await import('../src/commands/app/create.js');

    await expect(
      appCreateCommand.parseAsync(['--name', 'x'.repeat(31), '--json'], { from: 'user' })
    ).rejects.toThrow('process.exit(1)');

    expect(jsonOutput).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION_FORMAT',
        message: 'Short name must be 30 characters or less.',
      },
    });
    expect(mockGetAccount).not.toHaveBeenCalled();
  });

  it('rejects app update names that exceed the short-name limit before auth', async () => {
    const { appUpdateCommand } = await import('../src/commands/app/update.js');

    await expect(
      appUpdateCommand.parseAsync(['some-app-id', '--name', 'x'.repeat(31), '--json'], {
        from: 'user',
      })
    ).rejects.toThrow('process.exit(1)');

    expect(jsonOutput).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION_FORMAT',
        message: 'Short name must be 30 characters or less.',
      },
    });
    expect(mockGetAccount).not.toHaveBeenCalled();
  });

  it('uses normalized values throughout app create', async () => {
    const { appCreateCommand } = await import('../src/commands/app/create.js');

    await appCreateCommand.parseAsync(
      [
        '--name',
        '  Test App  ',
        '--endpoint',
        '  https://example.com/api/messages  ',
        '--json',
      ],
      { from: 'user' }
    );

    expect(mockCreateAadAppViaTdp).toHaveBeenCalledWith(
      'fake-token',
      'Test App',
      {
        serviceManagementReference: undefined,
        signInAudience: 'AzureADMultipleOrgs',
      }
    );
    expect(mockCreateManifestZip).toHaveBeenCalledWith(
      expect.objectContaining({
        botName: 'Test App',
        endpoint: 'https://example.com/api/messages',
      })
    );
    expect(mockCreateBot).toHaveBeenCalledWith({
      botId: 'fake-client-id',
      name: 'Test App',
      endpoint: 'https://example.com/api/messages',
    });
    expect(jsonOutput).toEqual(
      expect.objectContaining({
        appName: 'Test App',
        endpoint: 'https://example.com/api/messages',
      })
    );
  });

  it('creates an app with service management reference and myOrg audience', async () => {
    const { appCreateCommand } = await import('../src/commands/app/create.js');

    await appCreateCommand.parseAsync(
      [
        '--name',
        'Service Tree Bot',
        '--endpoint',
        'https://example.com/api/messages',
        '--service-management-reference',
        'service-tree-id',
        '--sign-in-audience',
        'myOrg',
        '--no-secret',
        '--json',
      ],
      { from: 'user' }
    );

    expect(mockCreateAadAppViaTdp).toHaveBeenCalledWith(
      'fake-token',
      'Service Tree Bot',
      {
        serviceManagementReference: 'service-tree-id',
        signInAudience: 'AzureADMyOrg',
      }
    );
    expect(mockCreateManifestZip).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: 'fake-client-id',
        botName: 'Service Tree Bot',
        endpoint: 'https://example.com/api/messages',
      })
    );
    expect(mockImportAppPackage).toHaveBeenCalledWith('fake-token', Buffer.from('fake-zip'));
    expect(mockCreateBot).toHaveBeenCalledWith({
      botId: 'fake-client-id',
      name: 'Service Tree Bot',
      endpoint: 'https://example.com/api/messages',
    });
    expect(jsonOutput).toEqual(
      expect.objectContaining({
        appName: 'Service Tree Bot',
        teamsAppId: 'fake-teams-app-id',
        botId: 'fake-client-id',
        endpoint: 'https://example.com/api/messages',
        botLocation: 'teams-managed',
        secretSkipped: true,
        credentials: {
          CLIENT_ID: 'fake-client-id',
          TENANT_ID: 'fake-tenant-id',
        },
      })
    );
  });

  it('rejects invalid sign-in audience values before auth', async () => {
    const { appCreateCommand } = await import('../src/commands/app/create.js');

    await expect(
      appCreateCommand.parseAsync(
        ['--name', 'Test App', '--sign-in-audience', 'personal', '--json'],
        { from: 'user' }
      )
    ).rejects.toThrow('process.exit(1)');

    expect(jsonOutput).toEqual({
      ok: false,
      error: {
        code: 'VALIDATION_FORMAT',
        message: '--sign-in-audience must be myOrg or multipleOrgs.',
      },
    });
    expect(mockGetAccount).not.toHaveBeenCalled();
  });

  it('uses normalized values throughout app update', async () => {
    const { appUpdateCommand } = await import('../src/commands/app/update.js');

    await appUpdateCommand.parseAsync(
      [
        'some-app-id',
        '--name',
        '  Trimmed Name  ',
        '--endpoint',
        '  https://example.com/api/messages  ',
        '--json',
      ],
      { from: 'user' }
    );

    expect(mockUpdateBot).toHaveBeenCalledWith(
      'fake-token',
      expect.objectContaining({
        messagingEndpoint: 'https://example.com/api/messages',
      })
    );
    expect(definitionChanges).toEqual({
      validDomains: ['*.botframework.com', 'example.com'], name: { short: 'Trimmed Name' },
    });
    expect(mockUpdateAppDetails).not.toHaveBeenCalled();
    expect(jsonOutput).toEqual(
      expect.objectContaining({
        updated: expect.objectContaining({
          endpoint: 'https://example.com/api/messages',
          shortName: 'Trimmed Name',
        }),
      })
    );
  });
});

describe('app create --messaging-mode', () => {
  // Commander keeps parsed option values on the command instance, so load a
  // fresh command per test to keep --messaging-mode from leaking between parses.
  async function freshCreateCommand() {
    vi.resetModules();
    const { appCreateCommand } = await import('../src/commands/app/create.js');
    return appCreateCommand;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    jsonOutput = null;
    mockGetAccount.mockResolvedValue({ tenantId: 'fake-tenant-id' });
    mockCreateBot.mockResolvedValue(undefined);
    mockCreateAadAppViaTdp.mockResolvedValue({
      id: 'aad-object-id',
      appId: 'fake-client-id',
      displayName: 'TestAadApp',
    });
    mockCreateManifestZip.mockReturnValue(Buffer.from('fake-zip'));
    mockImportAppPackage.mockResolvedValue({ teamsAppId: 'fake-teams-app-id' });
    mockSetSocketMode.mockResolvedValue({ configuration: {}, changed: true });
  });

  it('creates a Teams-managed bot without an endpoint and enables socket mode', async () => {
    const command = await freshCreateCommand();

    await command.parseAsync(['--name', 'Socket Bot', '--messaging-mode', 'socket', '--json'], { from: 'user' });

    expect(mockCreateBot).toHaveBeenCalledWith({
      botId: 'fake-client-id',
      name: 'Socket Bot',
      endpoint: undefined,
    });
    expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'fake-client-id', true);
    expect(jsonOutput).toEqual(
      expect.objectContaining({ endpoint: null, socketMode: true })
    );
  });

  it('reports socketModeError in JSON when enabling fails', async () => {
    mockSetSocketMode.mockRejectedValue(new Error('Forbidden'));
    const command = await freshCreateCommand();

    await command.parseAsync(['--name', 'Socket Bot', '--messaging-mode', 'socket', '--json'], { from: 'user' });

    expect(jsonOutput).toEqual(
      expect.objectContaining({
        teamsAppId: 'fake-teams-app-id',
        socketMode: false,
        socketModeError: 'Forbidden',
      })
    );
  });

  it('rejects --messaging-mode socket with --endpoint before auth', async () => {
    const command = await freshCreateCommand();

    await expect(
      command.parseAsync(
        ['--name', 'Bot', '--messaging-mode', 'socket', '--endpoint', 'https://example.com/api/messages', '--json'],
        { from: 'user' }
      )
    ).rejects.toThrow('process.exit(1)');

    expect(jsonOutput).toMatchObject({ ok: false, error: { code: 'VALIDATION_CONFLICT' } });
    expect(mockGetAccount).not.toHaveBeenCalled();
  });

  it('creates an Azure bot without an endpoint and enables socket mode', async () => {
    const { resolveSubscription, resolveResourceGroup } = await import('../src/utils/az-prompts.js');
    vi.mocked(resolveSubscription).mockResolvedValue('sub');
    vi.mocked(resolveResourceGroup).mockResolvedValue('rg');
    const command = await freshCreateCommand();

    await command.parseAsync(
      ['--name', 'Socket Bot', '--messaging-mode', 'socket', '--azure', '--resource-group', 'rg', '--json'],
      { from: 'user' }
    );

    expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'fake-client-id', true);
    expect(jsonOutput).toEqual(
      expect.objectContaining({ botLocation: 'azure', endpoint: null, socketMode: true })
    );
  });

  it('exposes messaging mode in create help', async () => {
    const command = await freshCreateCommand();

    expect(command.helpInformation()).toContain('--messaging-mode <mode>');
  });
});

describe('app get production output', () => {
  async function freshGetCommand() {
    vi.resetModules();
    const { appGetCommand } = await import('../src/commands/app/get.js');
    return appGetCommand;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    jsonOutput = null;
    mockGetAccount.mockResolvedValue({ tenantId: 'fake-tenant-id' });
    mockFetchApp.mockResolvedValue({
      appId: 'aad-object-id',
      appName: 'Test App',
      teamsAppId: 'some-app-id',
    });
    mockFetchAppDetail.mockResolvedValue({
      appDetails: {
        appId: 'aad-object-id',
        teamsAppId: 'some-app-id',
        shortName: 'Test App',
      },
      endpoint: null,
      socketMode: true,
    });
  });

  it.each([true, false, null])('always includes socketMode=%s in JSON', async (socketMode) => {
    mockFetchAppDetail.mockResolvedValueOnce({
      appDetails: {
        appId: 'aad-object-id',
        teamsAppId: 'some-app-id',
        shortName: 'Test App',
      },
      endpoint: null,
      socketMode,
    });
    const command = await freshGetCommand();

    await command.parseAsync(['some-app-id', '--json'], { from: 'user' });

    expect(jsonOutput).toMatchObject({
      socketMode,
      portalLink: 'https://dev.teams.microsoft.com/apps/some-app-id',
      installLink:
        'https://teams.microsoft.com/l/app/some-app-id?installAppPackage=true&appTenantId=fake-tenant-id',
    });
  });

  it('prints a pipe-friendly install link without fetching bot details', async () => {
    const { logger } = await import('../src/utils/logger.js');
    const command = await freshGetCommand();

    await command.parseAsync(['some-app-id', '--install-link'], { from: 'user' });

    expect(logger.info).toHaveBeenCalledExactlyOnceWith(
      'https://teams.microsoft.com/l/app/some-app-id?installAppPackage=true&appTenantId=fake-tenant-id'
    );
    expect(mockFetchAppDetail).not.toHaveBeenCalled();
  });

  it('prints both production links with --web', async () => {
    const { printLinkBanner } = await import('../src/utils/browser.js');
    const command = await freshGetCommand();

    await command.parseAsync(['some-app-id', '--web'], { from: 'user' });

    expect(printLinkBanner).toHaveBeenCalledWith(
      'Install in Teams',
      'https://teams.microsoft.com/l/app/some-app-id?installAppPackage=true&appTenantId=fake-tenant-id'
    );
    expect(printLinkBanner).toHaveBeenCalledWith(
      'Developer Portal',
      'https://dev.teams.microsoft.com/apps/some-app-id'
    );
  });
});

describe('app update --messaging-mode', () => {
  async function freshUpdateCommand() {
    vi.resetModules();
    const { appUpdateCommand } = await import('../src/commands/app/update.js');
    return appUpdateCommand;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    jsonOutput = null;
    mockGetAccount.mockResolvedValue({ tenantId: 'fake-tenant-id' });
    mockGetBotLocation.mockResolvedValue('tm');
    mockFetchApp.mockResolvedValue({
      appId: 'aad-object-id',
      appName: 'Test App',
      teamsAppId: 'some-app-id',
      version: '1.0.0',
      updatedAt: null,
      bots: [{ botId: 'bot-id' }],
    });
    mockFetchBot.mockResolvedValue({
      botId: 'bot-id',
      name: 'Test Bot',
      messagingEndpoint: 'https://old.example.com/api/messages',
      callingEndpoint: null,
      description: '',
      configuredChannels: ['msteams'],
      isSingleTenant: true,
    });
    mockFetchAppDetailsV2.mockResolvedValue({
      teamsAppId: 'some-app-id',
      version: '1.0.0',
      validDomains: [],
      bots: [{ botId: 'bot-id', scopes: ['personal'] }],
    });
    mockSetSocketMode.mockResolvedValue({ configuration: {}, changed: true });
  });

  it('enables socket mode with --messaging-mode socket', async () => {
    const command = await freshUpdateCommand();

    await command.parseAsync(['some-app-id', '--messaging-mode', 'socket', '--json'], { from: 'user' });

    expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'bot-id', true);
    expect(mockUpdateBot).not.toHaveBeenCalled();
    expect(jsonOutput).toMatchObject({
      teamsAppId: 'some-app-id',
      botId: 'bot-id',
      updated: { socketMode: true },
    });
  });

  it('disables socket mode with --messaging-mode http', async () => {
    const command = await freshUpdateCommand();

    await command.parseAsync(['some-app-id', '--messaging-mode', 'http', '--json'], { from: 'user' });

    expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'bot-id', false);
    expect(jsonOutput).toMatchObject({ updated: { socketMode: false } });
    expect(jsonOutput).not.toHaveProperty('needsEndpoint');
  });

  it('reports needsEndpoint in JSON when switching to HTTP without an endpoint', async () => {
    mockFetchBot.mockResolvedValue({
      botId: 'bot-id',
      name: 'Test Bot',
      messagingEndpoint: '',
      callingEndpoint: null,
      description: '',
      configuredChannels: ['msteams'],
      isSingleTenant: true,
    });
    const command = await freshUpdateCommand();

    await command.parseAsync(['some-app-id', '--messaging-mode', 'http', '--json'], { from: 'user' });

    expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'bot-id', false);
    expect(jsonOutput).toMatchObject({ updated: { socketMode: false }, needsEndpoint: true });
  });

  it('sets the endpoint before switching to HTTP with --messaging-mode http --endpoint', async () => {
    const command = await freshUpdateCommand();

    await command.parseAsync(
      ['some-app-id', '--messaging-mode', 'http', '--endpoint', 'https://new.example.com/api/messages', '--json'],
      { from: 'user' }
    );

    expect(mockUpdateBot).toHaveBeenCalledWith(
      'fake-token',
      expect.objectContaining({ messagingEndpoint: 'https://new.example.com/api/messages' })
    );
    expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'bot-id', false);
    expect(mockUpdateBot.mock.invocationCallOrder[0]).toBeLessThan(
      mockSetSocketMode.mock.invocationCallOrder[0]
    );
    expect(jsonOutput).toMatchObject({
      updated: { endpoint: 'https://new.example.com/api/messages', socketMode: false },
    });
  });

  it('does not change messaging mode for --endpoint alone', async () => {
    const command = await freshUpdateCommand();

    await command.parseAsync(
      ['some-app-id', '--endpoint', 'https://new.example.com/api/messages', '--json'],
      { from: 'user' }
    );

    expect(mockSetSocketMode).not.toHaveBeenCalled();
  });

  it('rejects an invalid --messaging-mode value before auth', async () => {
    const command = await freshUpdateCommand();

    await expect(
      command.parseAsync(['some-app-id', '--messaging-mode', 'websocket', '--json'], { from: 'user' })
    ).rejects.toThrow('process.exit(1)');

    expect(jsonOutput).toMatchObject({ ok: false, error: { code: 'VALIDATION_FORMAT' } });
    expect(mockGetAccount).not.toHaveBeenCalled();
  });

  it('rejects --messaging-mode socket with --endpoint before auth', async () => {
    const command = await freshUpdateCommand();

    await expect(
      command.parseAsync(
        ['some-app-id', '--messaging-mode', 'socket', '--endpoint', 'https://new.example.com/api/messages', '--json'],
        { from: 'user' }
      )
    ).rejects.toThrow('process.exit(1)');

    expect(jsonOutput).toMatchObject({ ok: false, error: { code: 'VALIDATION_CONFLICT' } });
    expect(mockGetAccount).not.toHaveBeenCalled();
  });

  it('exposes messaging mode in update help', async () => {
    const command = await freshUpdateCommand();

    expect(command.helpInformation()).toContain('--messaging-mode <mode>');
  });

  describe('Azure bots', () => {
    const azureContext = {
      subscription: 'sub-id',
      resourceGroup: 'rg',
      region: 'global',
      tenantId: 'fake-tenant-id',
      name: 'my-azure-bot',
    };

    beforeEach(() => {
      mockGetBotLocation.mockResolvedValue('azure');
      mockFetchBot.mockRejectedValue(new Error('Not found'));
      mockDiscoverAzureBot.mockResolvedValue(azureContext);
      mockGetAzureBotEndpoint.mockResolvedValue('https://azure.example.com/api/messages');
      mockIsAzInstalled.mockResolvedValue(true);
      mockIsAzLoggedIn.mockResolvedValue(true);
    });

    it('enables socket mode without touching Azure', async () => {
      const command = await freshUpdateCommand();

      await command.parseAsync(['some-app-id', '--messaging-mode', 'socket', '--json'], { from: 'user' });

      expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'bot-id', true);
      expect(mockDiscoverAzureBot).not.toHaveBeenCalled();
      expect(mockAzureUpdateEndpoint).not.toHaveBeenCalled();
      expect(jsonOutput).toMatchObject({ botId: 'bot-id', updated: { socketMode: true } });
    });

    it('saves the Azure endpoint before switching to HTTP', async () => {
      const command = await freshUpdateCommand();
      const order: string[] = [];
      mockAzureUpdateEndpoint.mockImplementationOnce(async () => {
        order.push('endpoint');
      });
      mockSetSocketMode.mockImplementationOnce(async () => {
        order.push('mode');
        return { configuration: {}, changed: true };
      });

      await command.parseAsync(
        ['some-app-id', '--messaging-mode', 'http', '--endpoint', 'https://new.example.com/api/messages', '--json'],
        { from: 'user' }
      );

      expect(mockAzureUpdateEndpoint).toHaveBeenCalledWith('bot-id', 'https://new.example.com/api/messages');
      expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'bot-id', false);
      expect(order).toEqual(['endpoint', 'mode']);
      expect(jsonOutput).not.toHaveProperty('needsEndpoint');
    });

    it('does not switch to HTTP when the Azure endpoint update fails', async () => {
      const command = await freshUpdateCommand();
      mockAzureUpdateEndpoint.mockRejectedValueOnce(new Error('az failed'));

      await expect(
        command.parseAsync(
          ['some-app-id', '--messaging-mode', 'http', '--endpoint', 'https://new.example.com/api/messages', '--json'],
          { from: 'user' }
        )
      ).rejects.toThrow('process.exit(1)');

      expect(mockSetSocketMode).not.toHaveBeenCalled();
    });

    it('flags needsEndpoint when the Azure bot has no endpoint', async () => {
      mockGetAzureBotEndpoint.mockResolvedValue(null);
      const command = await freshUpdateCommand();

      await command.parseAsync(['some-app-id', '--messaging-mode', 'http', '--json'], { from: 'user' });

      expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'bot-id', false);
      expect(jsonOutput).toMatchObject({ needsEndpoint: true, updated: { socketMode: false } });
    });

    it('switches to HTTP without az and omits needsEndpoint when az is unavailable', async () => {
      mockIsAzInstalled.mockResolvedValue(false);
      const command = await freshUpdateCommand();

      await command.parseAsync(['some-app-id', '--messaging-mode', 'http', '--json'], { from: 'user' });

      expect(mockDiscoverAzureBot).not.toHaveBeenCalled();
      expect(mockSetSocketMode).toHaveBeenCalledWith('fake-token', 'bot-id', false);
      expect(jsonOutput).not.toHaveProperty('needsEndpoint');
    });
  });
});
