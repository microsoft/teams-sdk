import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AppDetails } from '../src/apps/types.js';

// --- Mock state ---

const baseDetails: AppDetails = {
  teamsAppId: 'app-1',
  appId: '00000000-0000-0000-0000-000000000001',
  shortName: 'Test App',
  longName: 'Test App',
  shortDescription: 'desc',
  longDescription: 'desc',
  version: '1.0.0',
  developerName: 'dev',
  websiteUrl: 'https://example.com',
  privacyUrl: 'https://example.com/privacy',
  termsOfUseUrl: 'https://example.com/terms',
  manifestVersion: '1.25',
  webApplicationInfoId: '',
  mpnId: '',
  accentColor: '#FFFFFF',
};

// Server-side current state, mutated by POSTs so reads reflect writes.
let serverState: AppDetails = structuredClone(baseDetails);
let getCount = 0;
let postCount = 0;
let deleteStatus = 204;

vi.mock('../src/utils/http.js', () => ({
  apiFetch: vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      return { ok: deleteStatus === 204, status: deleteStatus, text: async () => 'Delete failed' };
    }
    if (init?.method === 'POST') {
      postCount++;
      serverState = { ...serverState, ...(JSON.parse(init.body as string) as AppDetails) };
      return { ok: true, json: async () => structuredClone(serverState) };
    }
    getCount++;
    return { ok: true, json: async () => structuredClone(serverState) };
  }),
}));

import { deleteApp, fetchAppDetailsV2, updateAppDetails } from '../src/apps/api.js';
import { invalidateAppDetails } from '../src/apps/app-details-cache.js';
import { apiFetch } from '../src/utils/http.js';
import { TDP_BASE_URL } from '../src/utils/tdp-host.js';

describe('app details in-memory cache', () => {
  beforeEach(() => {
    serverState = structuredClone(baseDetails);
    getCount = 0;
    postCount = 0;
    deleteStatus = 204;
    invalidateAppDetails();
  });

  it('serves a second read for the same id from cache (one network GET)', async () => {
    const first = await fetchAppDetailsV2('token', 'app-1');
    const second = await fetchAppDetailsV2('token', 'app-1');

    expect(first.teamsAppId).toBe('app-1');
    expect(second.shortName).toBe('Test App');
    expect(getCount).toBe(1);
  });

  it('bypasses the cache when force is set', async () => {
    await fetchAppDetailsV2('token', 'app-1');
    await fetchAppDetailsV2('token', 'app-1', { force: true });

    expect(getCount).toBe(2);
  });

  it('refreshes the cache from an update so later reads need no extra GET', async () => {
    // Prime the cache.
    await fetchAppDetailsV2('token', 'app-1');
    expect(getCount).toBe(1);

    // updateAppDetails does its own read-modify-write internally.
    await updateAppDetails('token', 'app-1', { shortName: 'Renamed' }, { autoBumpVersion: false });

    const after = await fetchAppDetailsV2('token', 'app-1');
    expect(after.shortName).toBe('Renamed');
    // No GET beyond the initial prime: the update wrote the fresh object into the cache.
    expect(getCount).toBe(1);
  });

  it('re-fetches after invalidateAppDetails(id)', async () => {
    await fetchAppDetailsV2('token', 'app-1');
    invalidateAppDetails('app-1');
    await fetchAppDetailsV2('token', 'app-1');

    expect(getCount).toBe(2);
  });

  it('does not let callers corrupt the cached object (clone safety)', async () => {
    const first = await fetchAppDetailsV2('token', 'app-1');
    first.shortName = 'Mutated';
    (first.bots ??= []).push({ botId: 'x' });

    const second = await fetchAppDetailsV2('token', 'app-1');
    expect(second.shortName).toBe('Test App');
    expect(second.bots ?? []).toHaveLength(0);
    expect(getCount).toBe(1);
  });

  it('deletes only the app definition and invalidates its cached details', async () => {
    await fetchAppDetailsV2('token', 'app-1');
    await deleteApp('token', 'app-1');
    expect(apiFetch).toHaveBeenLastCalledWith(`${TDP_BASE_URL}/appdefinitions/app-1`, {
      method: 'DELETE', headers: { Authorization: 'Bearer token' },
    });
    await fetchAppDetailsV2('token', 'app-1');
    expect(getCount).toBe(2);
  });

  it.each([403, 404, 500])('surfaces HTTP %i without invalidating the app cache', async (status: number) => {
    await fetchAppDetailsV2('token', 'app-1');
    deleteStatus = status;
    await expect(deleteApp('token', 'app-1')).rejects.toMatchObject({
      code: status === 404 ? 'NOT_FOUND_APP' : 'API_ERROR', statusCode: status,
    });
    await fetchAppDetailsV2('token', 'app-1');
    expect(getCount).toBe(1);
  });
});
