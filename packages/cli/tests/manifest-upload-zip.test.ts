import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import AdmZip from 'adm-zip';
import { getCachedAppDetails, invalidateAppDetails, setCachedAppDetails } from '../src/apps/app-details-cache.js';
import {
  downloadOrbitAppPackage, uploadManifest, uploadManifestFromPackage, uploadOrbitIcon,
  toAppDetails, updateOrbitApp,
} from '../src/apps/orbit-api.js';
import { importAppPackage } from '../src/apps/tdp.js';
import type { OrbitAppResponse } from '../src/apps/orbit-types.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('../src/auth/index.js', () => ({
  getAccount: async () => ({ tenantId: 'tenant-id' }),
  getTokenSilent: async () => 'token',
  teamsDevPortalScopes: ['https://dev.teams.microsoft.com/AppDefinitions.ReadWrite'],
}));
vi.mock('../src/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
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
vi.mock('../src/apps/manifest-validation.js', () => ({
  validateTeamsManifestSchema: async () => ({ valid: true, issues: [] }),
  formatManifestValidationIssues: () => '',
}));

const baseUrl = 'https://dev.teams.microsoft.com/cosmicprodamer/v1.0/apps';
const manifest = {
  id: 'manifest-id', version: '1.0.0', manifestVersion: '1.25',
  name: { short: 'Test' }, icons: { color: 'color.png', outline: 'outline.png' },
};
function profile(): OrbitAppResponse {
  return {
    appId: 'resource-id',
    appProfile: { appDetails: { applicationManifest: structuredClone(manifest) } },
  };
}
function packageBytes(): Buffer {
  const zip = new AdmZip();
  zip.addFile('manifest.json', Buffer.from(JSON.stringify(manifest)));
  zip.addFile('color.png', Buffer.from('original-color'));
  zip.addFile('outline.png', Buffer.from('original-outline'));
  zip.addFile('locales/fr.json', Buffer.from('{"name.short":"Bonjour"}'));
  zip.addFile('agents/config.yaml', Buffer.from('name: keep'));
  return zip.toBuffer();
}

describe('app package transport', () => {
  const fetchMock = vi.fn<typeof fetch>();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    invalidateAppDetails();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('downloads raw ZIP bytes by resource ID', async () => {
    const bytes = packageBytes();
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': 'application/zip' },
    }));
    expect(await downloadOrbitAppPackage('token', 'resource-id')).toEqual(bytes);
    expect(fetchMock.mock.calls[0][0]).toBe(`${baseUrl}/resource-id/appPackage`);
  });

  it('downloads the selected resource rather than its different manifest ID from the package command', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'teams-package-download-'));
    try {
      const output = join(directory, 'download.zip');
      const bytes = packageBytes();
      fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(bytes)));
      const { packageDownloadCommand } = await import('../src/commands/app/package/download.js');
      await packageDownloadCommand.parseAsync(['resource-id', '--output', output], { from: 'user' });
      expect(fetchMock.mock.calls[0][0]).toBe(`${baseUrl}/resource-id/appPackage`);
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(await readFile(output)).toEqual(bytes);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('creates packages using multipart without inventing equality between resource and manifest IDs', async () => {
    const bytes = packageBytes();
    fetchMock.mockResolvedValueOnce(Response.json(profile()));
    expect(await importAppPackage('token', bytes)).toEqual({ teamsAppId: 'resource-id' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${baseUrl}/apppackage`);
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Content-Type')).toBeNull();
    expect(init?.redirect).toBe('manual');
    expect(init?.body).toBeInstanceOf(FormData);
    if (!(init?.body instanceof FormData)) throw new Error('Expected multipart body');
    const file = init.body.get('AppPackageZip');
    if (!(file instanceof Blob)) throw new Error('Expected ZIP file');
    expect(file.type).toBe('application/zip');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(bytes);
  });

  it('replaces only the selected resource and preserves all other package assets', async () => {
    const before = packageBytes();
    const updated = JSON.stringify({ ...manifest, name: { short: 'Updated' } });
    setCachedAppDetails('resource-id', toAppDetails(profile()));
    fetchMock.mockResolvedValueOnce(Response.json(profile()));
    await uploadManifestFromPackage('token', 'resource-id', before, updated);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${baseUrl}/resource-id/apppackage`);
    expect(init?.method).toBe('PUT');
    if (!(init?.body instanceof FormData)) throw new Error('Expected multipart body');
    const file = init.body.get('AppPackageZip');
    if (!(file instanceof Blob)) throw new Error('Expected ZIP file');
    const zip = new AdmZip(Buffer.from(await file.arrayBuffer()));
    expect(zip.getEntries().filter(entry => entry.entryName === 'manifest.json')).toHaveLength(1);
    expect(zip.readAsText('manifest.json')).toBe(updated);
    const original = new AdmZip(before);
    for (const entry of original.getEntries().filter(entry => entry.entryName !== 'manifest.json')) {
      expect(zip.getEntry(entry.entryName)?.getData()).toEqual(entry.getData());
    }
    expect(getCachedAppDetails('resource-id')).toBeUndefined();
  });

  it('does not upload a manifest targeting a different external ID', async () => {
    await expect(uploadManifestFromPackage('token', 'resource-id', packageBytes(),
      JSON.stringify({ ...manifest, id: 'different-id' })))
      .rejects.toMatchObject({ code: 'VALIDATION_CONFLICT' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('downloads once then replaces the package without creating another app', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(new Uint8Array(packageBytes()), { headers: { 'Content-Type': 'application/zip' } }))
      .mockResolvedValueOnce(Response.json(profile()));
    await uploadManifest('token', 'resource-id', JSON.stringify(manifest));
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
      [`${baseUrl}/resource-id/appPackage`, 'GET'], [`${baseUrl}/resource-id/apppackage`, 'PUT'],
    ]);
  });

  it('reuses the version-comparison download when uploading a manifest file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'teams-manifest-upload-'));
    try {
      const file = join(directory, 'manifest.json');
      await writeFile(file, JSON.stringify({
        ...manifest, name: { short: 'Updated' },
        description: { short: 'Description', full: 'Full description' },
        developer: {
          name: 'Developer', websiteUrl: 'https://example.com',
          privacyUrl: 'https://example.com/privacy', termsOfUseUrl: 'https://example.com/terms',
        },
        accentColor: '#FFFFFF',
      }));
      fetchMock
        .mockResolvedValueOnce(new Response(new Uint8Array(packageBytes())))
        .mockResolvedValueOnce(Response.json(profile()));
      const { uploadManifestFromFile } = await import('../src/commands/app/manifest/actions.js');
      const result = await uploadManifestFromFile('token', 'resource-id', file, true);
      expect(result).toEqual({ version: '1.0.1', versionBumped: true });
      expect(fetchMock.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'PUT']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([403, 429, 500])('surfaces download HTTP %i without creating a default package', async status => {
    fetchMock.mockResolvedValueOnce(Response.json({ errorMessage: 'Download failed' }, { status }));
    await expect(uploadManifest('token', 'resource-id', JSON.stringify(manifest))).rejects.toMatchObject({
      code: 'API_ERROR', statusCode: status,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('uses default icons only for a missing package and still targets the resource', async () => {
    fetchMock
      .mockResolvedValueOnce(Response.json({ errorMessage: 'No package' }, { status: 404 }))
      .mockResolvedValueOnce(Response.json(profile()));
    await uploadManifest('token', 'resource-id', JSON.stringify(manifest));
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe(`${baseUrl}/resource-id/apppackage`);
    expect(init?.method).toBe('PUT');
    if (!(init?.body instanceof FormData)) throw new Error('Expected multipart body');
    const file = init.body.get('AppPackageZip');
    if (!(file instanceof Blob)) throw new Error('Expected ZIP');
    const zip = new AdmZip(Buffer.from(await file.arrayBuffer()));
    expect(zip.getEntries().map(entry => entry.entryName).sort()).toEqual(['color.png', 'manifest.json', 'outline.png']);
  });

  it('reports an invalid successful package response', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>Unexpected</html>', {
      headers: { 'Content-Type': 'text/html' },
    }));
    await expect(downloadOrbitAppPackage('token', 'resource-id')).rejects.toMatchObject({ code: 'API_ERROR' });
  });

  it('invalidates cached details even if a replacement fails', async () => {
    setCachedAppDetails('resource-id', toAppDetails(profile()));
    fetchMock.mockResolvedValueOnce(Response.json({ errorMessage: 'Rejected' }, { status: 409 }));
    await expect(uploadManifestFromPackage('token', 'resource-id', packageBytes(), JSON.stringify(manifest)))
      .rejects.toMatchObject({ code: 'API_ERROR', statusCode: 409 });
    expect(getCachedAppDetails('resource-id')).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('does not silently retry or overwrite an existing app after duplicate import', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ errorMessage: 'Already exists' }, { status: 409 }));
    await expect(importAppPackage('token', packageBytes())).rejects.toMatchObject({
      code: 'API_ERROR', statusCode: 409,
      message: 'Failed to import app package: 409. Server response: {"errorMessage":"Already exists"}',
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('reports an invalid successful package response instead of returning an invented ID', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ appId: null }));
    await expect(importAppPackage('token', packageBytes())).rejects.toMatchObject({
      code: 'API_ERROR', statusCode: 200,
    });
  });

  it('uploads canonical icon bytes and bumps once even when the profile filename is unchanged', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(Response.json(profile(), { headers: { ETag: '"after-upload"' } }))
      .mockResolvedValueOnce(Response.json(profile(), { headers: { ETag: '"saved"' } }));
    await uploadOrbitIcon('token', 'resource-id', 'outline', Buffer.from('new-outline'));
    const result = await updateOrbitApp('token', 'resource-id', () => ({}), { assetsChanged: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${baseUrl}/resource-id/assets/outline`);
    expect(init?.method).toBe('POST');
    if (!(init?.body instanceof FormData)) throw new Error('Expected multipart body');
    expect(init.body.get('AssetName')).toBe('outline.png');
    const file = init.body.get('AppAsset');
    if (!(file instanceof File)) throw new Error('Expected icon file');
    expect(file.name).toBe('outline.png');
    expect(file.type).toBe('application/octet-stream');
    expect(Buffer.from(await file.arrayBuffer())).toEqual(Buffer.from('new-outline'));
    expect(JSON.parse(String(fetchMock.mock.calls[2][1]?.body))).toEqual([
      { op: 'replace', path: '/applicationManifest/version', value: '1.0.1' },
    ]);
    expect(new Headers(fetchMock.mock.calls[2][1]?.headers).get('If-Match')).toBe('"after-upload"');
    expect(result.versionBumped).toBe(true);
  });

  it('does not read or bump the profile if icon upload fails', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ errorMessage: 'Upload denied' }, { status: 403 }));
    await expect(uploadOrbitIcon('token', 'resource-id', 'color', Buffer.from('new-color')))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
