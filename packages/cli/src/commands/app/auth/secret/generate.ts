import { createClientSecret, fetchApp, findBotEntraIdentity } from '../../../../apps/index.js';
import { confirmAction } from '../../../../utils/interactive.js';
import { getAccount, getTokenSilent, graphScopes } from '../../../../auth/index.js';
import { outputCredentials, writeCredentials } from '../../../../utils/env.js';
import { resolveCredentialDestination } from '../../../../utils/credential-destination.js';
import { CliError } from '../../../../utils/errors.js';
import { outputJson } from '../../../../utils/json-output.js';
import { createSilentSpinner } from '../../../../utils/spinner.js';

interface SecretGenerateOutput {
  botId: string;
  aadAppName: string;
  credentials?: {
    CLIENT_ID: string;
    CLIENT_SECRET: string;
    TENANT_ID: string;
  };
  credentialsFile?: string;
}

interface GenerateSecretOptions {
  /** TDP auth token */
  tdpToken: string;
  /** Teams app ID */
  appId: string;
  /** Explicit credentials file path, e.g. .env or appsettings.json (skips prompt) */
  envPath?: string;
  /** When true, prompt for credentials file path if not provided */
  interactive?: boolean;
  /** When true, output JSON instead of human-readable text */
  json?: boolean;
}

/**
 * Core secret generation logic. Acquires graph token, looks up bot/AAD app,
 * creates secret, and outputs credentials.
 *
 * Throws on failure. Caller decides how to handle errors.
 */
export async function generateSecret(opts: GenerateSecretOptions): Promise<void> {
  const silent = !!opts.json;
  const account = await getAccount();
  if (!account) {
    throw new CliError('AUTH_REQUIRED', 'Not logged in.', 'Run `teams login` first.');
  }

  let spinner = createSilentSpinner('Acquiring Graph token...', silent).start();
  const graphToken = await getTokenSilent(graphScopes);
  if (!graphToken) {
    spinner.error({ text: 'Failed to get Graph token' });
    throw new CliError(
      'AUTH_TOKEN_FAILED',
      'Failed to get Graph token.',
      'Try `teams login` again.'
    );
  }
  spinner.success({ text: 'Graph token acquired' });

  spinner = createSilentSpinner('Fetching app details...', silent).start();
  const app = await fetchApp(opts.tdpToken, opts.appId);

  if (!app.bots || app.bots.length === 0) {
    spinner.error({ text: 'This app has no bots' });
    throw new CliError('NOT_FOUND_BOT', 'This app has no bots.');
  }

  const clientId = app.bots[0].botId;
  spinner.success({ text: `Found bot (${clientId})` });

  spinner = createSilentSpinner('Checking bot identity...', silent).start();
  const identity = await findBotEntraIdentity(graphToken, clientId);
  if (identity.kind === 'agentIdentity') {
    spinner.error({ text: 'Agent identities do not use direct client secrets.' });
    throw new CliError(
      'VALIDATION_CONFLICT',
      'This bot uses an agent identity (AAI), which cannot use an ordinary application client secret.',
      'Use the parent Blueprint credentials associated with this agentic identity. Check agent.generated.config.json for the parent Blueprint details.'
    );
  }
  if (identity.kind === 'missing') {
    spinner.error({ text: 'No tenant-owned Entra application found.' });
    throw new CliError('NOT_FOUND_AAD', `No tenant-owned Entra application found for bot ${clientId}.`);
  }
  spinner.success({ text: `Found Entra application (${identity.displayName})` });

  const envPath = opts.envPath ?? await resolveCredentialDestination({
    interactive: !!opts.interactive,
    json: opts.json,
  });
  if (!(await confirmAction('Generate a new client secret?', silent))) return;

  spinner = createSilentSpinner('Generating client secret...', silent).start();
  const secret = await createClientSecret(graphToken, identity.objectId);
  spinner.success({ text: 'Generated client secret' });

  if (opts.json) {
    const credentialValues = {
      CLIENT_ID: clientId,
      CLIENT_SECRET: secret.secretText,
      TENANT_ID: account.tenantId,
    };

    if (envPath) {
      writeCredentials(envPath, credentialValues);
    }

    const result: SecretGenerateOutput = {
      botId: clientId,
      aadAppName: identity.displayName,
      ...(envPath
        ? { credentialsFile: envPath }
        : { credentials: credentialValues }),
    };
    outputJson(result);
  } else {
    outputCredentials(
      envPath,
      {
        CLIENT_ID: clientId,
        CLIENT_SECRET: secret.secretText,
        TENANT_ID: account.tenantId,
      },
      'Secret generated successfully!'
    );
  }
}
