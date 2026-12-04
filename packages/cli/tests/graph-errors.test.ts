import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createAadApp, createClientSecret, getAadAppByClientId, getAadAppFull, updateAadApp,
} from '../src/apps/graph.js';

interface GraphFailureCase {
  action: string;
  run: () => Promise<unknown>;
}

const cases: GraphFailureCase[] = [
  { action: 'create AAD app', run: () => createAadApp('token', 'Test app') },
  { action: 'look up AAD app', run: () => getAadAppByClientId('token', 'client-id') },
  { action: 'get AAD app', run: () => getAadAppFull('token', 'object-id') },
  { action: 'update AAD app', run: () => updateAadApp('token', 'object-id', { displayName: 'Updated' }) },
  { action: 'create client secret', run: () => createClientSecret('token', 'object-id') },
];

describe('Graph HTTP errors', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(cases)('labels the original server response when failing to $action', async ({ action, run }) => {
    const body = { error: { code: 'Authorization_RequestDenied', message: 'Insufficient privileges' } };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json(body, { status: 403, statusText: 'Forbidden' })
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(run()).rejects.toMatchObject({
      name: 'CliError', code: 'UNKNOWN', statusCode: 403,
      message: `Failed to ${action}: 403 Forbidden. Server response: ${JSON.stringify(body)}`,
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
