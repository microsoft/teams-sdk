import * as fs from 'node:fs';
import * as path from 'node:path';
import pc from 'picocolors';
import { CliError } from './errors.js';
import { logger } from './logger.js';
import { setJsonValue } from '../project/file-ops.js';

export interface EnvValues {
  CLIENT_ID: string;
  CLIENT_SECRET?: string;
  TENANT_ID: string;
}

/** Ensure the parent directory of a file path exists before writing to it. */
function ensureParentDir(resolvedPath: string): void {
  fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
}

/**
 * Read a single `KEY=value` line out of a plain `.env` file. Returns
 * `undefined` if the file or key is missing. Used to recover the blueprint
 * client secret written by `teams agent blueprint create` when a later,
 * separate invocation (e.g. `teams agent user create`) needs to
 * authenticate as the blueprint again.
 */
export function readEnvValue(filePath: string, key: string): string | undefined {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) return undefined;

  const content = fs.readFileSync(resolvedPath, 'utf-8');
  let value: string | undefined;
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^([A-Z_]+)=(.*)$/);
    if (match && match[1] === key) value = match[2];
  }
  return value;
}

export function writeEnvFile(filePath: string, values: EnvValues): void {
  const resolvedPath = path.resolve(filePath);

  let content = '';
  if (fs.existsSync(resolvedPath)) {
    content = fs.readFileSync(resolvedPath, 'utf-8');
  }

  const lines = content.split('\n');
  const existing = new Map<string, number>();

  lines.forEach((line, i) => {
    const match = line.match(/^([A-Z_]+)=/);
    if (match) {
      existing.set(match[1], i);
    }
  });

  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const line = `${key}=${value}`;
    if (existing.has(key)) {
      lines[existing.get(key)!] = line;
    } else {
      lines.push(line);
    }
  }

  // Drop a stale secret so --no-secret never leaves an old CLIENT_SECRET behind.
  if (values.CLIENT_SECRET === undefined && existing.has('CLIENT_SECRET')) {
    lines.splice(existing.get('CLIENT_SECRET')!, 1);
  }

  ensureParentDir(resolvedPath);
  fs.writeFileSync(resolvedPath, lines.join('\n').trim() + '\n');
}

/** Reads a single top-level value out of a JSON object, returning `undefined` on any parse/shape mismatch. */
function tryReadJsonValue(filePath: string, dotPath: string[]): string | undefined {
  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) return undefined;

  let json: unknown;
  try {
    json = JSON.parse(fs.readFileSync(resolvedPath, 'utf-8'));
  } catch {
    return undefined;
  }

  let value: unknown = json;
  for (const key of dotPath) {
    if (typeof value !== 'object' || value === null) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return typeof value === 'string' ? value : undefined;
}

/**
 * Reads a single CLIENT_ID/CLIENT_SECRET/TENANT_ID-equivalent value back out
 * of `filePath`, dispatching on file type the same way {@link writeCredentials}
 * dispatches on write -- appsettings.*.json's `AzureAd` shape,
 * launchSettings.json's profile env vars, other .json's `Teams` shape, or a
 * plain `.env`. Used to recover a blueprint's client secret from whichever
 * destination it was actually written to, not just `.env`.
 */
export function readCredentialValue(filePath: string, key: keyof EnvValues): string | undefined {
  if (isAppSettingsFile(filePath)) {
    const dotPath =
      key === 'CLIENT_ID'
        ? ['AzureAd', 'ClientId']
        : key === 'TENANT_ID'
          ? ['AzureAd', 'TenantId']
          : ['AzureAd', 'ClientCredentials', '0', 'ClientSecret'];
    return tryReadJsonValue(filePath, dotPath);
  }
  if (isLaunchSettingsFile(filePath)) {
    const resolvedPath = path.resolve(filePath);
    if (!fs.existsSync(resolvedPath)) return undefined;
    let json: unknown;
    try {
      json = JSON.parse(fs.readFileSync(resolvedPath, 'utf-8'));
    } catch {
      return undefined;
    }
    if (typeof json !== 'object' || json === null) return undefined;
    const profilesObj = (json as Record<string, unknown>).profiles;
    if (typeof profilesObj !== 'object' || profilesObj === null) return undefined;
    const firstKey = Object.keys(profilesObj)[0];
    if (!firstKey) return undefined;
    const profile = (profilesObj as Record<string, unknown>)[firstKey];
    if (typeof profile !== 'object' || profile === null) return undefined;
    const envVars = (profile as Record<string, unknown>).environmentVariables;
    if (typeof envVars !== 'object' || envVars === null) return undefined;
    const envKey = key === 'CLIENT_ID' ? 'Teams__ClientId' : key === 'TENANT_ID' ? 'Teams__TenantId' : 'Teams__ClientSecret';
    const value = (envVars as Record<string, unknown>)[envKey];
    return typeof value === 'string' ? value : undefined;
  }
  if (isJsonFile(filePath)) {
    const jsonKey = key === 'CLIENT_ID' ? 'ClientId' : key === 'TENANT_ID' ? 'TenantId' : 'ClientSecret';
    return tryReadJsonValue(filePath, ['Teams', jsonKey]);
  }
  return readEnvValue(filePath, key);
}

export function writeJsonCredentials(filePath: string, values: EnvValues): void {
  const resolvedPath = path.resolve(filePath);

  let json: Record<string, unknown> = {};
  if (fs.existsSync(resolvedPath)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf-8'));
    } catch {
      throw new CliError('VALIDATION_FORMAT', `Invalid JSON in ${filePath}.`, 'Fix the JSON syntax and try again.');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new CliError(
        'VALIDATION_FORMAT',
        `Expected a JSON object in ${filePath}, got ${Array.isArray(parsed) ? 'array' : typeof parsed}.`,
        'The file must contain a top-level JSON object (e.g. {}).'
      );
    }
    json = parsed as Record<string, unknown>;
  }

  const existing = { ...((json.Teams as Record<string, unknown>) ?? {}) };
  // Drop a stale secret so --no-secret never leaves an old ClientSecret behind.
  delete existing.ClientSecret;
  json.Teams = {
    ...existing,
    ClientId: values.CLIENT_ID,
    ...(values.CLIENT_SECRET !== undefined && { ClientSecret: values.CLIENT_SECRET }),
    TenantId: values.TENANT_ID,
  };

  ensureParentDir(resolvedPath);
  fs.writeFileSync(resolvedPath, JSON.stringify(json, null, 2) + '\n');
}

export function isJsonFile(filePath: string): boolean {
  return path.extname(filePath).toLowerCase() === '.json';
}

/**
 * Write credentials into a .NET `AzureAd` config section (ClientId/TenantId
 * plus a `ClientCredentials[0]` secret entry) -- the shape the Agents SDK's
 * Azure Identity auth expects, used for C# agent project appsettings files.
 * Matches `commands/project/new/csharp.ts`'s `mapBaseEnvVars` dotted keys.
 */
export function writeAzureAdCredentials(filePath: string, values: EnvValues): void {
  const resolvedPath = path.resolve(filePath);
  ensureParentDir(resolvedPath);
  if (!fs.existsSync(resolvedPath)) {
    fs.writeFileSync(resolvedPath, '{}\n');
  }

  setJsonValue(resolvedPath, 'AzureAd.ClientId', values.CLIENT_ID);
  setJsonValue(resolvedPath, 'AzureAd.TenantId', values.TENANT_ID);
  if (values.CLIENT_SECRET !== undefined) {
    setJsonValue(resolvedPath, 'AzureAd.ClientCredentials.0.SourceType', 'ClientSecret');
    setJsonValue(resolvedPath, 'AzureAd.ClientCredentials.0.ClientSecret', values.CLIENT_SECRET);
  } else {
    // Drop a stale secret so --no-secret never leaves an old ClientSecret behind.
    setJsonValue(resolvedPath, 'AzureAd.ClientCredentials', undefined);
  }
}

export function isLaunchSettingsFile(filePath: string): boolean {
  return path.basename(filePath).toLowerCase() === 'launchsettings.json';
}

/** C# scaffolds' appsettings.*.json -- uses the AzureAd shape, not the generic Teams shape. */
export function isAppSettingsFile(filePath: string): boolean {
  return isJsonFile(filePath) && path.basename(filePath).toLowerCase().startsWith('appsettings');
}

/**
 * Write credentials into a .NET launchSettings.json file as environment
 * variables on the first profile, using the AzureAd configuration section
 * and its ClientCredentials array.
 */
export function writeLaunchSettingsCredentials(filePath: string, values: EnvValues): void {
  const resolvedPath = path.resolve(filePath);

  let json: Record<string, unknown> = {};
  if (fs.existsSync(resolvedPath)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf-8'));
    } catch {
      throw new CliError('VALIDATION_FORMAT', `Invalid JSON in ${filePath}.`, 'Fix the JSON syntax and try again.');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new CliError(
        'VALIDATION_FORMAT',
        `Expected a JSON object in ${filePath}, got ${Array.isArray(parsed) ? 'array' : typeof parsed}.`,
        'The file must contain a top-level JSON object (e.g. {}).'
      );
    }
    json = parsed as Record<string, unknown>;
  }

  let profiles = json.profiles as Record<string, unknown> | undefined;
  if (
    !profiles ||
    typeof profiles !== 'object' ||
    Array.isArray(profiles) ||
    Object.keys(profiles).length === 0
  ) {
    profiles = { Development: { commandName: 'Project', environmentVariables: {} } };
    json.profiles = profiles;
  }

  const firstKey = Object.keys(profiles)[0]!;
  let profile = profiles[firstKey];
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
    profile = {};
    profiles[firstKey] = profile;
  }
  const profileObj = profile as Record<string, unknown>;

  let envVars = profileObj.environmentVariables;
  if (!envVars || typeof envVars !== 'object' || Array.isArray(envVars)) {
    envVars = {};
    profileObj.environmentVariables = envVars;
  }
  const envVarsObj = envVars as Record<string, unknown>;

  delete envVarsObj['Teams__ClientId'];
  delete envVarsObj['Teams__ClientSecret'];
  delete envVarsObj['Teams__TenantId'];

  envVarsObj['DOTNET_ENVIRONMENT'] ??= envVarsObj['ASPNETCORE_ENVIRONMENT'] ?? 'Development';
  envVarsObj['AzureAd__ClientId'] = values.CLIENT_ID;
  envVarsObj['AzureAd__TenantId'] = values.TENANT_ID;
  if (values.CLIENT_SECRET !== undefined) {
    envVarsObj['AzureAd__ClientCredentials__0__SourceType'] = 'ClientSecret';
    envVarsObj['AzureAd__ClientCredentials__0__ClientSecret'] = values.CLIENT_SECRET;
  } else {
    for (const [key, value] of Object.entries(envVarsObj)) {
      if (
        /^AzureAd__ClientCredentials__\d+__ClientSecret$/i.test(key) ||
        (/^AzureAd__ClientCredentials__\d+__SourceType$/i.test(key) &&
          typeof value === 'string' &&
          value.toLowerCase() === 'clientsecret') ||
        /^Teams__ClientSecret$/i.test(key)
      ) {
        delete envVarsObj[key];
      }
    }
  }

  ensureParentDir(resolvedPath);
  fs.writeFileSync(resolvedPath, JSON.stringify(json, null, 2) + '\n');
}

/**
 * Write credentials to a file, dispatching on the file type:
 * launchSettings.json → profile env vars, other .json → Teams section, else .env.
 */
export function writeCredentials(filePath: string, values: EnvValues): void {
  if (isLaunchSettingsFile(filePath)) {
    writeLaunchSettingsCredentials(filePath, values);
  } else if (isJsonFile(filePath)) {
    writeJsonCredentials(filePath, values);
  } else {
    writeEnvFile(filePath, values);
  }
}

export function outputCredentials(
  envPath: string | undefined,
  values: EnvValues,
  successMessage: string
): void {
  if (envPath) {
    writeCredentials(envPath, values);
    logger.info(pc.bold(pc.green(`Credentials written to ${envPath}`)));
  } else {
    logger.info(pc.bold(pc.green(`\n${successMessage}`)));
    logger.info(`\n${pc.dim('CLIENT_ID=')}${values.CLIENT_ID}`);
    if (values.CLIENT_SECRET !== undefined) {
      logger.info(`${pc.dim('CLIENT_SECRET=')}${values.CLIENT_SECRET}`);
    }
    logger.info(`${pc.dim('TENANT_ID=')}${values.TENANT_ID}`);

    if (values.CLIENT_SECRET !== undefined) {
      logger.warn("Save the client secret - it won't be shown again!");
    }
  }
}
