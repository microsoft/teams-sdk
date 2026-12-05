import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvent, type RecordedEvent } from '../src/telemetry/contract.js';
import {
  TelemetryJournal,
  type RecordOptions,
  type RouteResolution,
} from '../src/telemetry/queue.js';
import {
  TelemetryState,
  type ConsentSession,
  type SupportedBoundary,
} from '../src/telemetry/state.js';
import { DESTINATIONS, destinationFor } from '../src/telemetry/destinations.js';

const fixtures: string[] = [];
const DAY = 86400000;
const metadata: RecordOptions = {
  tenantId: undefined,
  knownBoundary: false,
  attempt: undefined,
};

interface Fixture {
  state: TelemetryState;
  session: ConsentSession;
  journal: TelemetryJournal;
}

async function fixture(now: () => number = Date.now): Promise<Fixture> {
  const directory = await mkdtemp(join(tmpdir(), 'teams-telemetry-queue-'));
  fixtures.push(directory);
  const state = new TelemetryState(directory);
  await state.setPreference('on');
  const session = await state.session();
  if (!session) throw new Error('Expected an enrolled fixture.');
  return { state, session, journal: new TelemetryJournal(state, { now }) };
}

function event(
  invocationId: string = randomUUID(),
  recorded: Date = new Date(),
  result: 'started' | 'succeeded' = 'started'
): RecordedEvent {
  const value = createEvent(
    'cli.first_use',
    { correlationId: randomUUID(), result, ...(result === 'succeeded' ? { durationMs: 42 } : {}) },
    {
      invocationId,
      cliVersion: '3.0.0',
      os: process.platform,
      nodeVersion: process.version,
      environment: 'int',
      privacyApproved: false,
      account: null,
    },
    recorded
  );
  if (!value) throw new Error('Expected a valid fixture event.');
  return value;
}

function route(boundary: SupportedBoundary, tenantId = randomUUID()): RouteResolution {
  return { boundary, tenantId, resolvedAt: new Date().toISOString() };
}

afterEach(async () => {
  for (const directory of fixtures.splice(0)) await rm(directory, { recursive: true, force: true });
});

describe('pre-boundary journal', () => {
  it('keeps original event time and sequence without creating any installation identity', async () => {
    const { state, session, journal } = await fixture();
    const recorded = event(randomUUID(), new Date(Date.now() - 7 * DAY));
    const row = await journal.record(session, recorded, metadata);
    expect(row?.sequence).toBe(1);
    const data = await state.read(session);
    expect(data?.queue[0].event.time).toBe(recorded.time);
    expect(data?.queue[0].event.data.installationId).toBeUndefined();
    expect(data?.queue[0].assignment).toBeUndefined();
    expect(data?.installations).toEqual([]);
    expect(data?.queueAnchor).toBe(recorded.time);
  });

  it('claims first use with its queued start in one competing write', async () => {
    const { state, session, journal } = await fixture();
    const rows = await Promise.all([
      journal.record(session, event(), { ...metadata, firstUse: true }),
      journal.record(session, event(), { ...metadata, firstUse: true }),
    ]);
    expect(rows.filter(Boolean)).toHaveLength(1);
    const data = await state.read(session);
    expect(data?.firstUseClaimed).toBe(true);
    expect(data?.queue).toHaveLength(1);
    expect(data?.nextSequence).toBe(2);
  });

  it('caps at 100 oldest-first while preserving the original 30-day anchor', async () => {
    const now = Date.now();
    const { state, session, journal } = await fixture(() => now);
    const original = new Date(now - 29 * DAY);
    await journal.record(session, event(randomUUID(), original), metadata);
    for (let index = 0; index < 101; index++) {
      await journal.record(session, event(), metadata);
    }
    const data = await state.read(session);
    expect(data?.queue).toHaveLength(100);
    expect(data?.queue[0].sequence).toBe(3);
    expect(data?.queue[99].sequence).toBe(102);
    expect(data?.queueAnchor).toBe(original.toISOString());
  });

  it('expires at the original 30-day deadline without a summary or resetting first use', async () => {
    let now = Date.now();
    const { state, session, journal } = await fixture(() => now);
    await journal.record(session, event(randomUUID(), new Date(now)), {
      ...metadata,
      firstUse: true,
    });
    now += 30 * DAY - 1;
    await journal.expire(session);
    expect((await state.read(session))?.queue).toHaveLength(1);
    now += 1;
    await journal.expire(session);
    const data = await state.read(session);
    expect(data?.queue).toEqual([]);
    expect(data?.queueAnchor).toBeUndefined();
    expect(data?.firstUseClaimed).toBe(true);
    expect(data?.installations).toEqual([]);
  });
});

describe('boundary assignment and receipts', () => {
  it.each<SupportedBoundary>(['commercial', 'emea', 'edps', 'gcc'])(
    'assigns one installation to %s only after resolution',
    async (boundary: SupportedBoundary) => {
      const { state, session, journal } = await fixture();
      const invocation = randomUUID();
      await journal.record(session, event(invocation), metadata);
      const batches = await journal.prepare(session, invocation, route(boundary));
      expect(batches).toHaveLength(1);
      expect(batches[0].boundary).toBe(boundary);
      expect(batches[0].events[0].data.installationId).toBe(batches[0].installationId);
      expect(batches[0].events[0].data.sequence).toBe(1);
      expect((await state.read(session))?.installations).toEqual([
        { boundary, id: batches[0].installationId },
      ]);
    }
  );

  it.each(['unknown', 'gcc-high', 'dod', 'sovereign'] as const)(
    'never sends or creates installation IDs for %s',
    async (boundary) => {
      const { state, session, journal } = await fixture();
      const invocation = randomUUID();
      await journal.record(session, event(invocation), metadata);
      expect(
        await journal.prepare(session, invocation, { boundary, tenantId: randomUUID() })
      ).toEqual([]);
      expect((await state.read(session))?.installations).toEqual([]);
    }
  );

  it('acknowledges only true 200/204 and only sequences in the actual body', async () => {
    const { state, session, journal } = await fixture();
    const invocation = randomUUID();
    await journal.record(session, event(invocation), metadata);
    await journal.record(session, event(invocation), metadata);
    await journal.prepare(session, invocation, route('emea'));
    expect(await journal.beginRequest(session, invocation, [1])).toBe(true);
    await journal.receipt(session, invocation, [1], 206);
    expect((await state.read(session))?.queue).toHaveLength(2);
    await journal.receipt(session, invocation, [999, 2], 200);
    expect((await state.read(session))?.queue).toHaveLength(2);
    await journal.receipt(session, invocation, [1], 204);
    expect((await state.read(session))?.queue.map((row) => row.sequence)).toEqual([2]);
    expect((await state.read(session))?.queue[0].attempts).toBe(0);
    expect(await journal.beginRequest(session, invocation, [2])).toBe(true);
    await journal.receipt(session, invocation, [2], 200);
    expect((await state.read(session))?.queue).toEqual([]);
  });

  it('does not resend in one command, retains failures across commands, and stops after three', async () => {
    const { state, session, journal } = await fixture();
    const original = randomUUID();
    await journal.record(session, event(original), metadata);
    const resolution = route('commercial');
    let invocation = original;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const batches = await journal.prepare(session, invocation, resolution);
      expect(batches).toHaveLength(1);
      expect(await journal.beginRequest(session, invocation, [1])).toBe(true);
      expect(await journal.beginRequest(session, invocation, [1])).toBe(false);
      await journal.receipt(session, invocation, [1], 503);
      await journal.finish(session, invocation);
      expect((await state.read(session))?.queue).toHaveLength(attempt < 3 ? 1 : 0);
      invocation = randomUUID();
    }
  });

  it('drops known-boundary current rows on failure without scheduling a later attempt', async () => {
    const { state, session, journal } = await fixture();
    const invocation = randomUUID();
    await journal.record(session, event(invocation), { ...metadata, knownBoundary: true });
    await journal.prepare(session, invocation, route('commercial'));
    expect(await journal.beginRequest(session, invocation, [1])).toBe(true);
    await journal.receipt(session, invocation, [1], 0);
    await journal.finish(session, invocation);
    expect((await state.read(session))?.queue).toEqual([]);
  });

  it('evacuates current once-only rows before HTTP so a deadline cannot leave a retry backlog', async () => {
    const { state, session, journal } = await fixture();
    const invocation = randomUUID();
    await journal.record(session, event(invocation), { ...metadata, knownBoundary: true });
    const batches = await journal.prepare(session, invocation, route('commercial'));
    expect(batches).toHaveLength(1);
    expect((await state.read(session))?.queue).toEqual([]);
    expect(await journal.beginRequest(session, invocation, [1])).toBe(true);
    expect(await journal.beginRequest(session, invocation, [1])).toBe(false);
    await journal.finish(session, invocation);
    expect((await state.read(session))?.queue).toEqual([]);
  });

  it('authorizes a once-only sequence in only one competing native request', async () => {
    const { session, journal } = await fixture();
    const invocation = randomUUID();
    await journal.record(session, event(invocation), { ...metadata, knownBoundary: true });
    await journal.prepare(session, invocation, route('commercial'));
    const requests = await Promise.all([
      journal.beginRequest(session, invocation, [1]),
      journal.beginRequest(session, invocation, [1]),
    ]);
    expect(requests.filter(Boolean)).toHaveLength(1);
  });

  it('assigns the whole invocation before a partial body, and never restamps the remainder', async () => {
    const { state, session, journal } = await fixture();
    const original = randomUUID();
    await journal.record(session, event(original), metadata);
    await journal.record(session, event(original), metadata);
    const first = await journal.prepare(session, original, route('commercial'));
    expect(await journal.beginRequest(session, original, [1])).toBe(true);
    await journal.receipt(session, original, [1], 200);
    await journal.finish(session, original);
    const next = randomUUID();
    const later = await journal.prepare(session, next, route('edps'));
    expect(later).toHaveLength(1);
    expect(later[0].boundary).toBe('commercial');
    expect(later[0].installationId).toBe(first[0].installationId);
    expect(later[0].events[0].data.invocationId).toBe(original);
  });

  it('does not assign a queued tenant to a different tenant resolution', async () => {
    const { state, session, journal } = await fixture();
    const tenantA = randomUUID();
    const invocation = randomUUID();
    await journal.record(session, event(invocation), { ...metadata, tenantId: tenantA });
    await journal.prepare(session, invocation, { boundary: 'unknown', tenantId: tenantA });
    expect(await journal.prepare(session, randomUUID(), route('emea', randomUUID()))).toEqual([]);
    expect((await state.read(session))?.queue[0].assignment).toBeUndefined();
    const matching = await journal.prepare(session, randomUUID(), route('commercial', tenantA));
    expect(matching).toHaveLength(1);
    expect(matching[0].boundary).toBe('commercial');
  });

  it('cannot send or update a queued record after effective revocation', async () => {
    const { state, session, journal } = await fixture();
    const invocation = randomUUID();
    await journal.record(session, event(invocation), metadata);
    await journal.prepare(session, invocation, route('commercial'));
    await state.setPreference('off');
    expect(await journal.beginRequest(session, invocation, [1])).toBe(false);
    await journal.receipt(session, invocation, [1], 200);
    expect(await state.preference()).toBe('off');
    expect(await state.read(session)).toBeUndefined();
  });
});

describe('draft destinations', () => {
  it('has no configured key or environment-variable key override', () => {
    expect(DESTINATIONS.every((destination) => destination.key === undefined)).toBe(true);
    for (const boundary of ['commercial', 'emea', 'edps', 'gcc'] as const) {
      expect(destinationFor(boundary, DESTINATIONS)).toBeUndefined();
    }
    expect(destinationFor('unknown', DESTINATIONS)).toBeUndefined();
  });
});
