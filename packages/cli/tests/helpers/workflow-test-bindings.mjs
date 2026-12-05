import * as nodeModule from 'node:module';
import { appendFileSync } from 'node:fs';
import { resolve } from './workflow-test-loader.mjs';

if (nodeModule.registerHooks) nodeModule.registerHooks({ resolve });
else nodeModule.register(new URL('./workflow-test-loader.mjs', import.meta.url), import.meta.url);

const guardedFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.origin !== 'https://dev.teams.microsoft.com') return guardedFetch(input, init);
  const method = init?.method ?? 'GET';
  let body;
  if (url.pathname === '/cosmicprodamer/v1.0/aadapplications' && method === 'POST') {
    body = {
      id: process.env.WORKFLOW_TEST_GRAPH_ID,
      appId: process.env.WORKFLOW_TEST_APP_ID,
      displayName: 'fixture-app',
    };
  } else if (url.pathname === '/api/appdefinitions/v2/import' && method === 'POST') {
    body = { teamsAppId: process.env.WORKFLOW_TEST_TEAMS_APP_ID };
  } else if (url.pathname === '/api/botframework' && method === 'POST') {
    body = { botId: process.env.WORKFLOW_TEST_APP_ID, name: 'fixture-app' };
  } else if (
    url.pathname ===
    `/cosmicprodamer/v1.0/applications/${process.env.WORKFLOW_TEST_APP_ID}/bot/communicationConfiguration`
  ) {
    body = { endpointConfiguration: { supportsSocketMode: method === 'PUT' } };
  } else {
    return guardedFetch(input, init);
  }
  appendFileSync(
    process.env.WORKFLOW_TEST_PRODUCT_LOG,
    `${JSON.stringify({ action: 'api', method, path: url.pathname })}\n`
  );
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};
