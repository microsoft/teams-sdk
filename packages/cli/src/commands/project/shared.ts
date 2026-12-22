import fs from 'node:fs';
import path from 'node:path';
import { confirm, input, select } from '@inquirer/prompts';
import pc from 'picocolors';
import { CliError } from '../../utils/errors.js';
import { outputJson } from '../../utils/json-output.js';
import { logger } from '../../utils/logger.js';
import { confirmAction, isAutoConfirm, isInteractive } from '../../utils/interactive.js';
import {
  scaffoldProject,
  type ProjectLanguage,
  type ScaffoldOptions,
} from '../../project/scaffold.js';
import { runAppCreate, type AppCreateOutput } from '../app/create.js';
import { type AgentUserCreateOutput, runAgentUserCreate } from '../agent/user/create.js';
import { runAgentBlueprintCreate } from '../agent/blueprint/create.js';
import { runAgentIdentityCreate, type AgentIdentityCreateOutput } from '../agent/identity/create.js';
import { runAgentBotCreate, type AgentBotCreateOutput } from '../agent/bot/create.js';

export interface ProjectNewOutput {
  name: string;
  language: string;
  template: string;
  path: string;
  credentialsFile?: string;
  appCreateCommand?: string;
  teamsAppId?: string;
  botId?: string;
  agentBlueprintId?: string;
  agentIdentityObjectId?: string;
  agentIdentityApplicationId?: string;
  agenticUserId?: string;
  userPrincipalName?: string;
  generatedConfigPath?: string;
  needsRuntimeSetup?: boolean;
}

export interface ProjectNewCommandOptions {
  template: string;
  clientId?: string;
  clientSecret?: string;
  tenantId?: string;
  start?: boolean;
  json?: boolean;
}

export interface ProjectLanguageStrategy {
  language: ProjectLanguage;
  displayName: string;
  templates: string[];
  normalizeProjectName(rawName: string): string;
  validateProjectName(projectName: string): void;
  mapBaseEnvVars(baseEnvVars: Record<string, string>): Record<string, string>;
  renderNextSteps(projectName: string): void;
  startProject?: (targetDir: string, projectName: string) => void;
}

/**
 * Normalize a package/project name for TypeScript or Python.
 */
export function normalizePackageName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/^[._]/, '')
    .replace(/[^a-z\d\-~]+/g, '-');
}

/**
 * Gather environment variables from CLI options and process.env.
 */
export function gatherEnvVars(opts: {
  clientId?: string;
  clientSecret?: string;
  tenantId?: string;
}): Record<string, string> {
  const envVars: Record<string, string> = {};
  const clientId = opts.clientId ?? process.env.CLIENT_ID;
  const clientSecret = opts.clientSecret ?? process.env.CLIENT_SECRET;
  const tenantId = opts.tenantId ?? process.env.TENANT_ID;
  if (clientId) envVars.CLIENT_ID = clientId;
  if (clientSecret) envVars.CLIENT_SECRET = clientSecret;
  if (tenantId) envVars.TENANT_ID = tenantId;
  if (process.env.OPENAI_API_KEY) envVars.OPENAI_API_KEY = process.env.OPENAI_API_KEY;
  if (process.env.AZURE_OPENAI_API_KEY)
    envVars.AZURE_OPENAI_API_KEY = process.env.AZURE_OPENAI_API_KEY;
  if (process.env.AZURE_OPENAI_ENDPOINT)
    envVars.AZURE_OPENAI_ENDPOINT = process.env.AZURE_OPENAI_ENDPOINT;
  return envVars;
}

export function credentialFilePath(
  language: ProjectLanguage,
  targetDir: string,
  projectName: string
): string {
  if (language === 'csharp') {
    return path.join(targetDir, projectName, 'appsettings.Development.json');
  }
  return path.join(targetDir, '.env');
}

export function credentialDisplayPath(language: ProjectLanguage, projectName: string): string {
  if (language === 'csharp') {
    return path.posix.join(projectName, projectName, 'appsettings.Development.json');
  }
  return path.posix.join(projectName, '.env');
}

/**
 * Same as `credentialDisplayPath`, but relative to the project folder itself
 * (one less `projectName` prefix) -- for the "run from the project folder"
 * instruction, where the user has already `cd`'d into it.
 */
export function credentialDisplayPathFromProjectFolder(
  language: ProjectLanguage,
  projectName: string
): string {
  if (language === 'csharp') {
    return path.posix.join(projectName, 'appsettings.Development.json');
  }
  return '.env';
}

export function appCreateCommandFor(agentName: string, credentialsPath: string): string {
  return `teams app create --name ${quoteCommandArg(agentName)} --env ${quoteCommandArg(credentialsPath)}`;
}

/** `teams agent user create` takes an optional existing blueprint ID, not a name -- when creating a brand new blueprint it always prompts for the name interactively. */
export function agentUserCreateCommandHint(credentialsPath: string): string {
  return `teams agent user create --env ${quoteCommandArg(credentialsPath)}`;
}

export function hasCredentialValues(envVars: Record<string, string>): boolean {
  return Boolean(envVars.CLIENT_ID ?? envVars['Teams.ClientId'] ?? envVars['AzureAd.ClientId']);
}

export async function resolveProjectName(
  rawName: string | undefined,
  json = false
): Promise<string> {
  if (rawName?.trim()) return rawName;
  if (json || !isInteractive()) {
    throw new CliError('VALIDATION_MISSING', 'Project name is required.');
  }
  const promptedName = await input({
    message: 'Project name:',
    validate: (value) => (value.trim() ? true : 'Project name cannot be empty.'),
  });
  return promptedName;
}

export async function createProjectFromTemplate(
  rawName: string,
  options: ProjectNewCommandOptions,
  strategy: ProjectLanguageStrategy
): Promise<ProjectNewOutput | undefined> {
  const name = strategy.normalizeProjectName(rawName);

  if (!strategy.templates.includes(options.template)) {
    throw new CliError(
      'VALIDATION_FORMAT',
      `Unknown template "${options.template}".`,
      `Available templates: ${strategy.templates.join(', ')}`
    );
  }

  strategy.validateProjectName(name);

  const targetDir = path.join(process.cwd(), name);
  if (fs.existsSync(targetDir)) {
    throw new CliError('VALIDATION_CONFLICT', `"${name}" already exists.`);
  }

  const confirmed = await confirmAction(
    `Create ${strategy.displayName} app "${name}" using ${options.template} template?`,
    options.json
  );
  if (!confirmed) return undefined;

  const credentialPath = credentialFilePath(strategy.language, targetDir, name);
  const credentialDisplay = credentialDisplayPath(strategy.language, name);
  const baseEnvVars = strategy.mapBaseEnvVars(gatherEnvVars(options));
  const envVars = { ...baseEnvVars };
  const hasCredentials = hasCredentialValues(envVars);

  await scaffoldProjectWithCleanup({
    name,
    language: strategy.language,
    template: options.template,
    targetDir,
    envVars: Object.keys(envVars).length > 0 ? envVars : undefined,
  });

  const output: ProjectNewOutput = {
    name,
    language: strategy.language,
    template: options.template,
    path: targetDir,
    ...(hasCredentials ? { credentialsFile: credentialPath } : {}),
    ...(!hasCredentials
      ? { appCreateCommand: appCreateCommandFor(rawName.trim(), credentialDisplay) }
      : {}),
  };

  if (options.json) {
    outputJson(output);
    return output;
  }

  logger.info(pc.bold(pc.green(`App "${name}" created successfully at ${targetDir}`)));

  let hasProjectCredentials = hasCredentials;
  if (!hasProjectCredentials) {
    const provisionResult = await maybeProvisionAppForCreatedProject(
      rawName,
      options,
      credentialPath,
      targetDir
    );
    if (provisionResult?.kind === 'bot') {
      output.credentialsFile = provisionResult.result.credentialsFile ?? credentialPath;
      output.teamsAppId = provisionResult.result.teamsAppId;
      output.botId = provisionResult.result.botId;
      delete output.appCreateCommand;
      hasProjectCredentials = true;
    } else if (provisionResult?.kind === 'agent') {
      output.agentBlueprintId = provisionResult.result.agentBlueprintId;
      output.agenticUserId = provisionResult.result.agenticUserId;
      output.userPrincipalName = provisionResult.result.userPrincipalName;
      output.generatedConfigPath = provisionResult.result.generatedConfigPath;
      output.credentialsFile = provisionResult.result.credentialsFile ?? credentialPath;
      delete output.appCreateCommand;
      hasProjectCredentials = true;
    } else if (provisionResult?.kind === 'agent-bot') {
      output.agentBlueprintId = provisionResult.identity.agentBlueprintId;
      output.agentIdentityObjectId = provisionResult.identity.agentIdentityObjectId;
      output.agentIdentityApplicationId = provisionResult.identity.agentIdentityApplicationId;
      output.teamsAppId = provisionResult.result.teamsAppId;
      output.botId = provisionResult.result.botId;
      output.generatedConfigPath = provisionResult.result.generatedConfigPath;
      output.credentialsFile = provisionResult.identity.credentialsFile ?? credentialPath;
      output.needsRuntimeSetup = true;
      delete output.appCreateCommand;
      hasProjectCredentials = true;
    }
  }

  if (!hasProjectCredentials) {
    const credentialDisplayFromProjectFolder = credentialDisplayPathFromProjectFolder(
      strategy.language,
      name
    );
    logger.info('');
    logger.info(pc.bold('To provision an app, agentic user, or agentic identity backed app, run from the project folder:'));
    logger.info(pc.cyan(`  ${appCreateCommandFor(rawName.trim(), credentialDisplayFromProjectFolder)}`));
    logger.info(pc.dim('  (Teams app)'));
    logger.info(pc.cyan(`  ${agentUserCreateCommandHint(credentialDisplayFromProjectFolder)}`));
    logger.info(pc.dim('  (Agent 365 agentic user -- creates the blueprint + identity too)'));
    logger.info(pc.dim('  Or create an agentic identity backed app (Azure; runtime authentication setup required):'));
    logger.info(pc.cyan(`  teams app create --agentic --name ${quoteCommandArg(rawName.trim())} --env ${quoteCommandArg(credentialDisplayFromProjectFolder)} --endpoint <https-url> --subscription <id> --resource-group <name>`));
  }

  if (output.needsRuntimeSetup) {
    if (options.start) {
      logger.warn(pc.yellow('--start was skipped: configure and verify AAI-aware runtime authentication before starting this project.'));
    }
    strategy.renderNextSteps(name);
  } else if (options.start && strategy.startProject) {
    strategy.startProject(targetDir, name);
  } else {
    strategy.renderNextSteps(name);
  }

  return output;
}

type ProvisionResult =
  | { kind: 'bot'; result: AppCreateOutput }
  | { kind: 'agent'; result: AgentUserCreateOutput }
  | { kind: 'agent-bot'; identity: AgentIdentityCreateOutput; result: AgentBotCreateOutput };

async function maybeProvisionAppForCreatedProject(
  rawName: string,
  options: ProjectNewCommandOptions,
  credentialPath: string,
  targetDir: string
): Promise<ProvisionResult | undefined> {
  if (options.json || !isInteractive() || isAutoConfirm() || hasExplicitCredentials(options)) {
    return undefined;
  }

  const provisionApp = await confirm({
    message: 'Provision a Teams app, agentic user, or agentic identity backed app now?',
    default: true,
  });
  if (!provisionApp) return undefined;

  const choice = await select({
    message: 'What do you want to create?',
    choices: [
      { name: 'Teams app', value: 'bot' as const },
      { name: 'Agentic user', value: 'agent' as const },
      { name: 'Agentic identity backed app', value: 'agent-bot' as const },
    ],
  });

  if (choice === 'agent-bot') {
    const blueprint = await runAgentBlueprintCreate(
      rawName.trim(),
      { cwd: targetDir, env: credentialPath },
      { suppressResult: true, skipEndpointPrompt: true }
    );
    const identity = await runAgentIdentityCreate(
      blueprint.agentBlueprintId,
      { cwd: targetDir, env: credentialPath, identityName: rawName.trim() },
      { suppressResult: true }
    );
    const result = await runAgentBotCreate(identity.agentIdentityObjectId, { cwd: targetDir });
    return { kind: 'agent-bot', identity, result };
  }

  if (choice === 'agent') {
    // Agentic users don't produce a TDP Teams app/bot credentials file;
    // the generated config lands directly in the new project's directory.
    // A freshly scaffolded project never has an existing blueprint to
    // reuse, so skip that prompt entirely (`forceNewBlueprint`) and go
    // straight to creating a brand new blueprint + identity + user,
    // defaulting its name to the project name (still editable).
    const result = await runAgentUserCreate(
      undefined,
      { cwd: targetDir, forceNewBlueprint: true, env: credentialPath },
      undefined,
      rawName.trim()
    );
    return { kind: 'agent', result };
  }

  const result = await runAppCreate(
    { env: credentialPath },
    {
      defaultName: rawName.trim(),
      skipPostCreateActions: true,
    }
  );
  return result ? { kind: 'bot', result } : undefined;
}

export async function scaffoldProjectWithCleanup(opts: ScaffoldOptions): Promise<void> {
  const targetExisted = fs.existsSync(opts.targetDir);
  try {
    await scaffoldProject(opts);
  } catch (error) {
    if (!targetExisted && fs.existsSync(opts.targetDir)) {
      fs.rmSync(opts.targetDir, { recursive: true, force: true });
    }
    throw error;
  }
}

function quoteCommandArg(value: string): string {
  return JSON.stringify(value);
}

function hasExplicitCredentials(options: ProjectNewCommandOptions): boolean {
  return Boolean(
    options.clientId ??
      options.clientSecret ??
      options.tenantId ??
      process.env.CLIENT_ID ??
      process.env.CLIENT_SECRET ??
      process.env.TENANT_ID
  );
}
