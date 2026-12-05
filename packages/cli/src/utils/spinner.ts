import { createSpinner as nanoCreateSpinner } from 'nanospinner';
import { Writable } from 'node:stream';
import {
  exitWithTelemetry,
  getCommandLifecycle,
  spinnerStarted,
  spinnerStopped,
} from '../telemetry/lifecycle.js';

type SpinnerSignal = 'SIGINT' | 'SIGTERM';
interface ManagedSignal {
  signal: SpinnerSignal;
  listener(signal?: NodeJS.Signals): void;
}

const devNull = new Writable({
  write(_chunk: Buffer, _enc: BufferEncoding, cb: (error?: Error | null) => void): void {
    cb();
  },
});

/**
 * Create a spinner. When `silent` is true, the spinner renders to a no-op
 * stream so no visual output appears, but the API contract is preserved.
 */
export function createSilentSpinner(
  text?: string,
  silent: boolean = false
): ReturnType<typeof nanoCreateSpinner> {
  const spinner = nanoCreateSpinner(
    text,
    silent ? { stream: devNull as NodeJS.WriteStream } : undefined
  );
  const managed: ManagedSignal[] = [];
  const signals: readonly SpinnerSignal[] = ['SIGINT', 'SIGTERM'];
  const start = spinner.start.bind(spinner);
  const stop = spinner.stop.bind(spinner);
  spinner.start = (...args: Parameters<typeof start>): ReturnType<typeof start> => {
    const before = signals.map((signal: SpinnerSignal) => new Set(process.listeners(signal)));
    const result = start(...args);
    signals.forEach((signal: SpinnerSignal, index: number): void => {
      for (const original of process.listeners(signal)) {
        if (before[index].has(original)) continue;
        process.removeListener(signal, original);
        const listener = (received?: NodeJS.Signals): void => {
          const owner = getCommandLifecycle();
          if (!owner) {
            Reflect.apply(original, process, [received]);
            return;
          }
          // Preserve nanospinner's native exit choice, but let the owner finish first.
          const status = received === 'SIGINT' ? 130 : received === 'SIGTERM' ? 143 : 1;
          if (owner.onSignal && (received === 'SIGINT' || received === 'SIGTERM'))
            owner.onSignal(received, status);
          else void exitWithTelemetry(status, 'cancelled');
        };
        managed.push({ signal, listener });
        process.on(signal, listener);
      }
    });
    spinnerStarted(spinner);
    return result;
  };
  spinner.stop = (...args: Parameters<typeof stop>): ReturnType<typeof stop> => {
    const result = stop(...args);
    for (const { signal, listener } of managed.splice(0)) process.removeListener(signal, listener);
    spinnerStopped(spinner);
    return result;
  };
  return spinner;
}
