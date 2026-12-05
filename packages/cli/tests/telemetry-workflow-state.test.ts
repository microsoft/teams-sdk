import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createTelemetryRuntime } from '../src/telemetry/runtime.js';
import {
  NOOP_TELEMETRY,
  setTelemetryTracker,
  type TelemetryTracker,
} from '../src/telemetry/context.js';
import { observeWorkflowReady } from '../src/telemetry/workflow.js';
import { bindProjectAttempt, newProjectAttempt } from '../src/telemetry/projects.js';
import { workflowFixture, type WorkflowFixture } from './helpers/workflow-fixture.js';

const fixtures: WorkflowFixture[] = [];
const trackers: TelemetryTracker[] = [];
async function setup(enabled = true): Promise<WorkflowFixture> {
  const fixture = await workflowFixture(enabled);
  fixtures.push(fixture);
  return fixture;
}
async function runtime(fixture: WorkflowFixture, version: string): Promise<TelemetryTracker> {
  const tracker = await createTelemetryRuntime({
    state: fixture.state,
    version,
    env: {},
    workflowEnabled: true,
    accountProvider: async () => null,
    resolver: async () => 'unknown',
    destinations: [
      {
        boundary: 'commercial',
        endpointUrl: 'http://127.0.0.1:1/OneCollector/1.0/',
        key: `${randomUUID()}-test`,
      },
    ],
  });
  trackers.push(tracker);
  return tracker;
}
function scope(): { deadline: number; signal: AbortSignal } {
  return { deadline: performance.now() + 1000, signal: new AbortController().signal };
}
afterEach(async () => {
  setTelemetryTracker(NOOP_TELEMETRY);
  for (const tracker of trackers.splice(0)) tracker.dispose();
  for (const fixture of fixtures.splice(0)) {
    fixture.tracker.dispose();
    await rm(fixture.root, { recursive: true, force: true });
  }
});

describe('workflow readiness and version state', () => {
  it('records first observation, upgrades, downgrades and revisits with their actual previous version', async () => {
    const fixture = await setup();
    for (const version of ['1.0.0', '1.1.0', '1.0.0', '1.1.0']) {
      const tracker = await runtime(fixture, version);
      await observeWorkflowReady(tracker, scope(), true, fixture.cwd);
      await tracker.finalize('succeeded');
    }
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows.map((row) => [row.event.data.cliVersion, row.event.data.previousVersion])).toEqual([
      ['1.0.0', undefined],
      ['1.1.0', '1.0.0'],
      ['1.0.0', '1.1.0'],
      ['1.1.0', '1.0.0'],
    ]);
    expect(rows.every((row) => row.event.data.result === undefined)).toBe(true);
  });

  it('observes the next loaded version rather than recording inside self-update', async () => {
    const fixture = await setup();
    const old = await runtime(fixture, '1.0.0');
    await observeWorkflowReady(old, scope(), true, fixture.cwd);
    await old.finalize('succeeded');
    const update = await runtime(fixture, '1.0.0');
    await observeWorkflowReady(update, scope(), false, fixture.cwd);
    await update.finalize('succeeded');
    const next = await runtime(fixture, '1.1.0');
    await observeWorkflowReady(next, scope(), true, fixture.cwd);
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows.map((row) => row.event.data.cliVersion)).toEqual(['1.0.0', '1.1.0']);
  });

  it('admits exactly one version row from two concurrent launches', async () => {
    const fixture = await setup();
    const pair = await Promise.all([runtime(fixture, '1.0.0'), runtime(fixture, '1.0.0')]);
    await Promise.all(
      pair.map((tracker) => observeWorkflowReady(tracker, scope(), true, fixture.cwd))
    );
    expect((await fixture.state.read(fixture.session))?.queue).toHaveLength(1);
    expect((await fixture.state.read(fixture.session))?.version).toBe('1.0.0');
  });

  it('resolves a known nested root before first use and version recording', async () => {
    const fixture = await setup();
    const attempt = newProjectAttempt(fixture.tracker);
    await bindProjectAttempt(fixture.tracker, fixture.cwd);
    const nested = join(fixture.cwd, 'App');
    await mkdir(nested);
    const tracker = await runtime(fixture, '1.0.0');
    await observeWorkflowReady(tracker, scope(), true, nested);
    await tracker.firstUse();
    const rows = (await fixture.state.read(fixture.session))?.queue ?? [];
    expect(rows.map((row) => row.event.data.attemptId)).toEqual([attempt?.id, attempt?.id]);
    expect(rows.every((row) => row.event.data.attemptOrigin === 'new_project')).toBe(true);
  });

  it('writes no version or project state while the workflow gate is off', async () => {
    const fixture = await setup(false);
    const before = await fixture.state.read(fixture.session);
    await observeWorkflowReady(fixture.tracker, scope(), true, fixture.cwd);
    expect(await fixture.state.read(fixture.session)).toEqual(before);
  });

  it('removes the stored version and projects on opt-out without resurrecting them on re-enrollment', async () => {
    const fixture = await setup();
    newProjectAttempt(fixture.tracker);
    await bindProjectAttempt(fixture.tracker, fixture.cwd);
    await observeWorkflowReady(fixture.tracker, scope(), true, fixture.cwd);
    expect((await fixture.state.read(fixture.session))?.version).toBeDefined();
    expect(await fixture.state.setPreference('off')).toBe(true);
    expect(await fixture.state.read(fixture.session)).toBeUndefined();
    expect(await fixture.state.setPreference('on')).toBe(true);
    const session = await fixture.state.session();
    expect(session).toBeDefined();
    const data = session ? await fixture.state.read(session) : undefined;
    expect(data?.version).toBeUndefined();
    expect(data?.projects).toBeUndefined();
  });
});
