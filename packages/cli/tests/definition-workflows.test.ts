import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppProfileResponse, ManifestPatchOperation, RscPermissionEntry } from '../src/apps/types.js';
import type { Command } from 'commander';
import { showBasicInfoEditor } from '../src/apps/basic-info.js';
import { toAppDetails } from '../src/apps/api.js';
import { addRscPermissions, removeRscPermissions, setRscPermissions } from '../src/commands/app/rsc/actions.js';
import { getCachedAppDetails, invalidateAppDetails, setCachedAppDetails } from '../src/apps/app-details-cache.js';

const mocks = vi.hoisted(() => ({
  outputJson: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  warn: vi.fn(),
  select: vi.fn(),
  input: vi.fn(),
  checkbox: vi.fn(),
  confirm: vi.fn(),
}));
vi.mock('../src/utils/icon.js', () => ({
  readAndValidateIcon: () => ({ buffer: Buffer.from('image-bytes') }),
}));
vi.mock('../src/auth/index.js', () => ({
  getAccount: async () => ({ tenantId: 'tenant-id' }),
  getTokenSilent: async () => 'app-token',
  teamsDevPortalScopes: ['https://dev.teams.microsoft.com/AppDefinitions.ReadWrite'],
}));
vi.mock('@inquirer/prompts', async importOriginal => ({
  ...await importOriginal<typeof import('@inquirer/prompts')>(),
  select: mocks.select, input: mocks.input, checkbox: mocks.checkbox, confirm: mocks.confirm, search: vi.fn(),
}));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: mocks.info, warn: mocks.warn, error: mocks.error, debug: vi.fn() },
}));
vi.mock('../src/utils/json-output.js', () => ({ outputJson: mocks.outputJson }));
vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({
    start() { return this; }, stop: vi.fn(), success: vi.fn(), error: vi.fn(),
  }),
}));
vi.mock('nanospinner', () => ({
  createSpinner: () => ({
    start() { return this; }, stop: vi.fn(), success: vi.fn(), error: vi.fn(),
  }),
}));

function profile(): AppProfileResponse {
  return {
    appId: 'resource-id',
    appProfile: {
      appDetails: {
        applicationManifest: {
          id: 'manifest-id', version: '1.0.0', manifestVersion: '1.25',
          name: { short: 'Old name', full: 'Full name' },
          description: { short: 'Short description', full: 'Full description' },
          developer: { name: 'Developer', websiteUrl: 'https://example.com' },
          bots: [
            { botId: 'bot-id', scopes: ['personal'], supportsFiles: true },
            { botId: 'second-bot', scopes: ['team'] },
          ],
          staticTabs: [
            { entityId: 'conversations', scopes: ['personal'] },
            { entityId: 'about', scopes: ['personal'] },
            { entityId: 'custom-tab', scopes: ['personal'], contentUrl: 'https://example.com/tab' },
          ],
          webApplicationInfo: { id: 'sso-id', resource: 'api://existing', future: true },
          authorization: { permissions: { resourceSpecific: [], orgWide: ['preserve'] } },
        },
        firstPartySettings: { keywords: ['preserve'] },
      },
    },
  };
}

describe('app definition workflows', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const baseUrl = 'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/apps/resource-id';
  let operations: ManifestPatchOperation[];
  let appUpdateCommand: Command;

  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    ({ appUpdateCommand } = await import('../src/commands/app/update.js'));
    operations = [];
    invalidateAppDetails();
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url).startsWith(`${baseUrl}/assets/`)) {
        expect(init?.method).toBe('POST');
        expect(init?.body).toBeInstanceOf(FormData);
        return new Response(null, { status: 200 });
      }
      expect(url).toBe(baseUrl);
      if (init?.method === 'PATCH') {
        expect(new Headers(init.headers).get('If-Match')).toBe('"current"');
        expect(typeof init.body).toBe('string');
        operations = JSON.parse(String(init.body));
        const saved = profile();
        saved.appProfile.appDetails.applicationManifest.version = '1.0.1';
        saved.appProfile.appDetails.applicationManifest.name = { short: 'Saved name' };
        return Response.json(saved, { headers: { ETag: '"saved"' } });
      }
      expect(init?.method).toBe('GET');
      return Response.json(profile(), { headers: { ETag: '"current"' } });
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it('updates metadata, SSO, and scopes with one PATCH and one version bump', async () => {
    await appUpdateCommand.parseAsync([
      'resource-id', '--name', 'New name', '--web-app-info-resource', 'api://new',
      '--scopes', 'team', '--json',
    ], { from: 'user' });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(operations).toContainEqual({ op: 'replace', path: '/applicationManifest/name/short', value: 'New name' });
    expect(operations).toContainEqual({
      op: 'replace', path: '/applicationManifest/webApplicationInfo/resource', value: 'api://new',
    });
    const bots = operations.find(operation => operation.path === '/applicationManifest/bots');
    expect(bots).toEqual({ op: 'replace', path: '/applicationManifest/bots', value: [
      { botId: 'bot-id', scopes: ['team'], supportsFiles: true },
      { botId: 'second-bot', scopes: ['team'] },
    ] });
    expect(operations).toContainEqual({
      op: 'replace', path: '/applicationManifest/staticTabs',
      value: [
        { entityId: 'about', scopes: ['personal'] },
        { entityId: 'custom-tab', scopes: ['personal'], contentUrl: 'https://example.com/tab' },
      ],
    });
    expect(operations.filter(operation => operation.path === '/applicationManifest/version')).toEqual([
      { op: 'replace', path: '/applicationManifest/version', value: '1.0.1' },
    ]);
    expect(mocks.outputJson).toHaveBeenCalledWith({
      teamsAppId: 'resource-id',
      updated: { shortName: 'New name', scopes: ['team'], webApplicationInfoResource: 'api://new', version: '1.0.1' },
      needsReinstall: true,
    });
    expect(mocks.info).not.toHaveBeenCalled();
  });

  it('keeps explicit version output without an automatic reinstall flag', async () => {
    await appUpdateCommand.parseAsync(['resource-id', '--version', '2.0.0', '--json'], { from: 'user' });
    expect(operations).toEqual([{ op: 'replace', path: '/applicationManifest/version', value: '2.0.0' }]);
    expect(mocks.outputJson).toHaveBeenCalledWith({
      teamsAppId: 'resource-id', updated: { version: '2.0.0' },
    });
  });

  it('does not PATCH an unchanged name or emit a version bump', async () => {
    await appUpdateCommand.parseAsync(['resource-id', '--name', 'Old name', '--json'], { from: 'user' });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(mocks.outputJson).toHaveBeenCalledWith({
      teamsAppId: 'resource-id', updated: { shortName: 'Old name' },
    });
  });

  it('uses the nested updater in the basic-info editor and returns server details', async () => {
    setCachedAppDetails('resource-id', toAppDetails(profile()));
    mocks.select.mockResolvedValueOnce('shortName').mockResolvedValueOnce('back');
    mocks.input.mockResolvedValue('New name');
    const details = await showBasicInfoEditor(toAppDetails(profile()), 'app-token');
    expect(operations).toContainEqual({
      op: 'replace', path: '/applicationManifest/name/short', value: 'New name',
    });
    expect(details.shortName).toBe('Saved name');
    expect(getCachedAppDetails('resource-id')).toBeUndefined();
  });

  it('adds RSC permissions from the current manifest in one protected update', async () => {
    const permission = { name: 'Permission.Group', type: 'Application' as const };
    const result = await addRscPermissions('app-token', 'resource-id', [permission, permission]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(operations).toContainEqual({
      op: 'replace', path: '/applicationManifest/authorization/permissions/resourceSpecific', value: [permission],
    });
    expect(result.added).toEqual([permission]);
    expect(result.skipped).toEqual([permission]);
    expect(result.updateResult?.versionBumped).toBe(true);
  });

  it('reads once and avoids PATCH when removing an absent permission', async () => {
    const result = await removeRscPermissions('app-token', 'resource-id', ['Absent.Group']);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(result).toEqual({ removed: [], notFound: ['Absent.Group'], updateResult: undefined });
  });

  it('does not open the update menu with blank details after a failed profile read', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ errorMessage: 'Read denied' }, { status: 403 }));
    const { showUpdateMenu } = await import('../src/commands/app/update.js');
    await expect(showUpdateMenu({ teamsAppId: 'resource-id' }, 'app-token'))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it('sets RSC permissions with a diff from the same protected read', async () => {
    const permission = { name: 'TeamSettings.ReadWrite.Group', type: 'Application' as const };
    const result = await setRscPermissions('app-token', 'resource-id', [permission], { catalogOnly: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.diff).toEqual({ added: [permission], removed: [], unchanged: [], final: [permission] });
  });

  describe('interactive RSC concurrency', () => {
    const keep: RscPermissionEntry = { name: 'TeamSettings.ReadWrite.Group', type: 'Application' };
    const remove: RscPermissionEntry = { name: 'ChannelMessage.Read.Group', type: 'Application' };
    const add: RscPermissionEntry = { name: 'TeamMember.Read.Group', type: 'Application' };

    async function edit(
      initial: RscPermissionEntry[],
      fresh: RscPermissionEntry[],
      selected: RscPermissionEntry[]
    ): Promise<void> {
      const displayed = profile();
      displayed.appProfile.appDetails.applicationManifest.authorization = {
        permissions: { resourceSpecific: initial.map(permission => ({ ...permission })) },
      };
      const latest = profile();
      latest.appProfile.appDetails.applicationManifest.authorization = {
        permissions: { resourceSpecific: fresh.map(permission => ({ ...permission })), orgWide: ['preserve'] },
      };
      fetchMock
        .mockResolvedValueOnce(Response.json(displayed))
        .mockResolvedValueOnce(Response.json(latest, { headers: { ETag: '"current"' } }));
      mocks.select.mockResolvedValueOnce('Team').mockResolvedValueOnce('back');
      mocks.checkbox.mockResolvedValueOnce(selected);
      mocks.confirm.mockResolvedValueOnce(true);
      const { showRscMenu } = await import('../src/commands/app/rsc/index.js');
      await showRscMenu({
        teamsAppId: 'resource-id', appId: 'manifest-id', appName: 'Test',
        version: '1.0.0', updatedAt: null,
      }, 'app-token');
    }

    it.each([
      { name: 'ChatMessage.Read.Chat', type: 'Application' as const },
      { name: 'CustomPermission.Group', type: 'Application' as const },
      { name: 'ChannelMessage.Read.Group', type: 'Delegated' as const },
    ])('preserves a concurrent addition of $name / $type', async concurrent => {
      await edit([keep, remove], [keep, remove, concurrent], [keep, add]);
      expect(operations).toContainEqual({
        op: 'replace', path: '/applicationManifest/authorization/permissions/resourceSpecific',
        value: [keep, concurrent, add],
      });
      expect(operations.some(operation => operation.path.endsWith('/orgWide'))).toBe(false);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('does not restore an unchanged selection removed concurrently', async () => {
      await edit([keep, remove], [remove], [keep, add]);
      expect(operations).toContainEqual({
        op: 'replace', path: '/applicationManifest/authorization/permissions/resourceSpecific',
        value: [add],
      });
    });

    it('does not PATCH when another editor already applied the selected delta', async () => {
      await edit([keep, remove], [keep, add], [keep, add]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(operations).toEqual([]);
    });

    it('does not write or reread when the selection is unchanged', async () => {
      await edit([keep], [keep, add], [keep]);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(operations).toEqual([]);
    });
  });

  it('adds personal scope and the Copilot declaration together', async () => {
    await appUpdateCommand.parseAsync(['resource-id', '--scopes', 'copilot', '--json'], { from: 'user' });
    expect(operations).toContainEqual({
      op: 'add', path: '/applicationManifest/copilotAgents',
      value: { customEngineAgents: [{ type: 'bot', id: 'bot-id' }] },
    });
    expect(mocks.outputJson).toHaveBeenCalledWith(expect.objectContaining({
      updated: expect.objectContaining({ scopes: ['personal', 'copilot'] }),
    }));
  });

  it.each([
    { scopes: 'personal,team', agents: { declarativeAgents: [{ id: 'agents/declarative.json' }] } },
    { scopes: 'personal,team', agents: {
      customEngineAgents: [{ type: 'bot', id: 'another-bot', functionsAs: 'agent' }],
    } },
    { scopes: 'personal,copilot', agents: {
      declarativeAgents: [{ id: 'agents/declarative.json' }],
      customEngineAgents: [
        { type: 'bot', id: 'bot-id', disclaimers: { text: 'Keep me' }, functionsAs: 'agent' },
        { type: 'bot', id: 'another-bot', agenticUserTemplateId: 'template-id' },
      ],
    } },
  ])('does not rewrite unrelated or already configured agents for $scopes', async ({ scopes, agents }) => {
    const app = profile();
    app.appProfile.appDetails.applicationManifest.copilotAgents = agents;
    fetchMock.mockResolvedValueOnce(Response.json(app, { headers: { ETag: '"current"' } }));
    await appUpdateCommand.parseAsync(['resource-id', '--scopes', scopes, '--json'], { from: 'user' });
    expect(operations.some(operation => operation.path.startsWith('/applicationManifest/copilotAgents'))).toBe(false);
    expect(app.appProfile.appDetails.applicationManifest.copilotAgents).toEqual(agents);
  });

  it('rejects adding Copilot to a declarative-agent app without writing', async () => {
    const app = profile();
    app.appProfile.appDetails.applicationManifest.copilotAgents = {
      declarativeAgents: [{ id: 'existing', file: 'agents/declarative.json' }],
    };
    const original = structuredClone(app);
    fetchMock.mockResolvedValueOnce(Response.json(app, { headers: { ETag: '"current"' } }));
    const { updateAppDefinition } = await import('../src/apps/api.js');
    const { buildDefinitionScopeUpdates } = await import('../src/apps/definition.js');
    await expect(updateAppDefinition('app-token', 'resource-id',
      manifest => buildDefinitionScopeUpdates(manifest, ['copilot'])))
      .rejects.toMatchObject({
        code: 'VALIDATION_CONFLICT',
        message: 'Cannot enable Copilot scope for this bot because the app already contains a declarative agent. Keep the existing declarative agent and omit Copilot from this bot’s scopes, or use a separate Teams app for the custom-engine agent.',
      });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(operations).toEqual([]);
    expect(app).toEqual(original);
  });

  it.each([
    ['--color-icon', 'color.png'],
    ['--endpoint', 'https://example.com/api/messages'],
    ['--messaging-mode', 'socket'],
  ])('rejects incompatible Copilot scopes before mutating %s', async (flag, value) => {
    const app = profile();
    app.appProfile.appDetails.applicationManifest.copilotAgents = {
      declarativeAgents: [{ id: 'existing', file: 'agents/declarative.json' }],
    };
    fetchMock.mockResolvedValueOnce(Response.json(app, { headers: { ETag: '"current"' } }));
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    try {
      await expect(appUpdateCommand.parseAsync([
        'resource-id', '--scopes', 'copilot', flag, value, '--json',
      ], { from: 'user' })).rejects.toThrow('exit');
      expect(mocks.outputJson).toHaveBeenCalledWith({
        ok: false,
        error: {
          code: 'VALIDATION_CONFLICT',
          message: expect.stringContaining('app already contains a declarative agent'),
        },
      });
      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(baseUrl, expect.objectContaining({ method: 'GET' }));
    } finally { exit.mockRestore(); }
  });

  it('allows adding Copilot when existing agent lists are null or empty', async () => {
    const app = profile();
    app.appProfile.appDetails.applicationManifest.copilotAgents = {
      declarativeAgents: null, customEngineAgents: [],
    };
    fetchMock.mockResolvedValueOnce(Response.json(app, { headers: { ETag: '"current"' } }));
    await appUpdateCommand.parseAsync(['resource-id', '--scopes', 'copilot', '--json'], { from: 'user' });
    expect(operations.filter(operation => operation.path.startsWith('/applicationManifest/copilotAgents'))).toEqual([
      { op: 'replace', path: '/applicationManifest/copilotAgents/customEngineAgents',
        value: [{ type: 'bot', id: 'bot-id' }] },
    ]);
  });

  it.each([true, false])('removes only the selected bot when disabling Copilot (has sibling: %s)', async hasSibling => {
    const app = profile();
    const sibling = { type: 'bot', id: 'another-bot', functionsAs: 'agent' };
    app.appProfile.appDetails.applicationManifest.copilotAgents = {
      declarativeAgents: [{ id: 'agents/declarative.json' }],
      customEngineAgents: [{ type: 'bot', id: 'BOT-ID', disclaimers: { text: 'Managed bot' } },
        ...(hasSibling ? [sibling] : [])],
      futureMetadata: { keep: true },
    };
    fetchMock.mockResolvedValueOnce(Response.json(app, { headers: { ETag: '"current"' } }));
    await appUpdateCommand.parseAsync(['resource-id', '--scopes', 'personal,team', '--json'], { from: 'user' });
    expect(operations.filter(operation => operation.path.startsWith('/applicationManifest/copilotAgents'))).toEqual([
      hasSibling
        ? { op: 'replace', path: '/applicationManifest/copilotAgents/customEngineAgents', value: [sibling] }
        : { op: 'remove', path: '/applicationManifest/copilotAgents/customEngineAgents' },
    ]);
  });

  it.each([undefined, null])('removes the sole managed agent block (declarative agents: %s)', async declarativeAgents => {
    const app = profile();
    app.appProfile.appDetails.applicationManifest.copilotAgents = {
      declarativeAgents,
      customEngineAgents: [{ type: 'bot', id: 'bot-id' }],
    };
    fetchMock.mockResolvedValueOnce(Response.json(app, { headers: { ETag: '"current"' } }));
    await appUpdateCommand.parseAsync(['resource-id', '--scopes', 'personal,team', '--json'], { from: 'user' });
    expect(operations).toContainEqual({ op: 'remove', path: '/applicationManifest/copilotAgents' });
  });

  it.each([false, true])('keeps the scope menu open after failure (conflict: %s)', async conflict => {
    const app = profile();
    if (conflict) {
      app.appProfile.appDetails.applicationManifest.copilotAgents = {
        declarativeAgents: [{ id: 'existing', file: 'agent.json' }],
      };
    }
    const apps = await import('../src/apps/index.js');
    const location = vi.spyOn(apps, 'getBotLocation').mockResolvedValue('azure');
    const communication = vi.spyOn(apps, 'getBotCommunicationConfiguration').mockResolvedValue(null);
    fetchMock.mockImplementation(async (_url, init) => init?.method === 'PATCH'
      ? Response.json({ errorMessage: 'The app changed' }, { status: 412 })
      : Response.json(app, { headers: { ETag: '"current"' } }));
    mocks.select.mockResolvedValueOnce('edit-scopes').mockResolvedValueOnce('back');
    mocks.checkbox.mockResolvedValueOnce(['personal', 'copilot']);
    try {
      const { showUpdateMenu } = await import('../src/commands/app/update.js');
      await showUpdateMenu({ teamsAppId: 'resource-id' }, 'app-token');
      expect(mocks.select).toHaveBeenCalledTimes(2);
      expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining(
        conflict ? 'app already contains a declarative agent' : 'The app changed'));
      expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(conflict ? 0 : 1);
      if (!conflict) expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining('latest app definition'));
    } finally {
      location.mockRestore();
      communication.mockRestore();
    }
  });

  it('uploads both icons then applies definition changes with one version bump', async () => {
    await appUpdateCommand.parseAsync([
      'resource-id', '--name', 'New name', '--color-icon', 'color.png', '--outline-icon', 'outline.png', '--json',
    ], { from: 'user' });

    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [`${baseUrl}/assets/color`, 'POST'],
      [`${baseUrl}/assets/outline`, 'POST'],
      [baseUrl, 'GET'],
      [baseUrl, 'PATCH'],
    ]);
    expect(operations.filter(operation => operation.path === '/applicationManifest/version')).toEqual([
      { op: 'replace', path: '/applicationManifest/version', value: '1.0.1' },
    ]);
    expect(mocks.outputJson).toHaveBeenCalledWith({
      teamsAppId: 'resource-id',
      updated: { shortName: 'New name', colorIcon: true, outlineIcon: true, version: '1.0.1' },
      needsReinstall: true,
    });
  });

  it('bumps an icon-only update even if the returned manifest is otherwise unchanged', async () => {
    await appUpdateCommand.parseAsync([
      'resource-id', '--color-icon', 'color.png', '--json',
    ], { from: 'user' });
    expect(operations).toEqual([{ op: 'replace', path: '/applicationManifest/version', value: '1.0.1' }]);
  });

  it('keeps an explicit version with icon updates without an automatic reinstall flag', async () => {
    await appUpdateCommand.parseAsync([
      'resource-id', '--outline-icon', 'outline.png', '--version', '2.0.0', '--json',
    ], { from: 'user' });
    expect(operations).toEqual([{ op: 'replace', path: '/applicationManifest/version', value: '2.0.0' }]);
    expect(mocks.outputJson).toHaveBeenCalledWith({
      teamsAppId: 'resource-id', updated: { outlineIcon: true, version: '2.0.0' },
    });
  });

  describe('partial icon uploads', () => {
    function rejectUpload(type: 'color' | 'outline'): void {
      const respond = fetchMock.getMockImplementation();
      if (!respond) throw new Error('Expected HTTP fixture.');
      fetchMock.mockImplementation(async (url, init) => {
        if (String(url).endsWith(`/assets/${type}`)) {
          return Response.json({ errorMessage: `${type} upload denied` }, { status: 403 });
        }
        return respond(url, init);
      });
    }

    async function run(interactive: boolean, version?: string): Promise<void> {
      if (!interactive) {
        await appUpdateCommand.parseAsync([
          'resource-id', '--name', 'Pending name', '--scopes', 'team',
          '--color-icon', 'color.png', '--outline-icon', 'outline.png', '--json',
          ...(version ? ['--version', version] : []),
        ], { from: 'user' });
        return;
      }
      const app = profile();
      app.appProfile.appDetails.applicationManifest.bots = [];
      fetchMock.mockResolvedValueOnce(Response.json(app, { headers: { ETag: '"current"' } }));
      mocks.select.mockResolvedValueOnce('edit-icons').mockResolvedValueOnce('back');
      mocks.input.mockResolvedValueOnce('color.png').mockResolvedValueOnce('outline.png');
      const { showUpdateMenu } = await import('../src/commands/app/update.js');
      await showUpdateMenu({ teamsAppId: 'resource-id' }, 'app-token');
    }

    it.each([false, true])('reports partial persistence without a recovery PATCH after outline fails (interactive: %s)', async interactive => {
      rejectUpload('outline');
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
      try {
        if (interactive) {
          await run(true);
          expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('outline upload denied'));
          expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining('this command was not rolled back'));
          expect(mocks.select).toHaveBeenCalledTimes(2);
        } else {
          await expect(run(false)).rejects.toThrow('exit');
        }
        expect(operations).toEqual([]);
        expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
        if (!interactive) {
          expect(mocks.outputJson).toHaveBeenCalledExactlyOnceWith({
            ok: false, error: {
              code: 'API_ERROR', message: expect.stringContaining('outline upload denied'),
              suggestion: 'Read the latest app definition and try again. Icon changes may already be saved; this command was not rolled back.',
            },
          });
        }
      } finally { exit.mockRestore(); }
    });

    it.each([
      { interactive: false, transport: false },
      { interactive: true, transport: false },
      { interactive: false, transport: true },
      { interactive: true, transport: true },
    ])('reports successful uploads followed by failed finalization: $interactive / $transport', async ({ interactive, transport }) => {
      const respond = fetchMock.getMockImplementation();
      if (!respond) throw new Error('Expected HTTP fixture.');
      fetchMock.mockImplementation(async (url, init) => {
        if (init?.method === 'PATCH') {
          if (transport) throw new TypeError('Connection interrupted');
          return Response.json({ errorMessage: 'Version conflict' }, { status: 412 });
        }
        return respond(url, init);
      });
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
      try {
        const request = run(interactive);
        if (interactive) {
          await request;
          expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('definition/version update'));
          expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining(
            'Read the latest app definition and try again. Icon changes may already be saved; this command was not rolled back.'));
          expect(mocks.select).toHaveBeenCalledTimes(2);
        } else {
          await expect(request).rejects.toThrow('exit');
          expect(mocks.outputJson).toHaveBeenCalledWith({
            ok: false, error: {
              code: 'API_ERROR', message: expect.stringContaining(transport ? 'Connection interrupted' : 'Version conflict'),
              suggestion: 'Read the latest app definition and try again. Icon changes may already be saved; this command was not rolled back.',
            },
          });
        }
        expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
        expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/assets/'))).toHaveLength(2);
      } finally { exit.mockRestore(); }
    });

    it('warns about potential persistence and does not continue if color fails first', async () => {
      rejectUpload('color');
      await run(true);
      expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('color icon upload'));
      expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining(
        'Read the latest app definition and try again. Icon changes may already be saved; this command was not rolled back.'));
      expect(mocks.select).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/assets/outline'))).toBe(false);
    });

    it('does not apply an explicit version or pending fields after upload failure', async () => {
      rejectUpload('outline');
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
      try {
        await expect(run(false, '2.0.0')).rejects.toThrow('exit');
        expect(operations).toEqual([]);
      } finally { exit.mockRestore(); }
    });

    it.each(['color', 'outline'])('reports a first-request 412 after %s asset persistence', async type => {
      let savedBytes: Buffer | undefined;
      fetchMock.mockImplementation(async (url, init) => {
        expect(url).toBe(`${baseUrl}/assets/${type}`);
        const form = init?.body;
        if (!(form instanceof FormData)) throw new Error('Expected multipart upload.');
        const asset = form.get('AppAsset');
        if (!(asset instanceof Blob)) throw new Error('Expected icon bytes.');
        savedBytes = Buffer.from(await asset.arrayBuffer());
        return Response.json({ errorMessage: 'Profile conflict after asset write' }, { status: 412 });
      });
      const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
      try {
        await expect(appUpdateCommand.parseAsync([
          'resource-id', `--${type}-icon`, `${type}.png`, '--json',
        ], { from: 'user' })).rejects.toThrow('exit');
        expect(savedBytes).toEqual(Buffer.from('image-bytes'));
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(mocks.outputJson).toHaveBeenCalledExactlyOnceWith({
          ok: false, error: {
            code: 'API_ERROR', message: expect.stringContaining(`${type} icon upload`),
            suggestion: 'Read the latest app definition and try again. Icon changes may already be saved; this command was not rolled back.',
          },
        });
      } finally { exit.mockRestore(); }
    });
  });

  it('reports a conflict without printing success or falling back to an old write', async () => {
    fetchMock.mockImplementation(async (_url, init) => init?.method === 'PATCH'
      ? Response.json({ errorMessage: 'The app changed' }, { status: 412 })
      : Response.json(profile(), { headers: { ETag: '"current"' } }));
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
    try {
      await expect(appUpdateCommand.parseAsync(
        ['resource-id', '--name', 'New name', '--json'], { from: 'user' }
      )).rejects.toThrow('exit');
      expect(mocks.outputJson).toHaveBeenCalledWith({
        ok: false,
        error: {
          code: 'API_ERROR',
          message: expect.stringContaining('The app changed'),
          suggestion: expect.stringContaining('latest'),
        },
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      exit.mockRestore();
    }
  });
});
