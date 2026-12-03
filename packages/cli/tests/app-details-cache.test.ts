import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAppDetail } from '../src/apps/home.js';
import { invalidateAppDetails } from '../src/apps/app-details-cache.js';
import type { OrbitAppResponse } from '../src/apps/orbit-types.js';

vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({ start() { return this; }, stop: vi.fn() }),
}));

describe('displayed app details cache', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const app = { teamsAppId: 'resource-id' };
  const response: OrbitAppResponse = {
    appId: 'resource-id',
    appProfile: { appDetails: { applicationManifest: {
      id: 'manifest-id', name: { short: 'Example' }, version: '1.0.0',
    } } },
  };
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => Response.json(response, { headers: { ETag: '"read"' } }));
    invalidateAppDetails();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('reuses displayed details and refetches after mutation invalidation', async () => {
    const first = await fetchAppDetail(app, 'token', true);
    first.appDetails.shortName = 'Caller mutation';
    const second = await fetchAppDetail(app, 'token', true);
    expect(second.appDetails.shortName).toBe('Example');
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/apps/resource-id'
    );
    invalidateAppDetails('resource-id');
    await fetchAppDetail(app, 'token', true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('propagates failed profile reads without returning or caching blank details', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ errorMessage: 'Read denied' }, { status: 403 }));
    await expect(fetchAppDetail(app, 'token', true)).rejects.toMatchObject({ statusCode: 403 });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect((await fetchAppDetail(app, 'token', true)).appDetails.shortName).toBe('Example');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
