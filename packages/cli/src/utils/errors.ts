import pc from 'picocolors';
import { outputJson } from './json-output.js';
import { logger } from './logger.js';
import {
  exitWithTelemetry,
  prepareTelemetryExit,
  waitForTelemetryCancellation,
} from '../telemetry/lifecycle.js';

export type ErrorCode =
  // Auth
  | 'AUTH_REQUIRED'
  | 'AUTH_TOKEN_FAILED'
  // Validation
  | 'VALIDATION_CONFLICT'
  | 'VALIDATION_MISSING'
  | 'VALIDATION_FORMAT'
  | 'VALIDATION_SCHEMA'
  | 'INVALID_ICON'
  | 'TENANT_MISMATCH'
  // Not found
  | 'NOT_FOUND_BOT'
  | 'NOT_FOUND_AAD'
  | 'NOT_FOUND_AZURE_BOT'
  | 'NOT_FOUND_APP'
  | 'NOT_FOUND_RESOURCE_GROUP'
  // API errors
  | 'API_ERROR'
  | 'API_ARM_ERROR'
  // Permission
  | 'PERMISSION_AZURE_REQUIRED'
  // Tool requirements
  | 'TOOL_AZ_NOT_INSTALLED'
  | 'TOOL_AZ_NOT_LOGGED_IN'
  // Agent 365
  | 'AGENT_NAME_REQUIRED'
  | 'AGENT_BLUEPRINT_ID_REQUIRED'
  | 'AGENT_BLUEPRINT_FAILED'
  | 'AGENT_BLUEPRINT_NOT_FOUND'
  | 'AGENT_CONFIG_NOT_FOUND'
  | 'AGENT_CONFIG_EXISTS'
  | 'AGENT_CONFIG_CONFLICT'
  | 'AGENT_CONFIG_WRITE_FAILED'
  | 'AGENT_CWD_NOT_WRITABLE'
  | 'AGENT_ENDPOINT_INVALID'
  | 'AGENT_ENDPOINT_REQUIRED'
  | 'AGENT_ENDPOINT_UPDATE_FAILED'
  | 'AGENT_BLUEPRINT_DELETE_FAILED'
  | 'AGENT_SECRET_NOT_FOUND'
  | 'AGENT_IDENTITY_FAILED'
  | 'AGENT_IDENTITY_USER_FAILED'
  | 'AGENT_IDENTITY_USER_NOT_FOUND'
  | 'AGENT_IDENTITY_USER_AMBIGUOUS'
  | 'AGENT_IDENTITY_USER_DELETE_FAILED'
  | 'AGENT_ENDPOINT_NOT_SET'
  | 'AGENT_LICENSE_NOT_FOUND'
  | 'AGENT_LICENSE_ASSIGN_FAILED'
  | 'AGENT_BLUEPRINT_PERMISSIONS_FAILED'
  | 'AGENT_IDENTITY_PERMISSIONS_FAILED'
  // Dev tunnels
  | 'DEVTUNNEL_NOT_INSTALLED'
  | 'DEVTUNNEL_CREATE_FAILED'
  | 'DEVTUNNEL_HOST_FAILED'
  // Catch-all
  | 'UNKNOWN';

/**
 * Structured CLI error with a machine-readable code and optional suggestion.
 * The `suggestion` field should be plain text (e.g., "teams login"),
 * NOT wrapped in picocolors — formatting is applied in handleError.
 */
export class CliError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly suggestion?: string,
    public readonly statusCode?: number
  ) {
    super(message);
    this.name = 'CliError';
  }
}

/**
 * Format and output an error, then exit.
 * JSON mode: structured JSON to stdout.
 * Human mode: colored text (preserves existing behavior).
 */
export function handleError(error: unknown, json: boolean): never {
  if (error instanceof CliError) {
    if (json) {
      outputJson({
        ok: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.suggestion ? { suggestion: error.suggestion } : {}),
        },
      });
    } else {
      logger.error(pc.red(error.message));
      if (error.suggestion) {
        logger.error(error.suggestion);
      }
    }
  } else {
    const message = error instanceof Error ? error.message : 'Unknown error';
    if (json) {
      outputJson({
        ok: false,
        error: { code: 'UNKNOWN' as ErrorCode, message },
      });
    } else {
      logger.error(pc.red(message));
    }
  }
  process.exit(1);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ActionFn = (...args: any[]) => Promise<void>;

/**
 * Wraps a Commander action handler with structured error handling.
 * Catches CliError and unknown errors, routes to JSON or human output.
 */
export function wrapAction<T extends ActionFn>(fn: T): T {
  const wrapped = async (...args: unknown[]) => {
    try {
      await fn(...args);
    } catch (error) {
      const cancelled = waitForTelemetryCancellation(error);
      if (cancelled) {
        await cancelled;
        return;
      }
      if (error instanceof Error && error.name === 'ExitPromptError') {
        return exitWithTelemetry(0, 'cancelled');
      }

      // Find options.json in Commander args
      let json = false;
      for (const arg of args) {
        if (arg && typeof arg === 'object' && 'json' in arg) {
          json = !!(arg as Record<string, unknown>).json;
          break;
        }
      }

      const pending = prepareTelemetryExit(1, 'failed', error);
      if (pending) await pending;
      handleError(error, json);
    }
  };
  return wrapped as unknown as T;
}
