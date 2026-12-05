export interface FinalizationScope {
  readonly deadline: number;
  readonly signal: AbortSignal;
  readonly ended?: ObservationStart;
}

export interface ObservationStart {
  readonly time: Date;
  readonly monotonic: number;
}

export async function withFinalizationBudget(
  action: (scope: FinalizationScope) => Promise<void>,
  milliseconds = 1000
): Promise<boolean> {
  const controller = new AbortController();
  const budget = Math.min(1000, Math.max(0, milliseconds));
  const scope: FinalizationScope = {
    deadline: performance.now() + budget,
    signal: controller.signal,
    ended: { time: new Date(), monotonic: performance.now() },
  };
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;
  const timeout = new Promise<void>((resolve): void => {
    timer = setTimeout((): void => {
      timedOut = true;
      controller.abort();
      resolve();
    }, budget);
  });
  try {
    await Promise.race([
      Promise.resolve()
        .then((): Promise<void> => action(scope))
        .catch(() => undefined),
      timeout,
    ]);
  } finally {
    controller.abort();
    clearTimeout(timer);
  }
  return timedOut;
}
