/** Production Teams Developer Portal (TDP) endpoints. */
export const TDP_HOST = 'https://dev.teams.microsoft.com';

export const TDP_BASE_URL = `${TDP_HOST}/api`;

/** Base URL for the TDP v2 API. Routes are rooted at `/v1.0/...`. */
export const TDP_V2_BASE_URL = `${TDP_HOST}/cosmicprodamer`;

/**
 * dev-int TDP v2 base URL, used only for the agent blueprint messaging
 * endpoint (`backendConfiguration`) API via `--dev`, in case Agent 365
 * message routing isn't fully live in production yet. Every other TDP call
 * always uses production (`TDP_BASE_URL`/`TDP_V2_BASE_URL`).
 */
export const DEV_INT_TDP_V2_BASE_URL = 'https://dev-int.teams.microsoft.com/cosmictestamer';
