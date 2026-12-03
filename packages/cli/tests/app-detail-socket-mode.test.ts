import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invalidateAppDetails } from '../src/apps/app-details-cache.js';

const mockFetchOrbitApp = vi.fn();
const mockFetchBot = vi.fn();
const mockGetConfig = vi.fn();

vi.mock('../src/apps/orbit-api.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/apps/orbit-api.js')>(),
  fetchOrbitApp: mockFetchOrbitApp,
}));
vi.mock('../src/apps/tdp.js', () => ({ fetchBot: mockFetchBot }));
vi.mock('../src/apps/bot-communication.js', () => ({
  getBotCommunicationConfiguration: mockGetConfig,
}));
vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({ start: vi.fn().mockReturnThis(), stop: vi.fn() }),
}));

const { fetchAppDetail } = await import('../src/apps/home.js');

const summary = { teamsAppId: 'app-1' } as Parameters<typeof fetchAppDetail>[0];

describe('fetchAppDetail socketMode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidateAppDetails();
    mockFetchOrbitApp.mockResolvedValue({
      app: { appId: 'app-1', appProfile: { appDetails: { applicationManifest: {
        id: 'manifest-id', bots: [{ botId: 'bot-1' }],
      } } } }, etag: '"read"',
    });
    mockFetchBot.mockResolvedValue({ messagingEndpoint: '' });
  });

  it('reports the stored socket mode for a Teams-managed bot', async () => {
    mockGetConfig.mockResolvedValue({ endpointConfiguration: { supportsSocketMode: true } });

    const result = await fetchAppDetail(summary, 'token', true);

    expect(mockGetConfig).toHaveBeenCalledWith('token', 'bot-1');
    expect(result.socketMode).toBe(true);
  });

  it('treats a missing configuration as HTTP', async () => {
    mockGetConfig.mockResolvedValue(null);

    expect((await fetchAppDetail(summary, 'token', true)).socketMode).toBe(false);
  });

  it('returns null when the read fails', async () => {
    mockGetConfig.mockRejectedValue(new Error('Forbidden'));

    expect((await fetchAppDetail(summary, 'token', true)).socketMode).toBeNull();
  });

  it('skips the lookup when the app has no bot', async () => {
    mockFetchOrbitApp.mockResolvedValue({
      app: { appId: 'app-1', appProfile: { appDetails: { applicationManifest: {
        id: 'manifest-id', bots: [],
      } } } }, etag: '"read"',
    });

    expect((await fetchAppDetail(summary, 'token', true)).socketMode).toBeNull();
    expect(mockGetConfig).not.toHaveBeenCalled();
  });

  it('reports socket mode for Azure bots too', async () => {
    mockFetchBot.mockRejectedValue(new Error('Not found'));
    mockGetConfig.mockResolvedValue({ endpointConfiguration: { supportsSocketMode: true } });

    const result = await fetchAppDetail(summary, 'token', true);

    expect(mockGetConfig).toHaveBeenCalledWith('token', 'bot-1');
    expect(result.socketMode).toBe(true);
    expect(result.endpoint).toBeNull();
  });
});
