import { beforeEach, describe, expect, it, vi } from 'vitest';
const fetch = vi.hoisted(() => vi.fn());
vi.mock('../src/utils/http.js', () => ({ apiFetch: fetch }));
import { findBotEntraIdentity } from '../src/apps/graph.js';

const appId = '33333333-3333-4333-8333-333333333333';
const principal = { id: 'principal-object', appId, displayName: 'Support', servicePrincipalType: 'Application' };
const application = { id: 'application-object', appId, displayName: 'Support' };
function page(value: object[], nextLink?: string): Response {
  return new Response(JSON.stringify({ value, ...(nextLink ? { '@odata.nextLink': nextLink } : {}) }));
}
beforeEach(() => vi.resetAllMocks());

describe('bot Entra identity lookup', () => {
  it('resolves the ordinary app Object ID separately from its Application ID', async () => {
    fetch.mockResolvedValueOnce(page([principal])).mockResolvedValueOnce(page([application]));
    await expect(findBotEntraIdentity('token', appId)).resolves.toEqual({
      kind: 'application', objectId: 'application-object', applicationId: appId, displayName: 'Support',
    });
    expect(fetch).toHaveBeenNthCalledWith(1, expect.stringContaining('/servicePrincipals?'), expect.anything());
    expect(fetch).toHaveBeenNthCalledWith(2, expect.stringContaining('/applications?'), expect.anything());
  });

  it('identifies AAIs without looking up or deleting their Blueprint', async () => {
    fetch.mockResolvedValueOnce(page([{ ...principal, '@odata.type': '#microsoft.graph.agentIdentity' }]));
    await expect(findBotEntraIdentity('token', appId)).resolves.toMatchObject({
      kind: 'agentIdentity', objectId: 'principal-object',
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('rejects Blueprints, managed identities, ambiguous results and mismatched IDs', async () => {
    for (const result of [
      page([{ ...principal, '@odata.type': '#microsoft.graph.agentIdentityBlueprintPrincipal' }]),
      page([{ ...principal, servicePrincipalType: 'ManagedIdentity' }]),
      page([principal, principal]),
      page([{ ...principal, appId: 'other' }]),
      page([principal], 'https://graph.microsoft.com/v1.0/servicePrincipals?$skiptoken=next'),
    ]) {
      fetch.mockResolvedValueOnce(result);
      await expect(findBotEntraIdentity('token', appId)).rejects.toThrow();
    }
    fetch.mockResolvedValueOnce(page([principal])).mockResolvedValueOnce(page([
      { ...application, '@odata.type': '#microsoft.graph.agentIdentityBlueprint' },
    ]));
    await expect(findBotEntraIdentity('token', appId)).rejects.toThrow();
  });

  it('allows an already absent app but never treats permission or schema errors as absence', async () => {
    fetch.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([]));
    await expect(findBotEntraIdentity('token', appId)).resolves.toEqual({ kind: 'missing' });
    fetch.mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
    await expect(findBotEntraIdentity('token', appId)).rejects.toThrow('Forbidden');
    fetch.mockResolvedValueOnce(new Response('{}'));
    await expect(findBotEntraIdentity('token', appId)).rejects.toThrow();
  });

  it('rejects filter injection before issuing Graph requests', async () => {
    await expect(findBotEntraIdentity('token', "' or true or appId eq '")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});
