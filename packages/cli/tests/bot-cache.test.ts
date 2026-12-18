import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { BotDetails } from '../src/apps/tdp.js';
import { apiFetch } from '../src/utils/http.js';
import { CliError } from '../src/utils/errors.js';
import { TDP_V2_BASE_URL } from '../src/utils/tdp-host.js';

// --- Mock state ---

const baseBot: BotDetails = {
  botId: 'bot-1',
  name: 'My Bot',
  messagingEndpoint: 'https://example.com/api/messages',
  callingEndpoint: null,
  description: 'a bot',
  configuredChannels: ['msteams'],
};

let serverBot: BotDetails = structuredClone(baseBot);
let serverStatus = 200;
let getCount = 0;
let deleteCount = 0;
const registrationsUrl = `${TDP_V2_BASE_URL}/v1.0/botregistrations`;

vi.mock('../src/utils/http.js', () => ({
  apiFetch: vi.fn(),
}));

import {
  fetchBot, updateBot, deleteBot, registerBot, fetchMeetingSubscription, setMeetingSubscription,
} from '../src/apps/tdp.js';
import { getBotLocation } from '../src/apps/bot-location.js';
import { invalidateBot } from '../src/apps/bot-cache.js';

describe('bot registrations and read cache', () => {
  beforeEach(() => {
    serverBot = structuredClone(baseBot);
    serverStatus = 200;
    getCount = 0;
    deleteCount = 0;
    invalidateBot();
    vi.mocked(apiFetch).mockReset();
    vi.mocked(apiFetch).mockImplementation(async (_url, init) => {
      const method = init?.method ?? 'GET';
      if (method === 'GET') {
        getCount++;
        if (serverStatus !== 200) return new Response('not found', { status: serverStatus });
        return Response.json(serverBot);
      }
      if (method === 'POST' || method === 'PUT') {
        serverBot = { ...serverBot, ...JSON.parse(String(init?.body)) as BotDetails };
        serverStatus = 200;
        return Response.json(serverBot);
      }
      if (method === 'DELETE') {
        deleteCount++;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected method: ${method}`);
    });
  });

  it('serves a second fetchBot for the same id from cache (one network GET)', async () => {
    const a = await fetchBot('token', 'bot-1');
    const b = await fetchBot('token', 'bot-1');

    expect(a.botId).toBe('bot-1');
    expect(b.messagingEndpoint).toBe(baseBot.messagingEndpoint);
    expect(getCount).toBe(1);
    expect(apiFetch).toHaveBeenCalledWith(`${registrationsUrl}/bot-1`, expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer token' }),
    }));
  });

  it('lets fetchBot and getBotLocation share a single network round-trip', async () => {
    await fetchBot('token', 'bot-1');
    const location = await getBotLocation('token', 'bot-1');

    expect(location).toBe('tm');
    expect(getCount).toBe(1);
  });

  it('caches a 404 as azure and serves it without another GET', async () => {
    serverStatus = 404;

    const location = await getBotLocation('token', 'bot-1');
    expect(location).toBe('azure');
    expect(getCount).toBe(1);

    // fetchBot on a known-azure bot still rejects, but makes no extra network call.
    await expect(fetchBot('token', 'bot-1')).rejects.toThrow();
    expect(getCount).toBe(1);
  });

  it('uses PUT and caches the authoritative registration, not the submitted fields', async () => {
    await fetchBot('token', 'bot-1');
    const saved = {
      ...baseBot,
      messagingEndpoint: 'https://new.example.com/api/messages',
      name: 'Server name',
      isSingleTenant: true,
      configuredChannels: ['msteams', 'm365extensions'],
    };
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(saved));

    await updateBot('token', { ...baseBot, messagingEndpoint: 'https://new.example.com/api/messages' });

    const after = await fetchBot('token', 'bot-1');
    expect(after).toEqual(saved);
    expect(getCount).toBe(1);
    expect(apiFetch).toHaveBeenLastCalledWith(`${registrationsUrl}/bot-1`, expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ ...baseBot, messagingEndpoint: 'https://new.example.com/api/messages' }),
    }));
  });

  it('re-fetches after deleteBot invalidates the cache', async () => {
    await fetchBot('token', 'bot-1');
    await deleteBot('token', 'bot-1');
    expect(apiFetch).toHaveBeenLastCalledWith(`${registrationsUrl}/bot-1`, expect.objectContaining({
      method: 'DELETE',
    }));
    await fetchBot('token', 'bot-1');

    expect(getCount).toBe(2);
    expect(deleteCount).toBe(1);
  });

  it('does not let callers corrupt the cached bot (clone safety)', async () => {
    const first = await fetchBot('token', 'bot-1');
    first.messagingEndpoint = 'mutated';
    first.configuredChannels.push('hacked');

    const second = await fetchBot('token', 'bot-1');
    expect(second.messagingEndpoint).toBe(baseBot.messagingEndpoint);
    expect(second.configuredChannels).toEqual(['msteams']);
    expect(getCount).toBe(1);
  });

  it('creates a single-tenant registration with Teams defaults and invalidates a cached 404', async () => {
    serverStatus = 404;
    await getBotLocation('token', 'bot-1');
    await expect(registerBot('token', {
      botId: 'bot-1', name: 'Created bot', endpoint: '',
    })).resolves.toMatchObject({ botId: 'bot-1', name: 'Created bot' });
    expect(apiFetch).toHaveBeenLastCalledWith(registrationsUrl, expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ Authorization: 'Bearer token', 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        botId: 'bot-1', name: 'Created bot', description: '', messagingEndpoint: '',
        callingEndpoint: '', configuredChannels: ['msteams'], isSingleTenant: true,
      }),
    }));
    expect(await getBotLocation('token', 'bot-1')).toBe('tm');
    expect(getCount).toBe(2);
  });

  it('preserves endpoint, description and channels when re-registering for rollback', async () => {
    await registerBot('token', {
      botId: baseBot.botId, name: baseBot.name, endpoint: baseBot.messagingEndpoint,
      description: 'Preserved description', callingEndpoint: 'https://example.com/calls',
      configuredChannels: ['msteams', 'm365extensions'],
    });
    const init = vi.mocked(apiFetch).mock.calls[0][1];
    expect(JSON.parse(String(init?.body))).toEqual({
      botId: baseBot.botId, name: baseBot.name, messagingEndpoint: baseBot.messagingEndpoint,
      description: 'Preserved description', callingEndpoint: 'https://example.com/calls',
      configuredChannels: ['msteams', 'm365extensions'], isSingleTenant: true,
    });
  });

  it.each([401, 403, 429, 500])('propagates read HTTP %s without caching it as Azure', async status => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response('service error', { status }));
    await expect(getBotLocation('token', 'bot-1')).rejects.toMatchObject({
      name: 'CliError', statusCode: status,
    });
    expect(await getBotLocation('token', 'bot-1')).toBe('tm');
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    null,
    { ...baseBot, botId: 'different-bot' },
    { ...baseBot, configuredChannels: null },
  ])('rejects invalid registration responses without caching them: %j', async body => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(body));
    await expect(fetchBot('token', 'bot-1')).rejects.toBeInstanceOf(CliError);
    expect(await fetchBot('token', 'bot-1')).toEqual(baseBot);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it.each(['invalid', 'mismatch', 'forbidden', 'transport'])(
    'preserves the prior cached registration after a %s update failure',
    async scenario => {
      await fetchBot('token', 'bot-1');
      if (scenario === 'transport') {
        vi.mocked(apiFetch).mockRejectedValueOnce(new TypeError('connection closed'));
      } else {
        vi.mocked(apiFetch).mockResolvedValueOnce(
          scenario === 'forbidden' ? new Response('denied', { status: 403 })
            : Response.json(scenario === 'invalid' ? null : { ...baseBot, botId: 'different-bot' })
        );
      }
      await expect(updateBot('token', { ...baseBot, name: 'Submitted name' })).rejects.toThrow();
      expect(await fetchBot('token', 'bot-1')).toEqual(baseBot);
      expect(getCount).toBe(1);
    }
  );

  it.each(['create', 'delete'])('preserves the cache and surfaces a failed %s with HTTP status', async action => {
    await fetchBot('token', 'bot-1');
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response('access denied', { status: 403 }));
    const request = action === 'create'
      ? registerBot('token', { botId: 'bot-1', name: 'Bot', endpoint: '' })
      : deleteBot('token', 'bot-1');
    await expect(request).rejects.toMatchObject({ name: 'CliError', statusCode: 403 });
    expect(await fetchBot('token', 'bot-1')).toEqual(baseBot);
    expect(getCount).toBe(1);
  });

  it('labels failed subscription responses with their original payload', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(
      { errorCode: 'Unavailable', errorMessage: 'Try later' },
      { status: 503, statusText: 'Service Unavailable' }
    ));
    await expect(setMeetingSubscription('token', 'bot-1', ['ParticipantJoined'])).rejects.toMatchObject({
      code: 'API_ERROR',
      statusCode: 503,
      message: 'Failed to set meeting subscription: 503 Service Unavailable. Server response: {"errorCode":"Unavailable","errorMessage":"Try later"}',
    });
  });

  it('encodes the bot ID as one URL segment', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ ...baseBot, botId: 'bot/id' }));
    await fetchBot('token', 'bot/id');
    expect(vi.mocked(apiFetch).mock.calls[0][0]).toBe(`${registrationsUrl}/bot%2Fid`);
  });
});

describe('bot meeting subscriptions', () => {
  beforeEach(() => {
    vi.mocked(apiFetch).mockReset();
  });

  it.each([{ eventTypes: [] }, { eventTypes: ['ParticipantJoined', 'ParticipantLeft'] }])(
    'reads the new subscription route: $eventTypes', async ({ eventTypes }) => {
      const subscription = { id: 'subscription-1', eventTypes };
      vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(subscription));
      expect(await fetchMeetingSubscription('token', 'bot-1')).toEqual(subscription);
      expect(apiFetch).toHaveBeenCalledWith(`${registrationsUrl}/bot-1/meetings/subscription`,
        expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer token' }) }));
    }
  );

  it('returns null only for an absent subscription', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await fetchMeetingSubscription('token', 'bot-1')).toBeNull();
  });

  it.each([401, 403, 429, 500])('throws on HTTP %s instead of treating it as no subscription', async status => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response('subscription read failed', { status }));
    await expect(fetchMeetingSubscription('token', 'bot-1')).rejects.toMatchObject({
      name: 'CliError', statusCode: status,
    });
  });

  it.each([null, { id: 'subscription-1', eventTypes: 'ParticipantJoined' }])(
    'rejects malformed subscription data before migration can delete a registration: %j', async body => {
      vi.mocked(apiFetch).mockResolvedValueOnce(Response.json(body));
      await expect(fetchMeetingSubscription('token', 'bot-1')).rejects.toBeInstanceOf(CliError);
    }
  );

  it('restores event types via PUT and accepts an empty success body', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response(null, { status: 200 }));
    await setMeetingSubscription('token', 'bot-1', ['ParticipantJoined', 'ParticipantLeft']);
    expect(apiFetch).toHaveBeenCalledWith(`${registrationsUrl}/bot-1/meetings/subscription`,
      expect.objectContaining({
        method: 'PUT',
        headers: expect.objectContaining({ Authorization: 'Bearer token', 'Content-Type': 'application/json' }),
        body: JSON.stringify(['ParticipantJoined', 'ParticipantLeft']),
      }));
  });

  it('does not report a failed subscription restore as success', async () => {
    vi.mocked(apiFetch).mockResolvedValueOnce(new Response('restore failed', { status: 500 }));
    await expect(setMeetingSubscription('token', 'bot-1', ['ParticipantJoined'])).rejects.toMatchObject({
      name: 'CliError', statusCode: 500,
    });
  });
});
