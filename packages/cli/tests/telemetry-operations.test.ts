import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { NOOP_TELEMETRY, setTelemetryTracker } from '../src/telemetry/context.js';
import { beginOperation, withOperation } from '../src/telemetry/operations.js';
import { CliError } from '../src/utils/errors.js';
import { workflowFixture, type WorkflowFixture } from './helpers/workflow-fixture.js';

const fixtures: WorkflowFixture[] = [];
async function setup(enabled = true): Promise<WorkflowFixture> {
  const fixture = await workflowFixture(enabled);
  fixtures.push(fixture);
  return fixture;
}

afterEach(async () => {
  setTelemetryTracker(NOOP_TELEMETRY);
  for (const fixture of fixtures.splice(0)) {
    fixture.tracker.dispose();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

describe('workflow operation observations', () => {
  it('records intent before the action, preserves its result, and pairs a rounded outcome', async () => {
    const fixture = await setup();
    const result = await withOperation('auth.login', {}, async (operation) => {
      const before = await fixture.state.read(fixture.session);
      expect(before?.queue.map((row) => row.event.data.result)).toEqual(['started']);
      operation.setFields({ source: 'cached' });
      return 42;
    });
    expect(result).toBe(42);
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows.map((row) => row.event.data.result)).toEqual(['started', 'succeeded']);
    expect(rows[1].event.data.source).toBe('cached');
    expect(rows[0].event.data.correlationId).toBe(rows[1].event.data.correlationId);
    expect(Number.isInteger(rows[1].event.data.durationMs)).toBe(true);
  });

  it('allocates a new correlation on retry without duplicating a nested shared helper', async () => {
    const fixture = await setup();
    for (let retry = 0; retry < 2; retry++) {
      await withOperation('project.create', {}, async (outer) => {
        await withOperation('project.create', {}, async (inner) => {
          expect(inner.correlationId).toBe(outer.correlationId);
        });
      });
    }
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows).toHaveLength(4);
    expect(rows[0].event.data.correlationId).not.toBe(rows[2].event.data.correlationId);
  });

  it('preserves the exact business error and never records its sensitive text', async () => {
    const fixture = await setup();
    const error = new CliError('AUTH_TOKEN_FAILED', 'sensitive-operation-canary');
    await expect(
      withOperation('auth.login', {}, async () => {
        throw error;
      })
    ).rejects.toBe(error);
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows[1].event.data).toMatchObject({ result: 'failed', errorCode: 'AUTH_TOKEN_FAILED' });
    expect(JSON.stringify(rows)).not.toContain('sensitive-operation-canary');
  });

  it('starts a fresh operation after an earlier nested operation has explicitly ended', async () => {
    const fixture = await setup();
    await withOperation('app.register', {}, async (earlier) => {
      await earlier.finish('succeeded');
      await withOperation('app.register', {}, async (later) => {
        expect(later.active).toBe(true);
        expect(later.correlationId).not.toBe(earlier.correlationId);
      });
    });
    expect((await fixture.state.read(fixture.session))?.queue).toHaveLength(4);
  });

  it('records a real prompt cancellation and preserves the original exception', async () => {
    const fixture = await setup();
    const error = new Error('not-exported');
    error.name = 'ExitPromptError';
    await expect(
      withOperation('project.create', {}, async () => {
        throw error;
      })
    ).rejects.toBe(error);
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows[1].event.data.result).toBe('cancelled');
    expect(rows[1].event.data.errorCode).toBeUndefined();
  });

  it('does not translate a confirmation decline or a swallowed requested failure into success', async () => {
    const fixture = await setup();
    await withOperation('project.create', {}, async (operation) => {
      operation.cancel();
    });
    await withOperation('app.configure', {}, async (operation) => {
      operation.fail(new CliError('API_ERROR', 'private-response'));
      return 'business-return';
    });
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows.map((row) => row.event.data.result)).toEqual([
      'started',
      'cancelled',
      'started',
      'failed',
    ]);
    expect(rows[3].event.data.errorCode).toBe('API_ERROR');
  });

  it('finalizes open operations as cancelled through the shared finalization owner', async () => {
    const fixture = await setup();
    await beginOperation('auth.login', {});
    await fixture.tracker.finalize('cancelled');
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows.map((row) => row.event.data.result)).toEqual(['started', 'cancelled']);
    expect(Number.isInteger(rows[1].event.data.durationMs)).toBe(true);
  });

  it('retains confirmed partial registration IDs in one outcome-free link row', async () => {
    const fixture = await setup();
    const appId = randomUUID();
    const teamsAppId = randomUUID();
    const error = Object.assign(new Error('private-file-name'), { code: 'EACCES' });
    await expect(
      withOperation('app.register', {}, async (operation) => {
        operation.link({ teamsAppId });
        operation.link({ appId });
        throw error;
      })
    ).rejects.toBe(error);
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows).toHaveLength(3);
    const link = rows[2].event.data;
    expect(link).toMatchObject({ source: 'link', appId, teamsAppId });
    expect(link.result).toBeUndefined();
    expect(link.durationMs).toBeUndefined();
    expect(link.errorCode).toBeUndefined();
  });

  it('keeps hooks and workflow state inert while the workflow gate is off', async () => {
    const fixture = await setup(false);
    const before = await fixture.state.read(fixture.session);
    const result = await withOperation('project.create', {}, async () => 'unchanged');
    expect(result).toBe('unchanged');
    expect(await fixture.state.read(fixture.session)).toEqual(before);
  });
});
