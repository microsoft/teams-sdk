import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAppList, appListCommand } from '../src/commands/app/list.js';
import { pickApp } from '../src/utils/app-picker.js';

const mocks = vi.hoisted(() => ({
  outputJson: vi.fn(),
  info: vi.fn(),
  search: vi.fn(),
  showAppActions: vi.fn(),
  isInteractive: vi.fn<() => boolean>(),
}));
vi.mock('../src/auth/index.js', () => ({
  getAccount: async () => ({ tenantId: 'tenant-id' }),
  getTokenSilent: async () => 'app-token',
  teamsDevPortalScopes: ['https://dev.teams.microsoft.com/AppDefinitions.ReadWrite'],
}));
vi.mock('@inquirer/prompts', () => ({ search: mocks.search }));
vi.mock('../src/commands/app/actions.js', () => ({ showAppActions: mocks.showAppActions }));
vi.mock('../src/utils/interactive.js', () => ({ isInteractive: mocks.isInteractive }));
vi.mock('../src/utils/json-output.js', () => ({ outputJson: mocks.outputJson }));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: mocks.info, warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({
    start() { return this; }, stop: vi.fn(), success: vi.fn(), error: vi.fn(),
  }),
}));

const baseUrl = 'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/apps';
const item = {
  appId: 'resource-id', appExternalId: 'manifest-id', appName: 'Example',
  appVersion: '1.0.0', updatedAt: '2026-12-03T00:00:00Z',
  colorIconPath: 'color.png',
};
const mapped = {
  teamsAppId: 'resource-id', appId: 'manifest-id', appName: 'Example',
  version: '1.0.0', updatedAt: '2026-12-03T00:00:00Z', colorIcon: 'color.png',
};

interface PickerOptions {
  source: (term: string) => Array<{ name: string; value: typeof mapped }>;
}

describe('app list and picker', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', fetchMock);
    mocks.isInteractive.mockReturnValue(true);
    fetchMock.mockResolvedValue(Response.json({ items: [item] }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('returns mapped paginated summaries as JSON without per-app reads', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ items: [item], continuationToken: 'next==' }))
      .mockResolvedValueOnce(Response.json({ items: [], continuationToken: null }));
    await appListCommand.parseAsync(['--json'], { from: 'user' });
    expect(mocks.outputJson).toHaveBeenCalledExactlyOnceWith([mapped]);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${baseUrl}?pageSize=50`, `${baseUrl}?pageSize=50`,
    ]);
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('x-ms-continuation')).toBe('next==');
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalled();
  });

  it('uses the same JSON output in non-interactive mode', async () => {
    mocks.isInteractive.mockReturnValue(false);
    await runAppList();
    expect(mocks.outputJson).toHaveBeenCalledExactlyOnceWith([mapped]);
  });

  it.each([true, false])('handles an empty list with json=%s', async json => {
    fetchMock.mockResolvedValueOnce(Response.json({ items: [] }));
    await runAppList({ json });
    if (json) expect(mocks.outputJson).toHaveBeenCalledExactlyOnceWith([]);
    else expect(mocks.info).toHaveBeenCalledWith(expect.stringContaining('No apps found.'));
    expect(mocks.search).not.toHaveBeenCalled();
  });

  it('keeps name/resource-ID labels and filtering, with no redundant read after selection', async () => {
    mocks.search
      .mockImplementationOnce(async ({ source }: PickerOptions) => {
        expect(source('EXAM')[0].name).toContain('Example');
        expect(source('EXAM')[0].name).toContain('(resource-id)');
        expect(source('absent')).toEqual([]);
        return source('')[0].value;
      })
      .mockRejectedValueOnce(Object.assign(new Error('Cancelled'), { name: 'ExitPromptError' }));
    await runAppList();
    expect(mocks.showAppActions).toHaveBeenCalledWith(mapped, 'app-token');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe(`${baseUrl}?pageSize=50`);
  });

  it('uses Orbit summaries in the shared app picker', async () => {
    mocks.search.mockImplementationOnce(async ({ source }: PickerOptions) => source('')[0].value);
    expect(await pickApp()).toEqual({ app: mapped, token: 'app-token' });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe(`${baseUrl}?pageSize=50`);
  });

  it('does not publish a partial list after a later page error', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ items: [item], continuationToken: 'next' }))
      .mockResolvedValueOnce(Response.json({ errorMessage: 'Try later' }, { status: 429 }));
    await expect(runAppList({ json: true })).rejects.toMatchObject({ statusCode: 429 });
    expect(mocks.outputJson).not.toHaveBeenCalled();
  });
});
