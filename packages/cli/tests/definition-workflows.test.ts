import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrbitAppResponse, OrbitPatchOperation } from '../src/apps/orbit-types.js';
import type { Command } from 'commander';
import { showBasicInfoEditor } from '../src/apps/basic-info.js';
import { toAppDetails } from '../src/apps/orbit-api.js';
import { addRscPermissions, removeRscPermissions, setRscPermissions } from '../src/commands/app/rsc/actions.js';
import { getCachedAppDetails, invalidateAppDetails, setCachedAppDetails } from '../src/apps/app-details-cache.js';

const mocks = vi.hoisted(() => ({
  outputJson: vi.fn(),
  info: vi.fn(),
  select: vi.fn(),
  input: vi.fn(),
  fetchApp: vi.fn(),
  fetchAppDetailsV2: vi.fn(),
}));
vi.mock('../src/utils/icon.js', () => ({
  readAndValidateIcon: () => ({ buffer: Buffer.from('image-bytes') }),
}));
vi.mock('../src/auth/index.js', () => ({
  getAccount: async () => ({ tenantId: 'tenant-id' }),
  getTokenSilent: async () => 'app-token',
  teamsDevPortalScopes: ['https://dev.teams.microsoft.com/AppDefinitions.ReadWrite'],
}));
vi.mock('@inquirer/prompts', () => ({
  select: mocks.select, input: mocks.input, checkbox: vi.fn(), search: vi.fn(),
}));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: mocks.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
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
vi.mock('../src/apps/api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/apps/api.js')>(),
  fetchApp: mocks.fetchApp, fetchAppDetailsV2: mocks.fetchAppDetailsV2,
}));

function profile(): OrbitAppResponse {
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
  let operations: OrbitPatchOperation[];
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
    expect(mocks.fetchApp).not.toHaveBeenCalled();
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
    expect(mocks.fetchAppDetailsV2).not.toHaveBeenCalled();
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
    expect(mocks.fetchApp).not.toHaveBeenCalled();
    expect(mocks.fetchAppDetailsV2).not.toHaveBeenCalled();
  });

  it('sets RSC permissions with a diff from the same protected read', async () => {
    const permission = { name: 'TeamSettings.ReadWrite.Group', type: 'Application' as const };
    const result = await setRscPermissions('app-token', 'resource-id', [permission], { catalogOnly: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.diff).toEqual({ added: [permission], removed: [], unchanged: [], final: [permission] });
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
    expect(mocks.fetchApp).not.toHaveBeenCalled();
    expect(mocks.fetchAppDetailsV2).not.toHaveBeenCalled();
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
