import type { AppDetails, AppStaticTab } from './types.js';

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

export interface UpdateAppDetailsResult extends AppDetails {
  versionBumped: boolean;
  previousVersion?: string;
}
