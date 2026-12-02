import type { AppSummary, AppDetails, AppStaticTab } from './types.js';
import { apiFetch } from '../utils/http.js';
import { CliError } from '../utils/errors.js';
import { TDP_BASE_URL } from '../utils/tdp-host.js';
import { getCachedAppDetails, setCachedAppDetails } from './app-details-cache.js';

/**
 * Teams app manifest.json structure (subset of fields we care about)
 */
export interface TeamsManifest {
  $schema?: string;
  manifestVersion: string;
  version: string;
  id: string;
  packageName?: string;
  name: { short: string; full?: string };
  description: { short: string; full?: string };
  developer: {
    name: string;
    websiteUrl: string;
    privacyUrl: string;
    termsOfUseUrl: string;
    mpnId?: string;
  };
  accentColor?: string;
  bots?: Array<{
    botId: string;
    scopes?: string[];
    supportsFiles?: boolean;
    isNotificationOnly?: boolean;
  }>;
  staticTabs?: AppStaticTab[];
  configurableTabs?: unknown[];
  composeExtensions?: unknown[];
  permissions?: string[];
  validDomains?: string[];
  webApplicationInfo?: {
    id?: string;
    resource?: string;
  };
  [key: string]: unknown;
}

const TDP_PAGE_SIZE = 15;

export async function fetchApps(token: string): Promise<AppSummary[]> {
  const allApps: AppSummary[] = [];
  let pageNumber = 1;

  while (true) {
    const response = await apiFetch(`${TDP_BASE_URL}/appdefinitions/my?pageNumber=${pageNumber}`, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new CliError('API_ERROR', `Failed to fetch apps: ${response.status} ${errorText}`);
    }

    const page: AppSummary[] = await response.json();
    allApps.push(...page);

    if (page.length < TDP_PAGE_SIZE) break;
    pageNumber++;
  }

  return allApps;
}

export async function fetchApp(token: string, id: string): Promise<AppSummary> {
  const response = await apiFetch(`${TDP_BASE_URL}/appdefinitions/${id}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch app: ${response.status} ${response.statusText}`);
  }

  return response.json();
}

/**
 * Fetch full app details using the v2 API endpoint.
 * Returns all editable fields plus internal properties that must be preserved on update.
 *
 * Results are cached in-memory for the lifetime of the process (see
 * `app-details-cache.ts`). Pass `{ force: true }` to bypass the cache and read
 * fresh from the server.
 */
export async function fetchAppDetailsV2(
  token: string,
  teamsAppId: string,
  options?: { force?: boolean }
): Promise<AppDetails> {
  if (!options?.force) {
    const cached = getCachedAppDetails(teamsAppId);
    if (cached) return cached;
  }

  const response = await apiFetch(`${TDP_BASE_URL}/appdefinitions/v2/${teamsAppId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch app details: ${response.status} ${response.statusText}`);
  }

  const details = (await response.json()) as AppDetails;
  setCachedAppDetails(teamsAppId, details);
  return details;
}

export interface UpdateAppDetailsResult extends AppDetails {
  versionBumped: boolean;
  previousVersion?: string;
}
