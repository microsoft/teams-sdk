import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockFetchAppDetailsV2 = vi.fn();
const mockFetchBot = vi.fn();
const mockGetConfig = vi.fn();
const mockLocation = vi.fn();
const mockAzInstalled = vi.fn();
const mockAzLoggedIn = vi.fn();
const mockDiscover = vi.fn();
const mockAzureEndpoint = vi.fn();

vi.mock('../src/apps/api.js', () => ({
  fetchApp: vi.fn(),
  fetchAppDetailsV2: mockFetchAppDetailsV2,
}));
vi.mock('../src/apps/tdp.js', () => ({ fetchBot: mockFetchBot }));
vi.mock('../src/apps/bot-communication.js', () => ({
  getBotCommunicationConfiguration: mockGetConfig,
}));
vi.mock('../src/apps/bot-location.js', () => ({ getBotLocation: mockLocation }));
vi.mock('../src/apps/bot-handler.js', () => ({
  discoverAzureBot: mockDiscover, getAzureBotEndpoint: mockAzureEndpoint,
}));
vi.mock('../src/utils/az.js', () => ({
  isAzInstalled: mockAzInstalled, isAzLoggedIn: mockAzLoggedIn,
}));
vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({ start: vi.fn().mockReturnThis(), stop: vi.fn() }),
}));

const { fetchAppDetail } = await import('../src/apps/home.js');

const summary = { teamsAppId: 'app-1' } as Parameters<typeof fetchAppDetail>[0];

describe('fetchAppDetail socketMode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchAppDetailsV2.mockResolvedValue({ teamsAppId: 'app-1', bots: [{ botId: 'bot-1' }] });
    mockFetchBot.mockResolvedValue({ messagingEndpoint: '' });
    mockLocation.mockResolvedValue('tm');
    mockAzInstalled.mockResolvedValue(false);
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
    mockFetchAppDetailsV2.mockResolvedValue({ teamsAppId: 'app-1', bots: [] });

    expect((await fetchAppDetail(summary, 'token', true)).socketMode).toBeNull();
    expect(mockGetConfig).not.toHaveBeenCalled();
  });

  it('reports socket mode for Azure bots too', async () => {
    mockLocation.mockResolvedValue('azure');
    mockFetchBot.mockRejectedValue(new Error('Not found'));
    mockGetConfig.mockResolvedValue({ endpointConfiguration: { supportsSocketMode: true } });

    const result = await fetchAppDetail(summary, 'token', true);

    expect(mockGetConfig).toHaveBeenCalledWith('token', 'bot-1');
    expect(result.socketMode).toBe(true);
    expect(result.endpoint).toBeNull();
  });

  it('reads an Azure endpoint using the discovered resource name', async () => {
    const azure = { subscription: 'sub', resourceGroup: 'rg', region: 'global', tenantId: 'tenant', name: 'custom-bot' };
    mockLocation.mockResolvedValue('azure');
    mockAzInstalled.mockResolvedValue(true);
    mockAzLoggedIn.mockResolvedValue(true);
    mockDiscover.mockResolvedValue(azure);
    mockAzureEndpoint.mockResolvedValue('https://example.com/api/messages');
    const result = await fetchAppDetail(summary, 'token', true);
    expect(result.endpoint).toBe('https://example.com/api/messages');
    expect(mockDiscover).toHaveBeenCalledWith('bot-1', true);
    expect(mockAzureEndpoint).toHaveBeenCalledWith(azure, 'bot-1');
    expect(mockFetchBot).not.toHaveBeenCalled();
  });

  it('does not require Azure CLI for Teams-managed endpoints', async () => {
    mockFetchBot.mockResolvedValue({ messagingEndpoint: 'https://example.com/messages' });
    expect((await fetchAppDetail(summary, 'token', true)).endpoint).toBe('https://example.com/messages');
    expect(mockAzInstalled).not.toHaveBeenCalled();
  });

  it('keeps app details available if Azure endpoint discovery fails', async () => {
    mockLocation.mockResolvedValue('azure');
    mockAzInstalled.mockResolvedValue(true);
    mockAzLoggedIn.mockResolvedValue(true);
    mockDiscover.mockRejectedValue(new Error('Azure forbidden'));
    const result = await fetchAppDetail(summary, 'token', true);
    expect(result.appDetails.teamsAppId).toBe('app-1');
    expect(result.endpoint).toBeNull();
  });
});
