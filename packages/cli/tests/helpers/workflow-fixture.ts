import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTelemetryTracker, type TelemetryTracker } from '../../src/telemetry/context.js';
import { createTelemetryRuntime } from '../../src/telemetry/runtime.js';
import { TelemetryState, type ConsentSession } from '../../src/telemetry/state.js';

export interface WorkflowFixture {
  root: string;
  cwd: string;
  state: TelemetryState;
  session: ConsentSession;
  tracker: TelemetryTracker;
}

export async function workflowFixture(enabled = true): Promise<WorkflowFixture> {
  const root = await mkdtemp(join(tmpdir(), 'teams-workflow-'));
  const cwd = join(root, 'work');
  await mkdir(cwd);
  const state = new TelemetryState(join(root, 'data'));
  if (!(await state.setPreference('on'))) throw new Error('Fixture consent failed.');
  const session = await state.session();
  if (!session) throw new Error('Fixture session missing.');
  const tracker = await createTelemetryRuntime({
    state,
    version: '3.0.0',
    env: {},
    workflowEnabled: enabled,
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
  setTelemetryTracker(tracker);
  return { root, cwd, state, session, tracker };
}
