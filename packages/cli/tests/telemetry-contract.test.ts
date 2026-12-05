import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { CliError } from '../src/utils/errors.js';
import {
  createEvent,
  errorCategory,
  identityIsValid,
  scrubMessage,
  type EventContext,
  type TelemetryFields,
} from '../src/telemetry/contract.js';

function context(privacyApproved = false): EventContext {
  return {
    invocationId: randomUUID(),
    cliVersion: '3.0.0',
    os: process.platform,
    nodeVersion: process.version,
    environment: 'int',
    privacyApproved,
    account: null,
  };
}

describe('telemetry event contract', () => {
  it('keeps the original UTC time, literal names, numeric durations and only allowlisted fields', () => {
    const fields: TelemetryFields = {
      result: 'succeeded',
      durationMs: 12.6,
      correlationId: randomUUID(),
    };
    Object.assign(fields, {
      commandArguments: 'must-not-leak',
      exception: new Error('must-not-leak'),
      username: 'canary@example.invalid',
      endpoint: 'https://example.invalid/private',
    });
    const recorded = new Date(Date.now() - 7 * 86400000);
    const event = createEvent('cli.first_use', fields, context(), recorded);
    expect(event).toBeDefined();
    expect(event?.name).toBe('TeamsSDKCLI');
    expect(event?.time).toBe(recorded.toISOString());
    expect(event?.data['AppInfo.Host']).toBe('cli');
    expect(event?.data.durationMs).toBe(13);
    expect(JSON.stringify(event)).not.toMatch(/must-not-leak|example\.invalid|exception|Arguments/);
  });

  it('omits empty optional values and rejects invalid durations instead of changing column types', () => {
    const fields: TelemetryFields = { result: 'started', correlationId: randomUUID() };
    Object.assign(fields, { message: '', source: null, appId: undefined });
    const event = createEvent('cli.first_use', fields, context());
    expect(event?.data).not.toHaveProperty('message');
    expect(event?.data).not.toHaveProperty('source');
    expect(event?.data).not.toHaveProperty('appId');
    for (const durationMs of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      expect(
        createEvent(
          'cli.first_use',
          { result: 'succeeded', durationMs, correlationId: randomUUID() },
          context()
        )
      ).toBeUndefined();
    }
  });

  it('does not collect account identifiers while the privacy gate is off', () => {
    const common = context();
    common.account = { localAccountId: randomUUID(), tenantId: randomUUID() };
    const event = createEvent(
      'cli.first_use',
      { result: 'started', correlationId: randomUUID() },
      common
    );
    expect(event?.data).not.toHaveProperty('UserInfo.TenantId');
    expect(event?.ext?.user).toBeUndefined();
  });

  it('uses the signed-in local account and tenant, never a home-account fallback', () => {
    const common = context(true);
    const account = {
      localAccountId: randomUUID(),
      tenantId: randomUUID(),
      homeAccountId: `${randomUUID()}.${randomUUID()}`,
    };
    common.account = account;
    const event = createEvent(
      'cli.first_use',
      { result: 'started', correlationId: randomUUID() },
      common
    );
    expect(event?.data['UserInfo.TenantId']).toBe(account.tenantId);
    expect(event?.ext?.user?.localId).toBe(`a:${account.localAccountId}`);
    expect(JSON.stringify(event)).not.toContain(account.homeAccountId);
    common.account = { ...account, localAccountId: 'canary@example.invalid' };
    expect(
      createEvent('cli.first_use', { result: 'started', correlationId: randomUUID() }, common)
    ).toBeUndefined();
  });

  it('drops invalid identity and identity-bearing summaries at the final validation boundary', () => {
    const common = context(true);
    common.account = { localAccountId: randomUUID(), tenantId: randomUUID() };
    const event = createEvent(
      'cli.first_use',
      { result: 'started', correlationId: randomUUID() },
      common
    );
    if (!event) throw new Error('Expected a valid fixture event.');
    expect(identityIsValid(event)).toBe(true);
    event.data['UserInfo.TenantId'] = 'canary@example.invalid';
    expect(identityIsValid(event)).toBe(false);
    event.data['UserInfo.TenantId'] = randomUUID();
    event.data.telemetryMarker = 'cli.summary';
    expect(identityIsValid(event)).toBe(false);
  });

  it('never forwards arbitrary message text, identifiers or custom template names', () => {
    const fields: TelemetryFields = {
      result: 'started',
      correlationId: randomUUID(),
      language: 'python',
      template: 'private-project-name',
      message: 'canary@example.invalid',
    };
    const event = createEvent('project.create', fields, context());
    expect(event?.data.template).toBe('custom');
    expect(event?.data).not.toHaveProperty('message');
    expect(JSON.stringify(event)).not.toContain('private-project-name');
  });

  it('keeps link and one-shot rows out of operation outcome counts', () => {
    const event = createEvent(
      'app.register',
      {
        source: 'link',
        appId: randomUUID(),
        teamsAppId: randomUUID(),
        result: 'succeeded',
        durationMs: 100,
        errorCode: 'UNKNOWN',
      },
      context()
    );
    expect(event?.data.source).toBe('link');
    expect(event?.data).not.toHaveProperty('result');
    expect(event?.data).not.toHaveProperty('durationMs');
    expect(event?.data).not.toHaveProperty('errorCode');
    const version = createEvent(
      'cli.version_change',
      { previousVersion: '2.0.0', result: 'succeeded' },
      context()
    );
    expect(version?.data).not.toHaveProperty('result');
  });
});

describe('telemetry minimization', () => {
  it('scrubs GUIDs and bot and Azure resource paths from message text', () => {
    const id = randomUUID();
    const message = scrubMessage(
      `Bot ${id} /botframework/${id}/settings /subscriptions/${id}/resourceGroups/private/providers/Microsoft.BotService/botServices/private`
    );
    expect(message).not.toContain(id);
    expect(message).not.toContain('/botframework/');
    expect(message).not.toContain('/subscriptions/');
    expect(message).not.toContain('resourceGroups/private');
  });

  it.each([
    [new CliError('AUTH_REQUIRED', 'sensitive error'), 'AUTH_REQUIRED'],
    [Object.assign(new Error('sensitive error'), { code: 'ECONNRESET' }), 'NETWORK'],
    [Object.assign(new Error('sensitive error'), { code: 'ENOENT' }), 'FILESYSTEM'],
    [Object.assign(new Error('sensitive error'), { statusCode: 503 }), 'HTTP_503'],
    [Object.assign(new Error('sensitive error'), { code: 'commander.unknownOption' }), 'USAGE'],
    [new Error('email@example.invalid C:\\private\\secret'), 'UNKNOWN'],
  ])('uses structured error categories without error text', (error, expected) => {
    expect(errorCategory(error)).toBe(expected);
  });
});
