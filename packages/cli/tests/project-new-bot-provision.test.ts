import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockInput = vi.fn();
const mockConfirm = vi.fn();
const mockSelect = vi.fn();
const mockConfirmAction = vi.fn();
const mockIsAutoConfirm = vi.fn();
const mockIsInteractive = vi.fn();
const mockRunAppCreate = vi.fn();
const mockRunAgentUserCreate = vi.fn();
const mockRunAgentBlueprintCreate = vi.fn();
const mockRunAgentIdentityCreate = vi.fn();
const mockRunAgentBotCreate = vi.fn();
const mockListTemplates = vi.fn();
const mockScaffoldProject = vi.fn();

vi.mock('@inquirer/prompts', () => ({
  input: mockInput,
  confirm: mockConfirm,
  select: mockSelect,
}));

vi.mock('../src/utils/interactive.js', () => ({
  confirmAction: mockConfirmAction,
  isAutoConfirm: mockIsAutoConfirm,
  isInteractive: mockIsInteractive,
}));

vi.mock('../src/commands/app/create.js', () => ({
  runAppCreate: mockRunAppCreate,
}));

vi.mock('../src/commands/agent/user/create.js', () => ({
  runAgentUserCreate: mockRunAgentUserCreate,
}));

vi.mock('../src/commands/agent/blueprint/create.js', () => ({
  runAgentBlueprintCreate: mockRunAgentBlueprintCreate,
}));

vi.mock('../src/commands/agent/identity/create.js', () => ({
  runAgentIdentityCreate: mockRunAgentIdentityCreate,
}));

vi.mock('../src/commands/agent/bot/create.js', () => ({
  runAgentBotCreate: mockRunAgentBotCreate,
}));

vi.mock('../src/project/scaffold.js', () => ({
  listTemplates: mockListTemplates,
  scaffoldProject: mockScaffoldProject,
}));

vi.mock('../src/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

const appCreateResult = {
  appName: 'PM Agent',
  teamsAppId: 'teams-app-id',
  botId: 'bot-client-id',
  endpoint: null,
  installLink: 'https://teams.microsoft.com/l/app/teams-app-id',
  portalLink: 'https://dev.teams.microsoft.com/apps/teams-app-id',
  botLocation: 'teams-managed' as const,
  credentials: {
    CLIENT_ID: 'bot-client-id',
    CLIENT_SECRET: 'bot-secret',
    TENANT_ID: 'tenant-id',
  },
};

const agentCreateResult = {
  agentBlueprintId: 'agent-blueprint-id',
  agentIdentityObjectId: 'agent-identity-id',
  agenticUserId: 'agentic-user-id',
  userPrincipalName: 'pm-agent@contoso.onmicrosoft.com',
  generatedConfigPath: 'agent.generated.config.json',
};

describe('project new app provisioning', () => {
  let originalCwd: string;
  let tempDir: string;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    originalCwd = process.cwd();
    tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'teams-cli-project-new-')));
    process.chdir(tempDir);

    mockConfirmAction.mockResolvedValue(true);
    mockIsAutoConfirm.mockReturnValue(false);
    mockIsInteractive.mockReturnValue(true);
    mockListTemplates.mockReturnValue(['echo']);
    mockScaffoldProject.mockResolvedValue(undefined);
    mockRunAgentBlueprintCreate.mockResolvedValue({
      agentBlueprintId: 'agent-blueprint-id',
      generatedConfigPath: 'agent.generated.config.json',
    });
    mockRunAgentIdentityCreate.mockResolvedValue({
      agentBlueprintId: 'agent-blueprint-id',
      agentIdentityObjectId: 'agent-identity-object-id',
      agentIdentityApplicationId: 'agent-identity-client-id',
      generatedConfigPath: 'agent.generated.config.json',
    });
    mockRunAgentBotCreate.mockResolvedValue({
      agentBlueprintId: 'agent-blueprint-id',
      agentIdentityObjectId: 'agent-identity-object-id',
      botId: 'agent-identity-client-id',
      teamsAppId: 'aai-teams-app-id',
      generatedConfigPath: 'agent.generated.config.json',
      needsRuntimeSetup: true,
    });
  });

  afterEach(() => {
    process.chdir(originalCwd);
    fs.rmSync(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('creates the project before optionally provisioning credentials into it', async () => {
    mockInput.mockResolvedValueOnce('PM Agent');
    mockSelect.mockResolvedValueOnce('typescript');
    mockConfirm.mockResolvedValueOnce(true);
    mockSelect.mockResolvedValueOnce('bot');
    mockRunAppCreate.mockResolvedValueOnce(appCreateResult);

    const { projectNewCommand } = await import('../src/commands/project/new/index.js');

    await projectNewCommand.parseAsync([], { from: 'user' });

    expect(mockScaffoldProject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'pm-agent',
        language: 'typescript',
        envVars: undefined,
      })
    );
    expect(mockConfirm).toHaveBeenCalledWith({
      message: 'Provision a Teams app, agentic user, or agentic identity backed app now?',
      default: true,
    });
    expect(mockSelect).toHaveBeenCalledWith(expect.objectContaining({
      message: 'What do you want to create?',
      choices: expect.arrayContaining([
        { name: 'Agentic identity backed app', value: 'agent-bot' },
      ]),
    }));
    expect(mockScaffoldProject.mock.invocationCallOrder[0]).toBeLessThan(
      mockConfirm.mock.invocationCallOrder[0]!
    );
    expect(mockRunAppCreate).toHaveBeenCalledWith(
      { env: path.join(tempDir, 'pm-agent', '.env') },
      {
        defaultName: 'PM Agent',
        skipPostCreateActions: true,
      }
    );
  });

  it('keeps the local project name even if the provisioned app name changes', async () => {
    mockInput.mockResolvedValueOnce('PM Agent');
    mockSelect.mockResolvedValueOnce('python');
    mockConfirm.mockResolvedValueOnce(true);
    mockSelect.mockResolvedValueOnce('bot');
    mockRunAppCreate.mockResolvedValueOnce({
      ...appCreateResult,
      appName: 'Renamed Agent',
    });

    const { projectNewCommand } = await import('../src/commands/project/new/index.js');

    await projectNewCommand.parseAsync([], { from: 'user' });

    expect(mockScaffoldProject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'pm-agent',
        language: 'python',
      })
    );
    expect(mockRunAppCreate).toHaveBeenCalledWith(
      { env: path.join(tempDir, 'pm-agent', '.env') },
      {
        defaultName: 'PM Agent',
        skipPostCreateActions: true,
      }
    );
  });

  it('routes to agent user create when the agentic user choice is selected', async () => {
    mockInput.mockResolvedValueOnce('PM Agent');
    mockSelect.mockResolvedValueOnce('typescript');
    mockConfirm.mockResolvedValueOnce(true);
    mockSelect.mockResolvedValueOnce('agent');
    mockRunAgentUserCreate.mockResolvedValueOnce(agentCreateResult);

    const { projectNewCommand } = await import('../src/commands/project/new/index.js');

    await projectNewCommand.parseAsync([], { from: 'user' });

    expect(mockRunAppCreate).not.toHaveBeenCalled();
    expect(mockRunAgentUserCreate).toHaveBeenCalledWith(
      undefined,
      {
        cwd: path.join(tempDir, 'pm-agent'),
        forceNewBlueprint: true,
        env: path.join(tempDir, 'pm-agent', '.env'),
      },
      undefined,
      'PM Agent'
    );
  });

  it.each(['typescript', 'python', 'csharp'] as const)(
    'provisions an AAI-backed bot from the %s project flow using the shared commands',
    async (language) => {
      mockInput.mockResolvedValueOnce('PM Agent');
      mockSelect.mockResolvedValueOnce(language);
      mockConfirm.mockResolvedValueOnce(true);
      mockSelect.mockResolvedValueOnce('agent-bot');

      const { projectNewCommand } = await import('../src/commands/project/new/index.js');
      await projectNewCommand.parseAsync([], { from: 'user' });

      const projectName = language === 'csharp' ? 'PmAgent' : 'pm-agent';
      const targetDir = path.join(tempDir, projectName);
      const credentialPath = language === 'csharp'
        ? path.join(targetDir, projectName, 'appsettings.Development.json')
        : path.join(targetDir, '.env');
      expect(mockRunAppCreate).not.toHaveBeenCalled();
      expect(mockRunAgentUserCreate).not.toHaveBeenCalled();
      expect(mockRunAgentBlueprintCreate).toHaveBeenCalledWith(
        'PM Agent',
        { cwd: targetDir, env: credentialPath },
        { suppressResult: true, skipEndpointPrompt: true }
      );
      expect(mockRunAgentIdentityCreate).toHaveBeenCalledWith(
        'agent-blueprint-id',
        { cwd: targetDir, env: credentialPath, identityName: 'PM Agent' },
        { suppressResult: true }
      );
      expect(mockRunAgentBotCreate).toHaveBeenCalledWith(
        'agent-identity-object-id', { cwd: targetDir }
      );
      expect(mockRunAgentBlueprintCreate.mock.invocationCallOrder[0]).toBeLessThan(
        mockRunAgentIdentityCreate.mock.invocationCallOrder[0]!
      );
      expect(mockRunAgentIdentityCreate.mock.invocationCallOrder[0]).toBeLessThan(
        mockRunAgentBotCreate.mock.invocationCallOrder[0]!
      );
      const { logger } = await import('../src/utils/logger.js');
      const nextStep = language === 'typescript'
        ? 'cd pm-agent && npm install && npm run dev'
        : language === 'csharp'
          ? 'cd PmAgent/PmAgent && dotnet run'
          : 'cd pm-agent';
      expect(logger.info).toHaveBeenCalledWith(expect.stringContaining(nextStep));
      if (language === 'python') {
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('pip install -e .'));
        expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('python src/main.py'));
      }
    }
  );

  it('returns the AAI bot metadata and does not auto-start with unverified runtime authentication', async () => {
    mockConfirm.mockResolvedValueOnce(true);
    mockSelect.mockResolvedValueOnce('agent-bot');
    const spawn = vi.spyOn(cp, 'spawnSync').mockImplementation(() => {
      throw new Error('Must not start an unconfigured AAI bot');
    });
    const { logger } = await import('../src/utils/logger.js');
    const { createTypescriptProject } = await import('../src/commands/project/new/typescript.js');

    const output = await createTypescriptProject('PM Agent', { template: 'echo', start: true });
    expect(output).toMatchObject({
      credentialsFile: path.join(tempDir, 'pm-agent', '.env'),
      agentBlueprintId: 'agent-blueprint-id',
      agentIdentityObjectId: 'agent-identity-object-id',
      agentIdentityApplicationId: 'agent-identity-client-id',
      botId: 'agent-identity-client-id',
      teamsAppId: 'aai-teams-app-id',
      needsRuntimeSetup: true,
    });
    expect(output).not.toHaveProperty('agenticUserId');
    expect(output).not.toHaveProperty('appCreateCommand');
    expect(spawn).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('--start'));
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('npm run dev'));
  });

  it('keeps the scaffolded project when AAI bot registration fails', async () => {
    mockConfirm.mockResolvedValueOnce(true);
    mockSelect.mockResolvedValueOnce('agent-bot');
    mockScaffoldProject.mockImplementationOnce(async (opts: { targetDir: string }) => {
      fs.mkdirSync(opts.targetDir, { recursive: true });
      fs.writeFileSync(path.join(opts.targetDir, 'agent.generated.config.json'), '{}');
    });
    mockRunAgentBotCreate.mockRejectedValueOnce(new Error('Azure provisioning failed'));
    const { createTypescriptProject } = await import('../src/commands/project/new/typescript.js');

    await expect(createTypescriptProject('PM Agent', { template: 'echo' })).rejects.toThrow(
      'Azure provisioning failed'
    );
    expect(fs.existsSync(path.join(tempDir, 'pm-agent', 'agent.generated.config.json'))).toBe(true);
  });

  it('shows app-create guidance when app provisioning is skipped', async () => {
    mockInput.mockResolvedValueOnce('PM Agent');
    mockSelect.mockResolvedValueOnce('typescript');
    mockConfirm.mockResolvedValueOnce(false);

    const { logger } = await import('../src/utils/logger.js');
    const { projectNewCommand } = await import('../src/commands/project/new/index.js');

    await projectNewCommand.parseAsync([], { from: 'user' });

    expect(mockRunAppCreate).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('teams app create --name "PM Agent" --env ".env"')
    );
  });

  it('prompts for the project name when project new ts omits it', async () => {
    mockInput.mockResolvedValueOnce('Prompted Agent');
    mockConfirm.mockResolvedValueOnce(false);

    const { projectNewTypescriptCommand } = await import('../src/commands/project/new/typescript.js');

    await projectNewTypescriptCommand.parseAsync(['--template', 'echo'], { from: 'user' });

    expect(mockScaffoldProject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'prompted-agent',
        language: 'typescript',
      })
    );
  });

  it('routes direct project new ts through app create after scaffolding when provisioning is accepted', async () => {
    mockConfirm.mockResolvedValueOnce(true);
    mockSelect.mockResolvedValueOnce('bot');
    mockRunAppCreate.mockResolvedValueOnce(appCreateResult);

    const { projectNewTypescriptCommand } = await import('../src/commands/project/new/typescript.js');

    await projectNewTypescriptCommand.parseAsync(['Direct Agent', '--template', 'echo'], { from: 'user' });

    expect(mockScaffoldProject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'direct-agent',
        language: 'typescript',
        envVars: undefined,
      })
    );
    expect(mockScaffoldProject.mock.invocationCallOrder[0]).toBeLessThan(
      mockConfirm.mock.invocationCallOrder[0]!
    );
    expect(mockRunAppCreate).toHaveBeenCalledWith(
      { env: path.join(tempDir, 'direct-agent', '.env') },
      {
        defaultName: 'Direct Agent',
        skipPostCreateActions: true,
      }
    );
  });

  it('runs app create with the C# appsettings path after provisioning', async () => {
    mockConfirm.mockResolvedValueOnce(true);
    mockSelect.mockResolvedValueOnce('bot');
    mockRunAppCreate.mockResolvedValueOnce(appCreateResult);

    const { createCsharpProject } = await import('../src/commands/project/new/csharp.js');

    await createCsharpProject('PM Agent', { template: 'echo' });

    expect(mockScaffoldProject).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'PmAgent',
        language: 'csharp',
        envVars: undefined,
      })
    );
    expect(mockRunAppCreate).toHaveBeenCalledWith(
      { env: path.join(tempDir, 'PmAgent', 'PmAgent', 'appsettings.Development.json') },
      {
        defaultName: 'PM Agent',
        skipPostCreateActions: true,
      }
    );
  });

  it('includes the nested C# credentials path in deferred agent provisioning guidance', async () => {
    mockConfirm.mockResolvedValueOnce(false);

    const { logger } = await import('../src/utils/logger.js');
    const { createCsharpProject } = await import('../src/commands/project/new/csharp.js');

    await createCsharpProject('PM Agent', { template: 'echo' });

    expect(mockRunAgentUserCreate).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('teams agent user create --env "PmAgent/appsettings.Development.json"')
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining('teams app create --agentic --name "PM Agent" --env "PmAgent/appsettings.Development.json" --endpoint')
    );
  });

  it('removes the local project directory when scaffold fails', async () => {
    mockScaffoldProject.mockImplementationOnce(async (opts: { targetDir: string }) => {
      fs.mkdirSync(opts.targetDir, { recursive: true });
      fs.writeFileSync(path.join(opts.targetDir, 'partial.txt'), 'partial', 'utf8');
      throw new Error('scaffold failed');
    });

    const { createTypescriptProject } = await import('../src/commands/project/new/typescript.js');
    const targetDir = path.join(tempDir, 'pm-agent');

    await expect(createTypescriptProject('PM Agent', { template: 'echo' })).rejects.toThrow(
      'scaffold failed'
    );

    expect(fs.existsSync(targetDir)).toBe(false);
  });
});
