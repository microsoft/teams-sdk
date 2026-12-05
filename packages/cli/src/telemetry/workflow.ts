import type { FinalizationScope } from './budget.js';
import { getTelemetry, type TelemetryTracker } from './context.js';
import { currentOperation } from './operations.js';
import { bindCredentialsProject, findProjectAttempt } from './projects.js';

export async function observeWorkflowReady(
  tracker: TelemetryTracker,
  scope: FinalizationScope,
  versionEligible: boolean,
  cwd = process.cwd()
): Promise<void> {
  if (!tracker.debug && (!tracker.enabled || !tracker.workflowEnabled)) return;
  try {
    tracker.setAttempt(await findProjectAttempt(tracker, cwd, { scope }));
    if (versionEligible && !scope.signal.aborted) {
      await tracker.track('cli.version_change', {}, { scope });
    }
  } catch {
    /* Fail open. */
  }
}

export async function completeRegistration(credentialsFile: string | undefined): Promise<void> {
  try {
    const tracker = getTelemetry();
    const operation = currentOperation('app.register');
    if (!operation?.active) return;
    if (!tracker.attempt && credentialsFile) {
      const attempt = await bindCredentialsProject(tracker, credentialsFile, process.cwd());
      if (attempt) {
        tracker.setAttempt(attempt);
        operation.setAttempt(attempt);
      }
    }
    await operation.finish('succeeded');
  } catch {
    /* Observation must not affect credential output. */
  }
}
