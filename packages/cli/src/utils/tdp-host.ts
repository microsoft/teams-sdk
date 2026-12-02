/** Production Teams Developer Portal (TDP) endpoints. */
export const TDP_HOST = 'https://dev.teams.microsoft.com';

export const TDP_BASE_URL = `${TDP_HOST}/api`;

/** Base URL for the TDP v2 API. Routes are rooted at `/v1.0/...`. */
export const TDP_V2_BASE_URL = `${TDP_HOST}/cosmicprodamer`;

/**
 * Internal-only dev-int TDP v2 base URL, used solely for the agent
 * blueprint messaging endpoint (`backendConfiguration`) API when
 * `TEAMS_TDP_DEV=1` is set in the environment, to test Agent 365 message
 * routing against dev-int while production routing is unconfirmed. Not a
 * public flag -- dev-int isn't provisioned for customer tenants, so this
 * is for Microsoft-internal debugging only. Every other TDP call always
 * uses production (`TDP_BASE_URL`/`TDP_V2_BASE_URL`).
 */
export const DEV_INT_TDP_V2_BASE_URL = 'https://dev-int.teams.microsoft.com/cosmictestamer';
