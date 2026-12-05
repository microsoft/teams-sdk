import { isSupportedBoundary, type Boundary, type SupportedBoundary } from './state.js';

export interface Destination {
  boundary: SupportedBoundary;
  endpointUrl: string;
  key: string | undefined;
}

// Collector addresses are pending confirmation; no build currently has an ingestion key.
export const DESTINATIONS: readonly Destination[] = [
  {
    boundary: 'commercial',
    endpointUrl: 'https://teams.events.data.microsoft.com/OneCollector/1.0/',
    key: undefined,
  },
  {
    boundary: 'emea',
    endpointUrl: 'https://eu-teams.events.data.microsoft.com/OneCollector/1.0/',
    key: undefined,
  },
  {
    boundary: 'edps',
    endpointUrl: 'https://eu-r-teams.events.data.microsoft.com/OneCollector/1.0/',
    key: undefined,
  },
  {
    boundary: 'gcc',
    endpointUrl: 'https://us-teams.events.data.microsoft.com/OneCollector/1.0/',
    key: undefined,
  },
];

export const IDENTITY_COLLECTION_APPROVED = false;
export const TELEMETRY_ENVIRONMENT: 'prod' | 'int' = 'prod';

export function destinationFor(
  boundary: Boundary,
  destinations: readonly Destination[]
): Destination | undefined {
  if (!isSupportedBoundary(boundary)) return undefined;
  return destinations.find(
    (destination: Destination) =>
      destination.boundary === boundary &&
      typeof destination.key === 'string' &&
      destination.key.trim().length > 0
  );
}
