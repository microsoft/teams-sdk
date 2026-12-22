import {
  createAadAppViaTdp,
  createClientSecret,
  createManifestZip,
  getAadAppByClientId,
  importAppPackage,
  type ManifestOptions,
  createTdpBotHandler,
  createAzureBotHandler,
  type AzureContext,
  type BotLocation,
  type BotScope,
  installLink,
  portalLink,
  setSocketMode,
} from '../../apps/index.js';
import { getAccount, getTokenSilent, graphScopes, teamsDevPortalScopes } from '../../auth/index.js';
import type { EnvValues } from '../../utils/env.js';
import { CliError } from '../../utils/errors.js';

export type AppCreateSignInAudience = 'AzureADMyOrg' | 'AzureADMultipleOrgs';

export interface BotCreateInput {
  name: string;
  endpoint: string | undefined;
  socketMode: boolean;
  serviceManagementReference: string | undefined;
  signInAudience: AppCreateSignInAudience;
  generateSecret: boolean;
  botLocation: BotLocation;
  azureContext: AzureContext | undefined;
}

export interface AppCreateInput extends BotCreateInput {
  description: { short: string; full?: string } | undefined;
  scopes: BotScope[] | undefined;
  developer:
    | {
        name: string;
        websiteUrl: string;
        privacyUrl: string;
        termsOfUseUrl: string;
      }
    | undefined;
  colorIconBuffer: Buffer | undefined;
  outlineIconBuffer: Buffer | undefined;
}

export interface BotCreateResult {
  botName: string;
  botId: string;
  endpoint: string | null;
  botLocation: 'teams-managed' | 'azure';
  /** True only when socket mode was requested and successfully enabled. */
  socketMode: boolean;
  /** Set when socket mode was requested but enabling it failed; the app and bot still exist. */
  socketModeError: string | undefined;
  secretSkipped: boolean;
  credentials: EnvValues;
}

export interface AppCreateResult extends Omit<BotCreateResult, 'botName'> {
  appName: string;
  teamsAppId: string;
  installLink: string;
  portalLink: string;
}

export interface AppCreateProgress {
  start(message: string): void;
  success(message: string): void;
  error(message: string): void;
}

interface CreatedBotIdentity {
  clientId: string;
  tdpToken: string;
  credentials: EnvValues;
}

async function createBotIdentity(
  input: BotCreateInput,
  progress?: AppCreateProgress
): Promise<CreatedBotIdentity> {
  if (input.botLocation === 'azure' && !input.azureContext) {
    throw new CliError(
      'VALIDATION_MISSING',
      'Azure context is required when creating an Azure bot.',
      'Provide an Azure subscription and resource group, or use Teams-managed bot hosting.'
    );
  }

  progress?.start('Acquiring tokens...');
  const account = await getAccount();
  if (!account) {
    throw new CliError('AUTH_REQUIRED', 'Not logged in.', 'Run `teams login` first.');
  }

  let graphToken: string | null | undefined;
  if (input.generateSecret) {
    graphToken = await getTokenSilent(graphScopes);
    if (!graphToken) {
      progress?.error('Failed to get Graph token');
      throw new CliError(
        'AUTH_TOKEN_FAILED',
        'Failed to get Graph token.',
        'Try `teams login` again.'
      );
    }
  }

  const tdpToken = await getTokenSilent(teamsDevPortalScopes);
  if (!tdpToken) {
    progress?.error('Failed to get TDP token');
    throw new CliError(
      'AUTH_TOKEN_FAILED',
      'Failed to get TDP token.',
      'Try `teams login` again.'
    );
  }
  progress?.success('Tokens acquired');

  progress?.start('Creating Azure AD app...');
  const aadApp = await createAadAppViaTdp(tdpToken, input.name, {
    serviceManagementReference: input.serviceManagementReference,
    signInAudience: input.signInAudience,
  });
  const clientId = aadApp.appId;
  progress?.success(`Created Azure AD app (${clientId})`);

  let secretText: string | undefined;
  if (input.generateSecret) {
    progress?.start('Generating client secret...');
    let graphApp: { id: string } | null = null;
    let graphLookupError: unknown;
    for (let i = 0; i < 10; i++) {
      try {
        graphApp = await getAadAppByClientId(graphToken!, clientId);
        break;
      } catch (error) {
        graphLookupError = error;
        if (i < 9) {
          await new Promise((resolve) => setTimeout(resolve, 3000));
        }
      }
    }
    if (!graphApp) {
      progress?.error('AAD app not available in Graph API');
      const lastError =
        graphLookupError instanceof Error ? ` Last error: ${graphLookupError.message}` : '';
      throw new CliError(
        'NOT_FOUND_AAD',
        `AAD app not yet available in Graph API.${lastError}`,
        'Try again shortly.'
      );
    }
    const secret = await createClientSecret(graphToken!, graphApp.id);
    secretText = secret.secretText;
    progress?.success('Generated client secret');
  }

  return {
    clientId,
    tdpToken,
    credentials: {
      CLIENT_ID: clientId,
      ...(secretText !== undefined && { CLIENT_SECRET: secretText }),
      TENANT_ID: account.tenantId,
    },
  };
}

async function registerCreatedBot(
  input: BotCreateInput,
  identity: CreatedBotIdentity,
  progress?: AppCreateProgress
): Promise<BotCreateResult> {
  const { clientId, tdpToken } = identity;
  progress?.start('Registering bot...');
  const handler =
    input.botLocation === 'tm'
      ? createTdpBotHandler(tdpToken)
      : createAzureBotHandler(input.azureContext!);
  try {
    await handler.createBot({ botId: clientId, name: input.name, endpoint: input.endpoint });
  } catch (error) {
    progress?.error('Bot registration failed');
    throw new CliError(
      'API_ERROR',
      `Could not complete bot registration for Application ID ${clientId}: ${error instanceof Error ? error.message : String(error)}`,
      'The Entra app already exists, and the bot registration may be partially created. Inspect these resources before retrying; no resources were rolled back.'
    );
  }
  progress?.success('Bot registered');

  let socketMode = false;
  let socketModeError: string | undefined;
  if (input.socketMode) {
    progress?.start('Enabling socket mode...');
    try {
      await setSocketMode(tdpToken, clientId, true);
      socketMode = true;
      progress?.success('Socket mode enabled');
    } catch (error) {
      socketModeError = error instanceof Error ? error.message : String(error);
      progress?.error('Failed to enable socket mode');
    }
  }

  return {
    botName: input.name,
    botId: clientId,
    endpoint: input.endpoint ?? null,
    botLocation: input.botLocation === 'tm' ? 'teams-managed' : 'azure',
    socketMode,
    socketModeError,
    secretSkipped: !input.generateSecret,
    credentials: identity.credentials,
  };
}

export async function createBot(
  input: BotCreateInput,
  progress?: AppCreateProgress
): Promise<BotCreateResult> {
  const identity = await createBotIdentity(input, progress);
  return registerCreatedBot(input, identity, progress);
}

export async function createApp(
  input: AppCreateInput,
  progress?: AppCreateProgress
): Promise<AppCreateResult> {
  const identity = await createBotIdentity(input, progress);
  const manifestOpts: ManifestOptions = {
    botId: identity.clientId,
    botName: input.name,
    endpoint: input.endpoint,
    description: input.description,
    scopes: input.scopes,
    developer: input.developer,
    colorIconBuffer: input.colorIconBuffer,
    outlineIconBuffer: input.outlineIconBuffer,
  };
  const zipBuffer = createManifestZip(manifestOpts);
  progress?.start('Creating Teams app...');
  const importedApp = await importAppPackage(identity.tdpToken, zipBuffer);
  const teamsAppId = importedApp.teamsAppId;
  progress?.success(`Created Teams app (${teamsAppId})`);
  const { botName, ...bot } = await registerCreatedBot(input, identity, progress);
  return {
    ...bot,
    appName: botName,
    teamsAppId,
    installLink: installLink(teamsAppId, identity.credentials.TENANT_ID),
    portalLink: portalLink(teamsAppId),
  };
}
