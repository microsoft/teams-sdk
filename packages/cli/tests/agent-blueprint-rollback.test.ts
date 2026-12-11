import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountInfo } from '@azure/msal-node';
import * as graph from '../src/apps/graph.js';
import { runCreateAgentBlueprint } from '../src/commands/agent/blueprint/actions.js';

vi.mock('../src/utils/az.js', () => ({
  getAzAccessToken: async () => 'admin-token',
}));
vi.mock('../src/commands/agent/shared.js', () => ({
  withAgentSpinner: async (_text: unknown, _silent: boolean, run: () => Promise<unknown>) => run(),
}));

const account: AccountInfo = {
  homeAccountId: 'home', localAccountId: 'owner', tenantId: 'tenant',
  username: 'test@example.invalid', environment: 'login.microsoftonline.com',
};

describe('blueprint rollback with shared HTTP errors', () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([true, false])('still attempts cleanup after a later Graph failure (rollback succeeds: %s)', async succeeds => {
    vi.spyOn(graph, 'createAgentBlueprint').mockResolvedValue({
      id: 'blueprint-object', appId: 'blueprint-client', displayName: 'Test',
    });
    vi.spyOn(graph, 'addBlueprintSecret').mockRejectedValue(new Error(
      'Failed to add blueprint client secret: 403. Server response: Denied'));
    const cleanup = vi.spyOn(graph, 'deleteApplication');
    if (succeeds) cleanup.mockResolvedValue(undefined);
    else cleanup.mockRejectedValue(new Error(
      'Failed to delete agent blueprint: 403. Server response: Denied'));

    await expect(runCreateAgentBlueprint('Test', account, true)).rejects.toMatchObject({
      code: 'AGENT_BLUEPRINT_FAILED',
      message: expect.stringContaining(succeeds ? 'has been rolled back' : 'could not be rolled back'),
      suggestion: expect.stringContaining(succeeds ? 'permissions' : 'Delete the orphaned blueprint'),
    });
    expect(cleanup).toHaveBeenCalledExactlyOnceWith('admin-token', 'blueprint-object');
  });
});
