import { beforeEach, describe, expect, it, vi } from 'vitest';
const fetch = vi.hoisted(() => vi.fn());
vi.mock('../src/utils/http.js', () => ({ apiFetch: fetch }));
import { findAgentIdentity, findAgenticUsersForIdentity, getAgentIdentity } from '../src/apps/graph.js';

describe('getAgentIdentity', () => {
  beforeEach(() => vi.resetAllMocks());

  it('resolves distinct object and client IDs through the derived Graph identity endpoint', async () => {
    const identity = {
      id: 'object-id', appId: 'client-id', displayName: 'Support',
      agentIdentityBlueprintId: 'blueprint-id',
    };
    fetch.mockResolvedValue(new Response(JSON.stringify(identity)));
    await expect(getAgentIdentity('token', 'object-id')).resolves.toEqual(identity);
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/servicePrincipals/object-id/microsoft.graph.agentIdentity?'),
      expect.objectContaining({ headers: { Authorization: 'Bearer token' } })
    );
  });

  describe('identity deletion lookups', () => {
    beforeEach(() => vi.resetAllMocks());

    it('enumerates all associated users across pages', async () => {
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({
        value: [{ id: 'user-1' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?$skiptoken=next',
      }))).mockResolvedValueOnce(new Response(JSON.stringify({ value: [{ id: 'user-2' }] })));
      await expect(findAgenticUsersForIdentity('token', 'identity-id')).resolves.toEqual([
        { id: 'user-1' }, { id: 'user-2' },
      ]);
      expect(fetch).toHaveBeenNthCalledWith(
        1, expect.stringContaining("identityParentId eq 'identity-id'"),
        expect.objectContaining({ headers: { Authorization: 'Bearer token', ConsistencyLevel: 'eventual' } })
      );
      expect(fetch).toHaveBeenNthCalledWith(
        2, 'https://graph.microsoft.com/v1.0/users?$skiptoken=next', expect.anything()
      );
    });

    it('fails enumeration rather than returning an incomplete cascade target list', async () => {
      fetch.mockResolvedValueOnce(new Response(JSON.stringify({
        value: [{ id: 'user-1' }], '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?$skiptoken=next',
      }))).mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
      await expect(findAgenticUsersForIdentity('token', 'identity-id')).rejects.toThrow('Forbidden');
    });

    it('treats a missing identity as already deleted, but never suppresses permission errors', async () => {
      fetch.mockResolvedValueOnce(new Response('', { status: 404 }));
      await expect(findAgentIdentity('token', 'object-id')).resolves.toBeUndefined();
      fetch.mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
      await expect(findAgentIdentity('token', 'object-id')).rejects.toThrow('Forbidden');
    });
  });

  it('rejects missing client IDs instead of falling back to the object ID', async () => {
    fetch.mockResolvedValue(new Response(JSON.stringify({
      id: 'object-id', displayName: 'Support', agentIdentityBlueprintId: 'blueprint',
    })));
    await expect(getAgentIdentity('token', 'object-id')).rejects.toThrow(/client|appId/i);
  });

  it('surfaces Graph errors rather than treating an ordinary service principal as an agent', async () => {
    fetch.mockResolvedValue(new Response('Not an agent identity', { status: 400 }));
    await expect(getAgentIdentity('token', 'object-id')).rejects.toThrow('Not an agent identity');
  });
});
