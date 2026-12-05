import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { platform } from 'node:os';
import { logger } from './logger.js';
import { CliError } from './errors.js';
import { isTelemetryCancellation, telemetryCancellationSignal } from '../telemetry/lifecycle.js';

const execFileAsync = promisify(execFile);

// On Windows, .cmd files cannot be executed directly with execFile() due to spawn EINVAL error.
// We use cmd.exe to execute az.cmd, which is safer than shell:true (blocks command injection).
// On Unix, az is a shell script that can be executed directly.
const IS_WINDOWS = platform() === 'win32';
const AZ_COMMAND = IS_WINDOWS ? 'cmd' : 'az';
const AZ_ARGS_PREFIX = IS_WINDOWS ? ['/c', 'az.cmd'] : [];

/**
 * Execute Azure CLI command with platform-specific handling.
 * On Windows: cmd /c az.cmd <args>
 * On Unix: az <args>
 */
async function execAz(args: string[]): Promise<{ stdout: string }> {
  const signal = telemetryCancellationSignal();
  signal?.throwIfAborted();
  return execFileAsync(AZ_COMMAND, [...AZ_ARGS_PREFIX, ...args], {
    encoding: 'utf-8',
    ...(signal ? { signal } : {}),
  });
}

export async function isAzInstalled(): Promise<boolean> {
  try {
    await execAz(['version']);
    return true;
  } catch (error) {
    if (isTelemetryCancellation(error)) throw error;
    return false;
  }
}

export async function isAzLoggedIn(): Promise<boolean> {
  try {
    await execAz(['account', 'show']);
    return true;
  } catch (error) {
    if (isTelemetryCancellation(error)) throw error;
    return false;
  }
}

/**
 * Ensure Azure CLI is installed and logged in. Exits with helpful message if not.
 */
export async function ensureAz(): Promise<void> {
  if (!(await isAzInstalled())) {
    throw new CliError(
      'TOOL_AZ_NOT_INSTALLED',
      'Azure CLI is not installed.',
      'Install from https://aka.ms/install-az'
    );
  }

  if (!(await isAzLoggedIn())) {
    throw new CliError(
      'TOOL_AZ_NOT_LOGGED_IN',
      'Not logged in to Azure CLI.',
      'Run `az login` first.'
    );
  }
}

/**
 * Run an az CLI command and return parsed JSON output.
 * Automatically appends --output json.
 */
export async function runAz<T = unknown>(args: string[]): Promise<T> {
  logger.debug(`az ${args.join(' ')}`);
  const { stdout } = await execAz([...args, '--output', 'json']);
  const trimmed = stdout.trim();
  if (!trimmed) return undefined as T;
  return JSON.parse(trimmed) as T;
}

/**
 * Get a delegated access token for `resource` from the Azure CLI's signed-in
 * session (`az account get-access-token`), scoped to `tenantId` when given.
 * Used where a call needs a human/admin-delegated token instead of an
 * app-only one -- e.g. creating an agentic user, which the agent
 * blueprint's own client-credentials token isn't authorized for.
 */
export async function getAzAccessToken(resource: string, tenantId?: string): Promise<string> {
  const result = await runAz<{ accessToken: string }>([
    'account',
    'get-access-token',
    '--resource',
    resource,
    ...(tenantId ? ['--tenant', tenantId] : []),
  ]);
  return result.accessToken;
}
