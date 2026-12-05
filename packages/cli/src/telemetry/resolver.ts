import type { TelemetryAccount } from './contract.js';
import type { Boundary } from './state.js';

export type BoundaryResolver = (
  account: TelemetryAccount,
  signal: AbortSignal
) => Promise<Boundary>;

export async function resolveBoundary(
  _account: TelemetryAccount,
  _signal: AbortSignal
): Promise<Boundary> {
  return 'unknown';
}
