import { fetchAppProfile, updateAppDefinition, type UpdateAppDetailsResult } from '../../../apps/api.js';
import { toDefinitionResult } from '../../../apps/definition.js';
import type { ApplicationManifest, ManifestUpdates, RscPermissionEntry } from '../../../apps/types.js';
import { findPermission } from '../../../apps/rsc-catalog.js';
import { CliError } from '../../../utils/errors.js';

/** Composite key for deduplication: "name|type" */
function permKey(p: RscPermissionEntry): string {
  return `${p.name}|${p.type}`;
}

export interface RscDiffResult {
  added: RscPermissionEntry[];
  removed: RscPermissionEntry[];
  unchanged: RscPermissionEntry[];
  final: RscPermissionEntry[];
}

export interface SetRscPermissionsResult extends UpdateAppDetailsResult {
  diff: RscDiffResult;
}

/** Deduplicate entries by composite key, preserving first occurrence. */
function dedup(entries: RscPermissionEntry[]): RscPermissionEntry[] {
  const seen = new Set<string>();
  const result: RscPermissionEntry[] = [];
  for (const p of entries) {
    const key = permKey(p);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(p);
    }
  }
  return result;
}

/**
 * Compute the diff between current and desired RSC permissions.
 * Deduplicates both sides by composite key before diffing.
 * Pure function — no API calls.
 */
export function diffRscPermissions(
  current: RscPermissionEntry[],
  desired: RscPermissionEntry[]
): RscDiffResult {
  const dedupedCurrent = dedup(current);
  const dedupedDesired = dedup(desired);

  const currentKeys = new Set(dedupedCurrent.map(permKey));
  const desiredKeys = new Set(dedupedDesired.map(permKey));

  const added = dedupedDesired.filter((p) => !currentKeys.has(permKey(p)));
  const removed = dedupedCurrent.filter((p) => !desiredKeys.has(permKey(p)));
  const unchanged = dedupedDesired.filter((p) => currentKeys.has(permKey(p)));

  return { added, removed, unchanged, final: dedupedDesired };
}

/**
 * Read current RSC permissions from the app.
 */
export async function listRscPermissions(
  token: string,
  teamsAppId: string
): Promise<RscPermissionEntry[]> {
  const { app } = await fetchAppProfile(token, teamsAppId);
  return app.appProfile.appDetails.applicationManifest.authorization?.permissions?.resourceSpecific ?? [];
}

/**
 * RSC permissions require webApplicationInfo.id in the manifest.
 */
function buildAuthorizationUpdate(
  manifest: ApplicationManifest,
  newResourceSpecific: RscPermissionEntry[]
): ManifestUpdates {
  return {
    authorization: {
      permissions: { resourceSpecific: newResourceSpecific.map(permission => ({ ...permission })) },
    },
    ...(!manifest.webApplicationInfo?.id && newResourceSpecific.length > 0
      ? { webApplicationInfo: { id: manifest.id } } : {}),
  };
}

/**
 * Add RSC permissions to the app (merges with existing, skips duplicates).
 * Uses composite key (name+type) so the same permission name with different types are treated independently.
 */
export async function addRscPermissions(
  token: string,
  teamsAppId: string,
  permissions: RscPermissionEntry[]
): Promise<{
  added: RscPermissionEntry[];
  skipped: RscPermissionEntry[];
  updateResult?: UpdateAppDetailsResult;
}> {
  const added: RscPermissionEntry[] = [];
  const skipped: RscPermissionEntry[] = [];
  const result = await updateAppDefinition(token, teamsAppId, manifest => {
    const current = manifest.authorization?.permissions?.resourceSpecific ?? [];
    const existingKeys = new Set(current.map(permKey));
    for (const perm of permissions) {
      if (existingKeys.has(permKey(perm))) {
        skipped.push(perm);
      } else {
        added.push(perm);
        existingKeys.add(permKey(perm));
      }
    }
    return added.length ? buildAuthorizationUpdate(manifest, [...current, ...added]) : {};
  });
  const updateResult = added.length ? toDefinitionResult(result) : undefined;

  return { added, skipped, updateResult };
}

/**
 * Remove RSC permissions from the app by name.
 * Uses name-only matching (removes all types for that name).
 */
export async function removeRscPermissions(
  token: string,
  teamsAppId: string,
  permissionNames: string[]
): Promise<{ removed: string[]; notFound: string[]; updateResult?: UpdateAppDetailsResult }> {
  const removed: string[] = [];
  const notFound: string[] = [];
  const result = await updateAppDefinition(token, teamsAppId, manifest => {
    const current = manifest.authorization?.permissions?.resourceSpecific ?? [];
    const currentNames = new Set(current.map(p => p.name));
    for (const name of permissionNames) {
      if (currentNames.has(name)) removed.push(name);
      else notFound.push(name);
    }
    const removedSet = new Set(removed);
    return removed.length
      ? buildAuthorizationUpdate(manifest, current.filter(p => !removedSet.has(p.name))) : {};
  });
  const updateResult = removed.length ? toDefinitionResult(result) : undefined;

  return { removed, notFound, updateResult };
}

/** Apply only explicit interactive edits to the latest permissions. */
export async function applyRscPermissionChanges(
  token: string,
  teamsAppId: string,
  added: RscPermissionEntry[],
  removed: RscPermissionEntry[]
): Promise<SetRscPermissionsResult> {
  const removedKeys = new Set(removed.map(permKey));
  let diff: RscDiffResult = { added: [], removed: [], unchanged: [], final: [] };
  const result = await updateAppDefinition(token, teamsAppId, manifest => {
    const current = manifest.authorization?.permissions?.resourceSpecific ?? [];
    const desired = [...current.filter(permission => !removedKeys.has(permKey(permission))), ...added];
    diff = diffRscPermissions(current, desired);
    return diff.added.length || diff.removed.length ? buildAuthorizationUpdate(manifest, diff.final) : {};
  });
  return { ...toDefinitionResult(result), diff };
}

/** Set the exact RSC permissions for an app (conditional full replacement). */
export async function setRscPermissions(
  token: string,
  teamsAppId: string,
  permissions: RscPermissionEntry[],
  options?: { catalogOnly?: boolean }
): Promise<SetRscPermissionsResult> {
  let diff: RscDiffResult = { added: [], removed: [], unchanged: [], final: [] };
  const result = await updateAppDefinition(token, teamsAppId, manifest => {
    const current = manifest.authorization?.permissions?.resourceSpecific ?? [];
    if (options?.catalogOnly) {
      const dropped = current.filter(permission => findPermission(permission.name) === null);
      if (dropped.length) {
        throw new CliError(
          'VALIDATION_CONFLICT',
          `This app has non-catalog permissions that would be removed: ${dropped.map(p => p.name).join(', ')}`,
          'Remove them first with `teams app rsc remove`, then re-run this command. Use `add`/`remove` instead of `set` if you need to keep custom permissions.'
        );
      }
    }
    diff = diffRscPermissions(current, permissions);
    return diff.added.length || diff.removed.length ? buildAuthorizationUpdate(manifest, diff.final) : {};
  });
  return { ...toDefinitionResult(result), diff };
}
