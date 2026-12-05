import { readFile, writeFile, rm } from 'node:fs/promises';
import { appendFileSync } from 'node:fs';

function localDestination(boundary, endpointUrl) {
  if (!endpointUrl) return undefined;
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(endpointUrl).hostname)) {
    throw new Error('Workflow fixtures require a localhost collector.');
  }
  return {
    boundary,
    endpointUrl,
    key: process.env.WORKFLOW_TEST_KEYS === 'off' ? undefined : process.env.WORKFLOW_TEST_KEY,
  };
}

export const DESTINATIONS = [
  localDestination('commercial', process.env.WORKFLOW_TEST_COMMERCIAL),
  localDestination('gcc', process.env.WORKFLOW_TEST_GCC),
].filter(Boolean);
export const IDENTITY_COLLECTION_APPROVED = true;
export const TELEMETRY_ENVIRONMENT = 'int';
export const WORKFLOW_COLLECTION_APPROVED = process.env.WORKFLOW_TEST_GATE !== 'off';
export function destinationFor(boundary, destinations) {
  return destinations.find((destination) => destination.boundary === boundary && destination.key);
}
export async function resolveBoundary(account) {
  return account.tenantId === process.env.WORKFLOW_TEST_TENANT
    ? 'commercial'
    : account.tenantId === process.env.WORKFLOW_TEST_GCC_TENANT
      ? 'gcc'
      : 'unknown';
}

async function savedAccount() {
  try {
    return JSON.parse(await readFile(process.env.WORKFLOW_TEST_ACCOUNT_FILE, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
function newAccount() {
  const gcc = process.env.WORKFLOW_TEST_LOGIN_BOUNDARY === 'gcc';
  const localAccountId = process.env[gcc ? 'WORKFLOW_TEST_GCC_USER' : 'WORKFLOW_TEST_USER'];
  const tenantId = process.env[gcc ? 'WORKFLOW_TEST_GCC_TENANT' : 'WORKFLOW_TEST_TENANT'];
  return {
    localAccountId,
    tenantId,
    username: 'fixture-account',
    homeAccountId: `${localAccountId}.${tenantId}`,
  };
}
export const LogLevel = { Error: 0, Warning: 1 };
export class PublicClientApplication {
  getTokenCache() {
    return {
      getAllAccounts: async () => {
        const account = await savedAccount();
        return account ? [account] : [];
      },
      removeAccount: async () => rm(process.env.WORKFLOW_TEST_ACCOUNT_FILE, { force: true }),
    };
  }
  async acquireTokenByDeviceCode() {
    const account = newAccount();
    await writeFile(process.env.WORKFLOW_TEST_ACCOUNT_FILE, JSON.stringify(account));
    return { account, accessToken: 'fixture-not-a-real-token' };
  }
  async acquireTokenInteractive() {
    return this.acquireTokenByDeviceCode();
  }
  async acquireTokenSilent() {
    return { account: await savedAccount(), accessToken: 'fixture-not-a-real-token' };
  }
}
export const PersistenceCreator = { createPersistence: async () => ({}) };
export class PersistenceCachePlugin {}
export async function checkAndDisplayEnvironment() {
  return {
    tdp: { connected: true, sideloading: { tenant: true, user: true } },
    azureCli: {
      installed: false,
      loggedIn: false,
      subscription: null,
      tenantId: null,
      tenantMatch: null,
    },
  };
}
export async function openInBrowser() {
  appendFileSync(process.env.WORKFLOW_TEST_PRODUCT_LOG, '{"action":"browser"}\n');
}
export function printLinkBanner() {}
