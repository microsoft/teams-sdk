import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import { getTokenSilent, teamsDevPortalScopes } from '../src/auth/index.js';
import { fetchOrbitApps, fetchOrbitApp } from '../src/apps/orbit-api.js';
import { fetchAppDetail } from '../src/apps/home.js';
import { invalidateAppDetails } from '../src/apps/app-details-cache.js';

/**
 * Live timing/round-trip test for the app-details cache.
 *
 * Opt-in only: set RUN_INTEGRATION=1 and be logged into a Teams test account
 * (`teams login`). Optionally pin INTEGRATION_APP_ID to a specific app; otherwise
 * the first app returned by `fetchOrbitApps` is used. The test is read-only.
 */
const RUN = process.env.RUN_INTEGRATION === '1';
const describeIntegration = RUN ? describe : describe.skip;

const ITERATIONS = 5;

describeIntegration('app-details cache — live timing (RUN_INTEGRATION=1)', () => {
  let token: string | null = null;
  let appId: string | null = null;

  beforeAll(async () => {
    token = await getTokenSilent(teamsDevPortalScopes);
    if (!token) throw new Error('Sign in before running integration tests.');

    appId = process.env.INTEGRATION_APP_ID ?? null;
    if (!appId) {
      const { apps } = await fetchOrbitApps(token);
      appId = apps[0]?.appId ?? null;
    }
  }, 60000);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it(
    'serves repeat reads from cache with a single network round-trip',
    async () => {
      if (!token || !appId) {
        throw new Error('A signed-in account and accessible app are required.');
      }

      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      // --- Cached run: first call hits the network, the rest hit memory. ---
      invalidateAppDetails();
      fetchSpy.mockClear();
      const cachedStart = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        await fetchAppDetail({ teamsAppId: appId }, token, true);
      }
      const cachedMs = performance.now() - cachedStart;
      const profileCalls = () => fetchSpy.mock.calls.filter(([url]) =>
        String(url).endsWith(`/v1.0/apps/${appId}`)).length;
      const cachedNetworkCalls = profileCalls();

      // --- Forced run: every call goes to the network. ---
      invalidateAppDetails();
      fetchSpy.mockClear();
      const forcedStart = performance.now();
      for (let i = 0; i < ITERATIONS; i++) {
        await fetchOrbitApp(token, appId);
      }
      const forcedMs = performance.now() - forcedStart;
      const forcedNetworkCalls = profileCalls();

      console.log(
        `[integration] app ${appId} over ${ITERATIONS} reads\n` +
          `  cached: ${cachedNetworkCalls} network call(s), ${cachedMs.toFixed(1)}ms total\n` +
          `  forced: ${forcedNetworkCalls} network call(s), ${forcedMs.toFixed(1)}ms total\n` +
          `  saved : ${forcedNetworkCalls - cachedNetworkCalls} round-trip(s), ` +
          `${(forcedMs - cachedMs).toFixed(1)}ms`
      );

      // Primary assertions: network-call counts (deterministic).
      expect(cachedNetworkCalls).toBe(1);
      expect(forcedNetworkCalls).toBe(ITERATIONS);
      // Timing is informational/noisy; do not assert on it.
    },
    60000
  );
});
