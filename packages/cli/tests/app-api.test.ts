import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAppProfile, fetchApps, fetchUserSettings, toAppDetails, toAppSummary } from '../src/apps/api.js';
import type { AppProfileResponse, AppSummaryResponse, UserSettings } from '../src/apps/types.js';
import { CliError } from '../src/utils/errors.js';

vi.mock('../src/auth/client.js', () => ({
  getAccount: () => { throw new Error('API helpers must use the supplied token without a separate account lookup.'); },
}));

function makeApp(): AppProfileResponse {
  return {
    appId: 'resource-id',
    appProfile: {
      appDetails: {
        applicationManifest: {
          id: 'manifest-id',
          manifestVersion: '1.25',
          version: '1.2.3',
          name: { short: 'Example bot', full: 'Example bot application' },
          description: { short: 'Short description', full: 'Full description', features: null },
          developer: {
            name: 'Example developer',
            websiteUrl: 'https://example.invalid',
            privacyUrl: 'https://example.invalid/privacy',
            termsOfUseUrl: 'https://example.invalid/terms',
            mpnId: '12345',
          },
          accentColor: '#123456',
          icons: { color: 'color.png', outline: 'outline.png' },
          webApplicationInfo: {
            id: 'sso-client-id',
            resource: 'api://botid-bot-client-id',
            nestedAppAuthInfo: { apiVersion: '1.0' },
          },
          validDomains: ['example.invalid'],
          bots: [{
            botId: 'bot-client-id',
            scopes: ['personal', 'team'],
            supportsFiles: true,
            commandLists: [{
              scopes: ['personal'],
              commands: [{ title: 'help', description: 'Show help' }],
            }],
          }],
          authorization: {
            permissions: {
              resourceSpecific: [{ name: 'ChannelMessage.Read.Group', type: 'Application' }],
              futurePermissionSettings: { enabled: true },
            },
            futureAuthorizationField: ['preserve'],
          },
          futureManifestSection: { enabled: true, values: [1, null, 'preserve'] },
        },
        firstPartySettings: { keywords: ['preserve'], isPinnable: true },
      },
      appAccessControl: { appUsers: [{ aadId: 'user-id', role: 'Administrator' }] },
      appMetadata: { source: 'DeveloperPortal' },
    },
  };
}

describe('App API', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  describe('App listing', () => {
    const baseUrl = 'https://dev.teams.microsoft.com/cosmicprodamer';

    function summary(resourceId: string = 'resource-id', manifestId: string = 'manifest-id'): AppSummaryResponse {
      return {
        appId: resourceId,
        appExternalId: manifestId,
        appName: 'Example bot',
        appVersion: '1.2.3',
        updatedAt: '2026-11-18T12:00:00Z',
      };
    }

    it('lists summaries without profile lookups or invented bot IDs', async () => {
      const item = summary();
      fetchMock.mockResolvedValue(Response.json({ items: [item] }));

      const result = await fetchApps('app-token');

      expect(result).toEqual({ apps: [item] });
      expect(toAppSummary(result.apps[0])).toEqual({
        teamsAppId: 'resource-id',
        appId: 'manifest-id',
        appName: 'Example bot',
        version: '1.2.3',
        updatedAt: '2026-11-18T12:00:00Z',
      });
      expect(toAppSummary(result.apps[0])).not.toHaveProperty('bots');
      expect(fetchMock).toHaveBeenCalledOnce();
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe(`${baseUrl}/v1.0/apps?pageSize=50`);
      expect(init?.method).toBe('GET');
      expect(init?.redirect).toBe('manual');
      const headers = new Headers(init?.headers);
      expect(headers.get('Authorization')).toBe('Bearer app-token');
      expect(headers.get('x-ms-continuation')).toBeNull();
      expect(headers.get('Client-Source')).toMatch(/^teams-cli\//);
    });

    it('follows opaque body tokens unchanged through short and empty pages', async () => {
      const first = summary('resource-1', 'manifest-1');
      const last = summary('resource-2', 'manifest-2');
      const token = 'a+/opaque==';
      fetchMock
        .mockResolvedValueOnce(Response.json({ items: [first], continuationToken: token }))
        .mockResolvedValueOnce(Response.json({ items: [], continuationToken: 'next-token' }))
        .mockResolvedValueOnce(Response.json({ items: [last], continuationToken: '' }));

      expect(await fetchApps('app-token')).toEqual({ apps: [first, last] });

      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
        `${baseUrl}/v1.0/apps?pageSize=50`,
        `${baseUrl}/v1.0/apps?pageSize=50`,
        `${baseUrl}/v1.0/apps?pageSize=50`,
      ]);
      expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('x-ms-continuation')).toBe(token);
      expect(new Headers(fetchMock.mock.calls[2][1]?.headers).get('x-ms-continuation')).toBe('next-token');
    });

    it.each([undefined, null, ''])('stops only when the continuation token is absent or empty: %j', async token => {
      fetchMock.mockResolvedValue(Response.json({
        items: [], ...(token !== undefined ? { continuationToken: token } : {}),
      }));
      expect(await fetchApps('app-token')).toEqual({ apps: [] });
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('retains the raw summary while projecting nullable or absent display metadata', async () => {
      const item: AppSummaryResponse = {
        appId: 'resource-id', appExternalId: 'manifest-id', appName: null,
        appVersion: null, futureListField: { preserve: true },
      };
      fetchMock.mockResolvedValue(Response.json({ items: [item] }));
      const result = await fetchApps('app-token');
      expect(result.apps[0]).toEqual(item);
      expect(toAppSummary(result.apps[0])).toEqual({
        teamsAppId: 'resource-id', appId: 'manifest-id',
        appName: null, version: null, updatedAt: null,
      });
    });

    it('fetches bot IDs only when the caller requests the selected profile', async () => {
      fetchMock
        .mockResolvedValueOnce(Response.json({ items: [summary(), summary('other-resource', 'other-manifest')] }))
        .mockResolvedValueOnce(Response.json(makeApp(), { headers: { ETag: '"profile-etag"' } }));

      const list = await fetchApps('app-token');
      expect(fetchMock).toHaveBeenCalledOnce();
      const selected = toAppSummary(list.apps[0]);
      const profile = await fetchAppProfile('app-token', selected.teamsAppId);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1][0]).toBe(`${baseUrl}/v1.0/apps/resource-id`);
      expect(toAppDetails(profile.app).bots?.[0].botId).toBe('bot-client-id');
    });

    it('rejects repeated continuation tokens instead of returning partial results or looping', async () => {
      fetchMock.mockImplementation(async () => Response.json({ items: [], continuationToken: 'repeated' }));

      await expect(fetchApps('app-token')).rejects.toMatchObject({
        code: 'API_ERROR', message: 'The server returned a repeated continuation token.',
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('does not return a partial list when a later page fails', async () => {
      fetchMock
        .mockResolvedValueOnce(Response.json({ items: [summary()], continuationToken: 'next' }))
        .mockResolvedValueOnce(Response.json({ errorCode: 'Throttled', errorMessage: 'Try later' }, { status: 429 }));

      await expect(fetchApps('app-token')).rejects.toMatchObject({
        code: 'API_ERROR', statusCode: 429, message: expect.stringContaining('Try later'),
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it.each([
      null,
      [],
      {},
      { items: null },
      { items: [], continuationToken: 123 },
      { items: [{}] },
      { items: [{ appId: 'resource-id' }] },
      { items: [{ appId: '', appExternalId: 'manifest-id' }] },
      { items: [{ appId: 'resource-id', appExternalId: ' ' }] },
      { items: [{ appId: 'resource-id', appExternalId: 'manifest-id', appName: 123 }] },
      { items: [{ appId: 'resource-id', appExternalId: 'manifest-id', colorIconPath: false }] },
    ])('rejects malformed list responses rather than skipping entries: %j', async body => {
      fetchMock.mockResolvedValue(Response.json(body));

      await expect(fetchApps('app-token')).rejects.toMatchObject({
        code: 'API_ERROR', statusCode: 200,
        message: 'Invalid app list JSON response.',
      });
      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('reports a non-JSON successful list response', async () => {
      fetchMock.mockResolvedValue(new Response('<html>Unexpected gateway page</html>'));
      await expect(fetchApps('app-token')).rejects.toMatchObject({
        code: 'API_ERROR', statusCode: 200, message: expect.stringContaining('JSON'),
      });
    });

  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function respond(body: unknown, status: number = 200, headers?: HeadersInit): void {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status, headers }));
  }

  it('uses the resource ID and existing TDP API base, retaining the complete response and exact header ETag', async () => {
    const app = makeApp();
    app.etag = 'not-the-header-etag';
    respond(app, 200, { ETag: '"opaque-etag"', 'Content-Type': 'application/json' });

    const result = await fetchAppProfile('test-token', 'resource-id');

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://dev.teams.microsoft.com/cosmicprodamer/v1.0/apps/resource-id');
    expect(init?.method).toBe('GET');
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer test-token');
    expect(headers.get('User-Agent')).toMatch(/^teams-cli\//);
    expect(headers.get('Client-Source')).toBe(headers.get('User-Agent'));
    expect(result).toEqual({ app, etag: '"opaque-etag"' });
  });

  it('encodes the resource ID as one path segment', async () => {
    respond(makeApp());

    await fetchAppProfile('test-token', 'resource/id?query#fragment');

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/apps/resource%2Fid%3Fquery%23fragment'
    );
  });

  it('keeps a missing ETag explicit rather than using a body field or inventing one', async () => {
    const app = makeApp();
    app.etag = 'body-only-etag';
    respond(app);

    const result = await fetchAppProfile('test-token', 'resource-id');

    expect(result.etag).toBeUndefined();
    expect(result).toHaveProperty('etag');
  });

  it('does not cache reads or populate the legacy cache', async () => {
    const { getCachedAppDetails, invalidateAppDetails } = await import('../src/apps/app-details-cache.js');
    invalidateAppDetails();
    respond(makeApp(), 200, { ETag: '"first"' });
    const first = await fetchAppProfile('test-token', 'resource-id');
    respond(makeApp(), 200, { ETag: '"second"' });
    const second = await fetchAppProfile('test-token', 'resource-id');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(first.etag).toBe('"first"');
    expect(second.etag).toBe('"second"');
    expect(getCachedAppDetails('resource-id')).toBeUndefined();
  });

  it('projects unequal resource, manifest, and bot IDs without swapping their meanings', async () => {
    respond(makeApp(), 200, { ETag: '"etag"' });
    const snapshot = await fetchAppProfile('test-token', 'resource-id');

    const details = toAppDetails(snapshot.app);

    expect(details).toEqual({
      teamsAppId: 'resource-id',
      appId: 'manifest-id',
      shortName: 'Example bot',
      longName: 'Example bot application',
      shortDescription: 'Short description',
      longDescription: 'Full description',
      version: '1.2.3',
      manifestVersion: '1.25',
      developerName: 'Example developer',
      websiteUrl: 'https://example.invalid',
      privacyUrl: 'https://example.invalid/privacy',
      termsOfUseUrl: 'https://example.invalid/terms',
      mpnId: '12345',
      accentColor: '#123456',
      colorIcon: 'color.png',
      outlineIcon: 'outline.png',
      webApplicationInfoId: 'sso-client-id',
      webApplicationInfoResource: 'api://botid-bot-client-id',
      validDomains: ['example.invalid'],
      bots: makeApp().appProfile.appDetails.applicationManifest.bots,
      authorization: makeApp().appProfile.appDetails.applicationManifest.authorization,
    });
    expect(details).not.toHaveProperty('etag');
    expect(details).not.toHaveProperty('firstPartySettings');
    expect(details).not.toHaveProperty('appProfile');
    expect(snapshot.app).toEqual(makeApp());
  });

  it('also preserves equal resource, manifest, and bot IDs', () => {
    const app = makeApp();
    app.appId = 'shared-id';
    app.appProfile.appDetails.applicationManifest.id = 'shared-id';
    app.appProfile.appDetails.applicationManifest.bots = [{ botId: 'shared-id', scopes: ['personal'] }];

    const result = toAppDetails(app);

    expect(result.teamsAppId).toBe('shared-id');
    expect(result.appId).toBe('shared-id');
    expect(result.bots?.[0].botId).toBe('shared-id');
  });

  it('keeps nullable wire fields intact while projecting unset legacy text fields as empty strings', async () => {
    const app: AppProfileResponse = {
      appId: 'resource-id',
      appProfile: {
        appDetails: {
          applicationManifest: {
            id: 'manifest-id',
            name: null,
            description: null,
            developer: null,
            icons: null,
            version: null,
            manifestVersion: null,
            accentColor: null,
            webApplicationInfo: null,
            validDomains: null,
            bots: null,
            authorization: null,
          },
          firstPartySettings: null,
        },
      },
    };
    respond(app);
    const snapshot = await fetchAppProfile('test-token', 'resource-id');

    expect(toAppDetails(snapshot.app)).toEqual({
      teamsAppId: 'resource-id', appId: 'manifest-id',
      shortName: '', longName: '', shortDescription: '', longDescription: '',
      version: '', manifestVersion: '', developerName: '', websiteUrl: '',
      privacyUrl: '', termsOfUseUrl: '', mpnId: '', accentColor: '', webApplicationInfoId: '',
    });
    expect(snapshot.app).toEqual(app);
  });

  it('does not alias mutable projected arrays or authorization data back into the wire response', () => {
    const app = makeApp();
    const original = structuredClone(app);
    const result = toAppDetails(app);
    result.validDomains?.push('other.invalid');
    result.bots?.[0].scopes?.push('groupChat');
    const permission = result.authorization?.permissions?.resourceSpecific?.[0];
    if (permission) permission.name = 'Changed.Permission';

    expect(app).toEqual(original);
  });

  it('retains explicit empty arrays in the compatibility projection', () => {
    const app = makeApp();
    app.appProfile.appDetails.applicationManifest.validDomains = [];
    app.appProfile.appDetails.applicationManifest.bots = [];
    app.appProfile.appDetails.applicationManifest.authorization = { permissions: { resourceSpecific: [] } };

    expect(toAppDetails(app)).toMatchObject({
      validDomains: [], bots: [], authorization: { permissions: { resourceSpecific: [] } },
    });
  });

  it.each(['', '   '])('rejects an empty resource ID (%j) before sending a request', async (id) => {
    await expect(fetchAppProfile('test-token', id)).rejects.toMatchObject({
      name: 'CliError', code: 'VALIDATION_MISSING',
      message: 'An app resource ID is required.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([401, 403, 404, 409, 412, 429, 500])('labels the server payload and preserves HTTP %i', async (status) => {
    const body = { errorCode: 'ServiceError', errorMessage: 'Specific service failure', requestId: 'request-id' };
    const statusText = status === 404 ? 'Not Found' : '';
    fetchMock.mockResolvedValue(Response.json(body, { status, statusText }));

    await expect(fetchAppProfile('test-token', 'resource-id')).rejects.toMatchObject({
      name: 'CliError', code: 'API_ERROR', statusCode: status,
      message: `Failed to fetch app: ${status}${statusText ? ` ${statusText}` : ''}. Server response: ${JSON.stringify(body)}`,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    { body: { AppDetails: ['The target path was not found.'] }, text: 'The target path was not found.' },
    { body: { title: 'Bad Request', errors: { name: ['Name is invalid.'] } }, text: 'Name is invalid.' },
    { body: { title: 'Forbidden', detail: 'Access denied.' }, text: 'Access denied.' },
    { body: 'Plain service error', text: 'Plain service error' },
    { body: { code: 16, message: 'Invalid Subscription' }, text: 'Invalid Subscription' },
  ])('reports nonstandard error bodies without fabricating a profile: $text', async ({ body }) => {
    respond(body, 400);

    await expect(fetchAppProfile('test-token', 'resource-id')).rejects.toMatchObject({
      name: 'CliError', statusCode: 400,
      message: `Failed to fetch app: 400. Server response: ${JSON.stringify(body)}`,
    });
  });

  it('reports a non-JSON gateway error body', async () => {
    fetchMock.mockResolvedValue(new Response('Gateway unavailable', { status: 502 }));

    await expect(fetchAppProfile('test-token', 'resource-id')).rejects.toMatchObject({
      name: 'CliError', statusCode: 502,
      message: 'Failed to fetch app: 502. Server response: Gateway unavailable',
    });
  });

  it('uses the HTTP status when the error body is empty', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 503, statusText: 'Service Unavailable' }));

    await expect(fetchAppProfile('test-token', 'resource-id')).rejects.toMatchObject({
      name: 'CliError', statusCode: 503,
      message: 'Failed to fetch app: 503 Service Unavailable.',
    });
  });

  it('rejects a successful non-JSON response with a structured CLI error', async () => {
    fetchMock.mockResolvedValue(new Response('<html>Unexpected gateway page</html>', { status: 200 }));

    await expect(fetchAppProfile('test-token', 'resource-id')).rejects.toMatchObject({
      name: 'CliError', code: 'API_ERROR', statusCode: 200,
      message: expect.stringContaining('JSON'),
    });
  });

  it.each([
    null,
    [],
    {},
    { appId: 'resource-id', appProfile: null },
    { appId: 'resource-id', appProfile: { appDetails: null } },
    { appId: 'resource-id', appProfile: { appDetails: { applicationManifest: null } } },
    { appId: 'resource-id', appProfile: { appDetails: { applicationManifest: { id: 123 } } } },
    { appId: '', appProfile: { appDetails: { applicationManifest: { id: 'manifest-id' } } } },
  ])('rejects an invalid successful response instead of returning empty defaults: %j', async (body) => {
    respond(body);

    await expect(fetchAppProfile('test-token', 'resource-id')).rejects.toMatchObject({
      name: 'CliError', message: 'Invalid app profile JSON response.',
    });
  });

  it.each([
    { field: 'name', value: { short: 123 } },
    { field: 'description', value: 'not-an-object' },
    { field: 'developer', value: { websiteUrl: false } },
    { field: 'icons', value: { outline: [] } },
    { field: 'version', value: 123 },
    { field: 'validDomains', value: ['valid.invalid', 123] },
    { field: 'webApplicationInfo', value: { id: 123 } },
    { field: 'bots', value: [{ botId: 'bot-id', scopes: 'personal' }] },
    { field: 'authorization', value: { permissions: { resourceSpecific: [{ name: 'Permission', type: 'Wrong' }] } } },
  ])('rejects invalid types in the projected manifest field $field', async ({ field, value }) => {
    const app = makeApp();
    respond({
      ...app,
      appProfile: {
        ...app.appProfile,
        appDetails: {
          ...app.appProfile.appDetails,
          applicationManifest: { ...app.appProfile.appDetails.applicationManifest, [field]: value },
        },
      },
    });

    await expect(fetchAppProfile('test-token', 'resource-id')).rejects.toMatchObject({
      name: 'CliError', code: 'API_ERROR', statusCode: 200,
    });
  });

  it('surfaces network failures without retrying or falling back to legacy APIs', async () => {
    const failure = new Error('Network failed');
    fetchMock.mockRejectedValue(failure);

    await expect(fetchAppProfile('test-token', 'resource-id')).rejects.toBe(failure);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});

describe('Aggregate user settings', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const baseUrl = 'https://dev.teams.microsoft.com/cosmicprodamer';

  function settings(): UserSettings {
    return {
      tenantSettings: {
        isSideLoadingInteractionEnabled: true,
      },
      appPolicyForUser: { value: { isSideloadingAllowed: false, isUserPinningAllowed: true } },
    };
  }

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('reads tenant settings and user policy from the aggregate endpoint', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({
      ...settings(),
      tenantSettings: {
        ...settings().tenantSettings,
        developerToolsForShowingAppUsageMetrics: ['DeveloperPortal'],
      },
      appPolicyForUser: {
        value: { ...settings().appPolicyForUser?.value, futurePolicyField: true },
      },
      isTeamsAdministrator: false,
      locale: { preferredLanguage: 'en-US' },
    }));
    expect(await fetchUserSettings('app-token')).toEqual({
      settings: settings(),
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${baseUrl}/v1.0/users/me`);
    expect(init?.method).toBe('GET');
    expect(init?.redirect).toBe('manual');
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer app-token');
    expect(headers.get('Client-Source')).toMatch(/^teams-cli\//);
  });

  it('keeps unavailable policy null rather than converting it to denied or allowed', async () => {
    fetchMock.mockResolvedValue(Response.json({
      tenantSettings: { isSideLoadingInteractionEnabled: false },
      appPolicyForUser: null,
    }));
    expect(await fetchUserSettings('app-token')).toEqual({
      settings: {
        tenantSettings: { isSideLoadingInteractionEnabled: false },
        appPolicyForUser: null,
      },
    });
  });

  it('preserves the status and detail of a settings error', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(
      { errorCode: 'Unavailable', errorMessage: 'Settings unavailable' }, { status: 503 }
    ));
    await expect(fetchUserSettings('app-token')).rejects.toMatchObject({
      code: 'API_ERROR', statusCode: 503, message: expect.stringContaining('Settings unavailable'),
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    null,
    [],
    {},
    { ...settings(), tenantSettings: null },
    { ...settings(), tenantSettings: {} },
    { ...settings(), tenantSettings: { isSideLoadingInteractionEnabled: 'true' } },
    { ...settings(), appPolicyForUser: undefined },
    { ...settings(), appPolicyForUser: {} },
    { ...settings(), appPolicyForUser: { value: null } },
    { ...settings(), appPolicyForUser: { value: { isSideloadingAllowed: 'false', isUserPinningAllowed: true } } },
  ])('rejects malformed or incomplete settings rather than inventing permissions: %j', async body => {
    fetchMock.mockResolvedValueOnce(Response.json(body));
    await expect(fetchUserSettings('app-token')).rejects.toMatchObject({
      code: 'API_ERROR', statusCode: 200,
      message: 'Invalid user settings JSON response.',
    });
  });

  it('rejects a successful non-JSON response', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Unexpected gateway page</html>'));
    await expect(fetchUserSettings('app-token')).rejects.toMatchObject({
      code: 'API_ERROR', statusCode: 200, message: expect.stringContaining('JSON'),
    });
  });
});
