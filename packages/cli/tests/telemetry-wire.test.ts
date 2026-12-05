import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createEvent, ZERO_ID, type RecordedEvent } from '../src/telemetry/contract.js';
import { createSender, createTelemetryClient } from '../src/telemetry/sender.js';
import {
  previewWireEvent,
  serializeWireEvent,
  SDK_VERSION,
  wireBodyIsValid,
} from '../src/telemetry/wire.js';
import {
  startCollector,
  type StubCollector,
  type WireEvent,
} from './helpers/telemetry-collector.js';

const KEY = '00000000000000000000000000000000-00000000-0000-0000-0000-000000000000-0000';
const collectors: StubCollector[] = [];

function event(result: 'started' | 'succeeded', sequence: number): RecordedEvent {
  const recorded = createEvent(
    'cli.first_use',
    { correlationId: randomUUID(), result, ...(result === 'succeeded' ? { durationMs: 13 } : {}) },
    {
      invocationId: randomUUID(),
      cliVersion: '3.0.0',
      os: process.platform,
      nodeVersion: process.version,
      environment: 'int',
      privacyApproved: true,
      account: { tenantId: randomUUID(), localAccountId: randomUUID() },
    }
  );
  if (!recorded) throw new Error('Expected a complete event.');
  recorded.data.sequence = sequence;
  recorded.data.installationId = randomUUID();
  return recorded;
}

afterEach(async () => {
  for (const collector of collectors.splice(0)) await collector.close();
});

describe('pinned wire preview and final privacy boundary', () => {
  it('matches the actual pinned SDK request body byte-for-byte without importing it for preview', async () => {
    const collector = await startCollector();
    collectors.push(collector);
    const first = event('started', 1);
    const second = event('succeeded', 2);
    const expected = [serializeWireEvent(first, KEY), serializeWireEvent(second, KEY)].join('\n');
    const sender = createSender();
    const client = await createTelemetryClient({
      endpointUrl: collector.url,
      instrumentationKey: KEY,
      sender,
    });
    client.trackEvent(first);
    client.trackEvent(second);
    await client.shutdown();
    expect(collector.state.requests).toHaveLength(1);
    expect(collector.state.requests[0].body).toBe(expected);
    expect(wireBodyIsValid(expected, KEY)).toBe(true);
    expect(first.ext).not.toHaveProperty('sdk');
    const actual: WireEvent = JSON.parse(collector.state.requests[0].body.split('\n')[0]);
    if (!actual.data || !actual.ext?.user)
      throw new Error('Expected the complete captured envelope.');
    for (const name of [
      'correlationId',
      'invocationId',
      'installationId',
      'UserInfo.TenantId',
    ] as const) {
      actual.data[name] = ZERO_ID;
    }
    actual.ext.user.localId = `a:${ZERO_ID}`;
    expect(previewWireEvent(first, 1)).toBe(JSON.stringify(actual));
  });

  it('zeros every exported identifier while keeping the exact wire shape and numeric metadata', () => {
    const source = event('succeeded', 7);
    source.data.appId = randomUUID();
    source.data.teamsAppId = randomUUID();
    source.data.attemptId = randomUUID();
    source.data.attemptOrigin = 'new_project';
    const body = previewWireEvent(source, 7);
    expect(body).not.toContain(source.data.invocationId);
    expect(body).not.toContain(source.data['UserInfo.TenantId']);
    expect(body).not.toContain(source.ext.user?.localId);
    const preview: RecordedEvent = JSON.parse(body);
    expect(preview.data.sequence).toBe(7);
    expect(preview.data.durationMs).toBe(13);
    expect(preview.data['AppInfo.Host']).toBe('cli');
    expect(preview.ext.user?.localId).toBe('a:00000000-0000-0000-0000-000000000000');
  });

  it('rejects an unexpected field or extension in the actual SDK envelope', () => {
    const valid: WireEvent = JSON.parse(serializeWireEvent(event('succeeded', 1), KEY));
    const badField = structuredClone(valid);
    if (!badField.data) throw new Error('Expected event data.');
    Object.assign(badField.data, { rawError: 'canary@example.invalid' });
    expect(wireBodyIsValid(JSON.stringify(badField), KEY)).toBe(false);
    const badExtension = structuredClone(valid);
    if (!badExtension.ext) throw new Error('Expected event extensions.');
    Object.assign(badExtension.ext, { device: { id: 'canary@example.invalid' } });
    expect(wireBodyIsValid(JSON.stringify(badExtension), KEY)).toBe(false);
    const wrongIdentity = structuredClone(valid);
    if (!wrongIdentity.ext?.user) throw new Error('Expected user extension.');
    wrongIdentity.ext.user.localId = 'a:canary@example.invalid';
    expect(wireBodyIsValid(JSON.stringify(wrongIdentity), KEY)).toBe(false);
  });

  it('does not let extra raw SDK fields bypass the CLI privacy boundary', async () => {
    const collector = await startCollector();
    collectors.push(collector);
    const client = await createTelemetryClient({
      endpointUrl: collector.url,
      instrumentationKey: KEY,
      sender: createSender(),
    });
    const data = event('started', 1).data;
    Object.assign(data, { rawError: 'canary@example.invalid', path: 'C:\\private\\secret' });
    client.track(data);
    await client.shutdown();
    expect(collector.state.requests).toEqual([]);
  });

  it.each([
    {
      label: 'cache-control value',
      header: { 'cache-control': 'canary@example.invalid' },
      query: '',
    },
    {
      label: 'content-type value',
      header: { 'content-type': 'canary@example.invalid' },
      query: '',
    },
    { label: 'cors value', header: {}, query: '?cors=canary%40example.invalid' },
    { label: 'query content type', header: {}, query: '?content-type=canary%40example.invalid' },
    {
      label: 'duplicate query value',
      header: {},
      query: '?cors=true&cors=canary%40example.invalid',
    },
  ])('rejects an unexpected $label before creating a native request', async ({ header, query }) => {
    const collector = await startCollector();
    collectors.push(collector);
    const sender = createSender();
    sender.setEnvelope(collector.url, KEY, true);
    await new Promise<void>((resolve): void => {
      sender.override.sendPOST(
        {
          urlString: `${collector.url}${query}`,
          data: serializeWireEvent(event('started', 1), KEY),
          headers: {
            'client-id': 'NO_AUTH',
            'client-version': SDK_VERSION,
            apikey: KEY,
            'upload-time': Date.now().toString(),
            'cache-control': 'no-cache, no-store',
            'content-type': 'application/x-json-stream',
            ...header,
          },
        },
        (): void => {
          resolve();
        }
      );
    });
    expect(collector.state.requests).toEqual([]);
    expect(sender.requests).toBe(0);
    expect(sender.results[0].attempted).toBe(false);
  });
});
