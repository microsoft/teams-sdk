export interface RscPermissionEntry {
  name: string;
  type: 'Application' | 'Delegated';
}

export interface AppPermissionsRsc {
  resourceSpecific?: RscPermissionEntry[];
  [key: string]: unknown;
}

export interface AppAuthorization {
  permissions?: AppPermissionsRsc;
  [key: string]: unknown;
}

export interface AppBot {
  botId: string;
  scopes?: string[];
  messagingEndpoint?: string;
}

export interface AppStaticTab {
  entityId: string;
  scopes?: string[];
  name?: string;
  contentUrl?: string;
  websiteUrl?: string;
  context?: string[];
  objectId?: string;
  [key: string]: unknown;
}

export interface AppSummary {
  appId: string;
  appName: string | null;
  version: string | null;
  updatedAt: string | null;
  teamsAppId: string;
  colorIcon?: string;
  bots?: AppBot[];
}

/**
 * Flat app details for display and existing command output, not a write payload.
 */
export interface AppDetails {
  teamsAppId: string;
  appId: string;

  // Editable basic info fields
  shortName: string;
  longName: string;
  shortDescription: string;
  longDescription: string;
  version: string;
  developerName: string;
  websiteUrl: string;
  privacyUrl: string;
  termsOfUseUrl: string;

  // Additional fields that must be preserved
  manifestVersion: string;
  webApplicationInfoId: string;
  webApplicationInfoResource?: string;
  validDomains?: string[];
  mpnId: string;
  accentColor: string;
  colorIcon?: string;
  outlineIcon?: string;
  bots?: AppBot[];
  authorization?: AppAuthorization;
  staticTabs?: AppStaticTab[];

  // Allow pass-through of unknown fields from the API
  [key: string]: unknown;
}

export type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

// Preserve unmodeled manifest and first-party fields instead of rebuilding a lossy write payload.
export interface JsonObject {
  [key: string]: JsonValue | undefined;
}

export interface ManifestTextPair extends JsonObject {
  short?: string | null;
  full?: string | null;
}

export interface ManifestDeveloper extends JsonObject {
  name?: string | null;
  websiteUrl?: string | null;
  privacyUrl?: string | null;
  termsOfUseUrl?: string | null;
  mpnId?: string | null;
}

export interface ManifestIcons extends JsonObject {
  color?: string | null;
  outline?: string | null;
}

export interface ManifestWebApplicationInfo extends JsonObject {
  id?: string | null;
  resource?: string | null;
}

export interface ManifestBot extends JsonObject {
  botId: string;
  scopes?: string[] | null;
  messagingEndpoint?: string | null;
}

export interface ManifestStaticTab extends JsonObject {
  entityId: string;
  scopes?: string[] | null;
  name?: string | null;
  contentUrl?: string | null;
  websiteUrl?: string | null;
  context?: string[] | null;
  objectId?: string | null;
}

export interface ManifestCustomEngineAgent extends JsonObject {
  type: string;
  id: string;
}

export interface ManifestCopilotAgents extends JsonObject {
  customEngineAgents?: ManifestCustomEngineAgent[] | null;
}

export interface ManifestRscPermission extends JsonObject {
  name: string;
  type: 'Application' | 'Delegated';
}

export interface ManifestPermissions extends JsonObject {
  resourceSpecific?: ManifestRscPermission[] | null;
}

export interface ManifestAuthorization extends JsonObject {
  permissions?: ManifestPermissions | null;
}

export interface ApplicationManifest extends JsonObject {
  id: string;
  manifestVersion?: string | null;
  version?: string | null;
  name?: ManifestTextPair | null;
  description?: ManifestTextPair | null;
  developer?: ManifestDeveloper | null;
  icons?: ManifestIcons | null;
  accentColor?: string | null;
  webApplicationInfo?: ManifestWebApplicationInfo | null;
  validDomains?: string[] | null;
  bots?: ManifestBot[] | null;
  staticTabs?: ManifestStaticTab[] | null;
  copilotAgents?: ManifestCopilotAgents | null;
  authorization?: ManifestAuthorization | null;
}

export interface AppProfileDetails extends JsonObject {
  applicationManifest: ApplicationManifest;
  firstPartySettings?: JsonObject | null;
}

export interface AppProfile extends JsonObject {
  appDetails: AppProfileDetails;
  appAccessControl?: JsonObject | null;
  appMetadata?: JsonObject | null;
}

export interface AppProfileResponse extends JsonObject {
  /** App resource ID, not applicationManifest.id or a bot client ID. */
  appId: string;
  appProfile: AppProfile;
}

export interface AppProfileSnapshot {
  app: AppProfileResponse;
  /** Missing headers remain explicit; future writes must require a fresh ETag. */
  etag: string | undefined;
}

export interface AppSummaryResponse extends JsonObject {
  /** App resource ID, used for profile and package routes. */
  appId: string;
  appExternalId: string;
  appName?: string | null;
  appVersion?: string | null;
  updatedAt?: string | null;
  colorIconPath?: string | null;
}

export interface AppListResponse extends JsonObject {
  items: AppSummaryResponse[];
  continuationToken?: string | null;
}

export interface AppListSnapshot {
  apps: AppSummaryResponse[];
}

export interface TenantSettings {
  isSideLoadingInteractionEnabled: boolean;
}

export interface UserAppPolicyValue {
  isSideloadingAllowed: boolean;
  isUserPinningAllowed: boolean;
}

export interface UserAppPolicy {
  value: UserAppPolicyValue;
}

export interface UserSettings {
  tenantSettings: TenantSettings;
  appPolicyForUser: UserAppPolicy | null;
}

export interface UserSettingsSnapshot {
  settings: UserSettings;
}

export type ManifestUpdates = {
  name?: Partial<Pick<ManifestTextPair, 'short' | 'full'>> | null;
  description?: Partial<Pick<ManifestTextPair, 'short' | 'full'>> | null;
  developer?: Partial<Pick<ManifestDeveloper, 'name' | 'websiteUrl' | 'privacyUrl' | 'termsOfUseUrl' | 'mpnId'>> | null;
  version?: string;
  manifestVersion?: string;
  accentColor?: string;
  webApplicationInfo?: Partial<Pick<ManifestWebApplicationInfo, 'id' | 'resource'>> | null;
  validDomains?: string[] | null;
  bots?: ManifestBot[] | null;
  staticTabs?: ManifestStaticTab[] | null;
  copilotAgents?: ManifestCopilotAgents | null;
  authorization?: {
    permissions?: {
      resourceSpecific?: ManifestRscPermission[] | null;
    } | null;
  } | null;
};

export type ManifestPatchOperation =
  | { op: 'add' | 'replace'; path: string; value: JsonValue }
  | { op: 'remove'; path: string };

export interface AppDefinitionUpdateOptions {
  autoBumpVersion?: boolean;
  assetsChanged?: boolean;
}

export interface AppDefinitionUpdateResult extends AppProfileSnapshot {
  changed: boolean;
  versionBumped: boolean;
  previousVersion?: string;
}
