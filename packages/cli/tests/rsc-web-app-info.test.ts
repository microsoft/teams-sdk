import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppProfileResponse, ManifestPatchOperation } from '../src/apps/types.js';
import { addRscPermissions, setRscPermissions, removeRscPermissions } from '../src/commands/app/rsc/actions.js';

describe('RSC web application info', () => {
  const fetchMock = vi.fn<typeof fetch>();
  let app: AppProfileResponse;
  let operations: ManifestPatchOperation[];

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    fetchMock.mockReset();
    operations = [];
    app = {
      appId: 'resource-id',
      appProfile: { appDetails: { applicationManifest: {
        id: 'manifest-id', version: '1.0.0',
        authorization: { permissions: { resourceSpecific: [] } },
      } } },
    };
    fetchMock.mockImplementation(async (_url, init) => {
      if (init?.method === 'PATCH') operations = JSON.parse(String(init.body));
      return Response.json(app, { headers: { ETag: '"current"' } });
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([addRscPermissions, setRscPermissions])('sets missing SSO ID to the manifest ID', async write => {
    await write('token', 'resource-id', [{ name: 'Permission.Group', type: 'Application' }]);
    expect(operations).toContainEqual({
      op: 'add', path: '/applicationManifest/webApplicationInfo', value: { id: 'manifest-id' },
    });
  });

  it('preserves an existing SSO ID and resource', async () => {
    app.appProfile.appDetails.applicationManifest.webApplicationInfo = { id: 'existing', resource: 'api://existing' };
    await addRscPermissions('token', 'resource-id', [{ name: 'Permission.Group', type: 'Application' }]);
    expect(operations.some(operation => operation.path.includes('webApplicationInfo'))).toBe(false);
  });

  it('does not add SSO when clearing the last permission', async () => {
    app.appProfile.appDetails.applicationManifest.authorization = {
      permissions: { resourceSpecific: [{ name: 'Permission.Group', type: 'Application' }] },
    };
    await removeRscPermissions('token', 'resource-id', ['Permission.Group']);
    expect(operations).toContainEqual({
      op: 'replace', path: '/applicationManifest/authorization/permissions/resourceSpecific', value: [],
    });
    expect(operations.some(operation => operation.path.includes('webApplicationInfo'))).toBe(false);
  });
});
