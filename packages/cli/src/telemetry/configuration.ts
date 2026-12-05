import { getTelemetry, type TelemetryTracker } from './context.js';
import { beginOperation, currentOperation, withOperation, type Operation } from './operations.js';

const aggregates = new WeakMap<TelemetryTracker, Promise<Operation>>();

export async function beginConfiguration(): Promise<Operation> {
  const current = currentOperation('app.configure');
  if (current) return current;
  const tracker = getTelemetry();
  let operation = aggregates.get(tracker);
  if (!operation) {
    operation = beginOperation('app.configure', {}, 'requested_steps');
    aggregates.set(tracker, operation);
  }
  return operation;
}

export async function noteConfigurationFailure(error: unknown): Promise<void> {
  try {
    const operation = currentOperation('app.configure') ?? (await aggregates.get(getTelemetry()));
    if (error instanceof Error && error.name === 'ExitPromptError') operation?.cancel();
    else operation?.fail(error);
  } catch {
    /* Observation must not affect the update. */
  }
}

export async function completeConfiguration(): Promise<void> {
  try {
    await currentOperation('app.configure')?.finish('succeeded');
  } catch {
    /* Observation must not affect subsequent app edits. */
  }
}

export async function configurationStep<T>(action: () => Promise<T>): Promise<T> {
  await beginConfiguration();
  try {
    return await action();
  } catch (error) {
    await noteConfigurationFailure(error);
    throw error;
  }
}

export function configurationAction<A extends unknown[], R>(
  action: (...args: A) => Promise<R>,
  requested: (...args: A) => boolean
): (...args: A) => Promise<R> {
  return (...args: A): Promise<R> =>
    requested(...args)
      ? withOperation('app.configure', {}, (): Promise<R> => action(...args))
      : action(...args);
}
