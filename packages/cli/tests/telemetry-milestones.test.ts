import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AccountInfo } from '@azure/msal-node';
import type { RecordedEvent } from '../src/telemetry/contract.js';
import type { AppCreateInput } from '../src/commands/app/create-action.js';
import { NOOP_TELEMETRY, setTelemetryTracker } from '../src/telemetry/context.js';
import { observeWorkflowReady } from '../src/telemetry/workflow.js';
import { openInstallLink } from '../src/telemetry/install.js';
import { workflowFixture, type WorkflowFixture } from './helpers/workflow-fixture.js';

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  input: vi.fn(),
  confirm: vi.fn(),
  confirmAction: vi.fn(),
  interactive: vi.fn(),
  scaffold: vi.fn(),
  agent: vi.fn(),
  getAccount: vi.fn(),
  login: vi.fn(),
  getToken: vi.fn(),
  environment: vi.fn(),
  createAad: vi.fn(),
  importApp: vi.fn(),
  createBot: vi.fn(),
  socket: vi.fn(),
  fetchApp: vi.fn(),
  fetchDetails: vi.fn(),
  fetchBot: vi.fn(),
  updateBot: vi.fn(),
  updateDetails: vi.fn(),
  getLocation: vi.fn(),
  getCommunication: vi.fn(),
  basicEditor: vi.fn(),
  browser: vi.fn(),
  output: vi.fn(),
}));

vi.mock('@inquirer/prompts', () => ({
  select: mocks.select,
  input: mocks.input,
  confirm: mocks.confirm,
}));
vi.mock('../src/utils/interactive.js', () => ({
  isInteractive: mocks.interactive,
  isAutoConfirm: () => false,
  isLocalSession: () => true,
  confirmAction: mocks.confirmAction,
}));
vi.mock('../src/auth/index.js', () => ({
  getAccount: mocks.getAccount,
  login: mocks.login,
  getTokenSilent: mocks.getToken,
  graphScopes: [],
  teamsDevPortalScopes: [],
}));
vi.mock('../src/utils/environment.js', () => ({ checkAndDisplayEnvironment: mocks.environment }));
vi.mock('../src/utils/errors.js', async (original) => ({
  ...(await original<typeof import('../src/utils/errors.js')>()),
  wrapAction: <A extends unknown[], R>(action: (...args: A) => Promise<R>): typeof action => action,
}));
vi.mock('../src/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock('../src/utils/json-output.js', () => ({ outputJson: mocks.output }));
vi.mock('../src/utils/browser.js', () => ({
  openInBrowser: mocks.browser,
  printLinkBanner: vi.fn(),
}));
vi.mock('../src/utils/spinner.js', () => ({
  createSilentSpinner: () => ({
    start() {
      return this;
    },
    success: vi.fn(),
    error: vi.fn(),
    stop: vi.fn(),
  }),
}));
vi.mock('../src/utils/config.js', () => ({ getConfig: async () => undefined }));
vi.mock('../src/commands/agent/user/create.js', () => ({ runAgentUserCreate: mocks.agent }));
vi.mock('../src/project/scaffold.js', async (original) => ({
  ...(await original<typeof import('../src/project/scaffold.js')>()),
  scaffoldProject: mocks.scaffold,
}));
vi.mock('../src/apps/index.js', async (original) => ({
  ...(await original<typeof import('../src/apps/index.js')>()),
  createAadAppViaTdp: mocks.createAad,
  importAppPackage: mocks.importApp,
  createTdpBotHandler: () => ({ createBot: mocks.createBot }),
  setSocketMode: mocks.socket,
  fetchApp: mocks.fetchApp,
  fetchAppDetailsV2: mocks.fetchDetails,
  fetchBot: mocks.fetchBot,
  updateBot: mocks.updateBot,
  updateAppDetails: mocks.updateDetails,
  getBotLocation: mocks.getLocation,
  getBotCommunicationConfiguration: mocks.getCommunication,
  showBasicInfoEditor: mocks.basicEditor,
}));

const account: AccountInfo = {
  homeAccountId: randomUUID(),
  localAccountId: randomUUID(),
  tenantId: randomUUID(),
  environment: 'example.invalid',
  username: 'sensitive-user-canary@example.invalid',
};
const botId = randomUUID();
const teamsAppId = randomUUID();
const input: AppCreateInput = {
  name: 'sensitive-app-canary',
  endpoint: undefined,
  socketMode: false,
  serviceManagementReference: undefined,
  signInAudience: 'AzureADMultipleOrgs',
  generateSecret: false,
  botLocation: 'tm',
  azureContext: undefined,
  description: undefined,
  scopes: undefined,
  developer: undefined,
  colorIconBuffer: undefined,
  outlineIconBuffer: undefined,
};
let fixture: WorkflowFixture;
let previousCwd: string;

async function events(): Promise<RecordedEvent[]> {
  return (await fixture.state.read(fixture.session))?.queue.map((row) => row.event) ?? [];
}

beforeEach(async () => {
  vi.resetAllMocks();
  previousCwd = process.cwd();
  fixture = await workflowFixture();
  process.chdir(fixture.cwd);
  mocks.interactive.mockReturnValue(false);
  mocks.confirmAction.mockResolvedValue(true);
  mocks.getAccount.mockResolvedValue(account);
  mocks.getToken.mockResolvedValue('generated-test-token');
  mocks.login.mockResolvedValue(account);
  mocks.createAad.mockResolvedValue({ appId: botId });
  mocks.importApp.mockResolvedValue({ teamsAppId });
  mocks.createBot.mockResolvedValue(undefined);
  mocks.socket.mockResolvedValue({ changed: true, configuration: {} });
  mocks.environment.mockResolvedValue(undefined);
  mocks.browser.mockResolvedValue(undefined);
  mocks.scaffold.mockImplementation(async (options: { targetDir: string }) => {
    await mkdir(options.targetDir, { recursive: true });
  });
  mocks.fetchApp.mockResolvedValue({
    teamsAppId,
    appName: 'sensitive-app-canary',
    bots: [{ botId }],
  });
  mocks.fetchDetails.mockResolvedValue({
    teamsAppId,
    shortName: 'sensitive-app-canary',
    version: '1.0.0',
    bots: [{ botId, scopes: ['personal'] }],
    validDomains: [],
  });
  mocks.fetchBot.mockResolvedValue({
    botId,
    messagingEndpoint: 'https://old.example.invalid/api/messages',
  });
  mocks.getLocation.mockResolvedValue('tm');
  mocks.getCommunication.mockResolvedValue({
    endpointConfiguration: { supportsSocketMode: false },
  });
  mocks.updateDetails.mockResolvedValue({});
  const { appUpdateCommand } = await import('../src/commands/app/update.js');
  for (const option of appUpdateCommand.options) {
    appUpdateCommand.setOptionValue(option.attributeName(), option.defaultValue);
  }
});

afterEach(async () => {
  process.chdir(previousCwd);
  setTelemetryTracker(NOOP_TELEMETRY);
  fixture.tracker.dispose();
  await rm(fixture.root, { recursive: true, force: true });
});

describe('workflow business seams', () => {
  it('records a JSON scaffold before its early return and carries its attempt', async () => {
    const { createTypescriptProject } = await import('../src/commands/project/new/typescript.js');
    await createTypescriptProject('sensitive-project-canary', { template: 'echo', json: true });
    const rows = await events();
    expect(rows.map((row) => row.data.result)).toEqual(['started', 'succeeded']);
    expect(rows[1].data).toMatchObject({ language: 'typescript', template: 'echo' });
    expect(rows[0].data.attemptId).toBeDefined();
    expect(rows[1].data.attemptId).toBe(rows[0].data.attemptId);
    expect(mocks.output).toHaveBeenCalledOnce();
  });

  it('records missing-name intent before the language action validates', async () => {
    const { projectNewTypescriptCommand } = await import(
      '../src/commands/project/new/typescript.js'
    );
    await expect(
      projectNewTypescriptCommand.parseAsync(['--json'], { from: 'user' })
    ).rejects.toMatchObject({
      code: 'VALIDATION_MISSING',
    });
    expect((await events()).map((row) => row.data.result)).toEqual(['started', 'failed']);
    expect(mocks.scaffold).not.toHaveBeenCalled();
  });

  it('distinguishes a declined scaffold and supplied credentials without inventing registration', async () => {
    const { createTypescriptProject } = await import('../src/commands/project/new/typescript.js');
    mocks.confirmAction.mockResolvedValueOnce(false);
    await createTypescriptProject('declined-canary', { template: 'echo', json: true });
    await createTypescriptProject('supplied-canary', {
      template: 'echo',
      json: true,
      clientId: randomUUID(),
    });
    const rows = await events();
    expect(rows.map((row) => row.data.result)).toEqual([
      'started',
      'cancelled',
      'started',
      'succeeded',
    ]);
    expect(rows[3].data.source).toBe('supplied_credentials');
    expect(mocks.createAad).not.toHaveBeenCalled();
  });

  it('completes the shared scaffold before Agent 365 provisioning and adds no agent milestone', async () => {
    const { createTypescriptProject } = await import('../src/commands/project/new/typescript.js');
    mocks.interactive.mockReturnValue(true);
    mocks.confirm.mockResolvedValueOnce(true);
    mocks.select.mockResolvedValueOnce('agent');
    mocks.agent.mockImplementationOnce(async () => {
      expect((await events()).map((row) => row.data.result)).toEqual(['started', 'succeeded']);
      return { agentBlueprintId: randomUUID(), agenticUserId: randomUUID() };
    });
    await createTypescriptProject('agent-canary', { template: 'echo' });
    expect(mocks.agent).toHaveBeenCalledOnce();
    expect((await events()).every((row) => row.data.telemetryMarker === 'project.create')).toBe(
      true
    );
  });

  it('records cached login without a sign-in and completes new login before environment work', async () => {
    const { loginCommand } = await import('../src/commands/auth/login.js');
    await loginCommand.parseAsync([], { from: 'user' });
    expect(mocks.login).not.toHaveBeenCalled();
    mocks.getAccount.mockResolvedValueOnce(null);
    mocks.environment.mockImplementationOnce(async () => {
      expect((await events()).at(-1)?.data).toMatchObject({ result: 'succeeded', source: 'new' });
    });
    await loginCommand.parseAsync(['--device-code'], { from: 'user' });
    expect(
      (await events()).filter((row) => row.data.result !== 'started').map((row) => row.data.source)
    ).toEqual(['cached', 'new']);
  });

  it('keeps a confirmed imported app link when bot registration subsequently fails', async () => {
    const { createApp } = await import('../src/commands/app/create-action.js');
    mocks.createBot.mockRejectedValueOnce(new Error('sensitive-api-response'));
    await expect(createApp(input)).rejects.toThrow('sensitive-api-response');
    const rows = await events();
    expect(rows.map((row) => row.data.result)).toEqual(['started', 'failed', undefined]);
    expect(rows[2].data).toMatchObject({ source: 'link', teamsAppId });
    expect(rows[2].data.appId).toBeUndefined();
  });

  it('does not claim a bot or Teams app from AAD creation alone', async () => {
    const { createApp } = await import('../src/commands/app/create-action.js');
    mocks.importApp.mockRejectedValueOnce(new Error('sensitive-import-response'));
    await expect(createApp(input)).rejects.toThrow('sensitive-import-response');
    expect(await events()).toHaveLength(2);
    expect((await events()).some((row) => row.data.source === 'link')).toBe(false);
  });

  it('latches a swallowed socket failure without changing the returned product result', async () => {
    const { createApp } = await import('../src/commands/app/create-action.js');
    mocks.socket.mockRejectedValueOnce(
      Object.assign(new Error('sensitive-socket-response'), { status: 403 })
    );
    const result = await createApp({ ...input, socketMode: true });
    expect(result.socketModeError).toBe('sensitive-socket-response');
    const rows = await events();
    expect(rows, JSON.stringify({ enabled: fixture.tracker.enabled, rows })).toHaveLength(3);
    expect(rows[1].data).toMatchObject({ result: 'failed', errorCode: 'HTTP_403' });
    expect(rows[2].data).toMatchObject({ source: 'link', appId: botId, teamsAppId });
  });

  it('retains both confirmed IDs when a later credential write fails', async () => {
    const { runAppCreate } = await import('../src/commands/app/create.js');
    const destination = join(fixture.cwd, 'not-a-file');
    await mkdir(destination);
    await expect(
      runAppCreate({
        name: input.name,
        secret: false,
        json: true,
        env: destination,
      })
    ).rejects.toThrow();
    const rows = await events();
    expect(rows.map((row) => row.data.result)).toEqual(['started', 'failed', undefined]);
    expect(rows[2].data).toMatchObject({ source: 'link', appId: botId, teamsAppId });
    expect((await fixture.state.read(fixture.session))?.projects).toBeUndefined();
  });

  it('binds an app-first root after writing credentials and ends before post-create menus', async () => {
    const { runAppCreate } = await import('../src/commands/app/create.js');
    mocks.interactive.mockReturnValue(true);
    mocks.select.mockImplementationOnce(async () => {
      const rows = await events();
      expect(rows.map((row) => row.data.result)).toEqual(['started', 'succeeded', undefined]);
      expect(rows[1].data.attemptOrigin).toBe('existing_project');
      return 'done';
    });
    await runAppCreate({ name: input.name, secret: false, env: join(fixture.cwd, '.env') });
    expect((await fixture.state.read(fixture.session))?.projects).toHaveLength(1);
  });

  it('aggregates endpoint, domains, and socket flag changes in one operation', async () => {
    const { appUpdateCommand } = await import('../src/commands/app/update.js');
    await appUpdateCommand.parseAsync(
      [
        teamsAppId,
        '--endpoint',
        'https://new.example.invalid/api/messages',
        '--messaging-mode',
        'http',
        '--json',
      ],
      { from: 'user' }
    );
    expect((await events()).map((row) => row.data.result)).toEqual(['started', 'succeeded']);
    expect(mocks.updateBot).toHaveBeenCalledOnce();
    expect(mocks.updateDetails).toHaveBeenCalledOnce();
    expect(mocks.socket).toHaveBeenCalledOnce();
  });

  it('records failed requested menu changes even when the menu catches the error and continues', async () => {
    const { showUpdateMenu } = await import('../src/commands/app/update.js');
    mocks.select
      .mockResolvedValueOnce('edit-messaging-mode')
      .mockResolvedValueOnce('socket')
      .mockResolvedValueOnce('back');
    mocks.socket.mockRejectedValueOnce(new Error('sensitive-menu-response'));
    await showUpdateMenu({ teamsAppId }, 'generated-test-token');
    await fixture.tracker.finalize('succeeded');
    expect((await events()).map((row) => row.data.result)).toEqual(['started', 'failed']);
  });

  it('does not invalidate completed configuration when a later unrelated edit fails', async () => {
    const { appUpdateCommand } = await import('../src/commands/app/update.js');
    const error = new Error('sensitive-unrelated-edit');
    mocks.updateDetails.mockResolvedValueOnce({}).mockRejectedValueOnce(error);
    await expect(
      appUpdateCommand.parseAsync(
        [
          teamsAppId,
          '--endpoint',
          'https://new.example.invalid/api/messages',
          '--name',
          'new-name-canary',
          '--json',
        ],
        { from: 'user' }
      )
    ).rejects.toBe(error);
    expect((await events()).map((row) => row.data.result)).toEqual(['started', 'succeeded']);
  });

  it('latches a failed domain update and aggregates repeated menu choices', async () => {
    const { showUpdateMenu } = await import('../src/commands/app/update.js');
    mocks.select
      .mockResolvedValueOnce('edit-messaging-mode')
      .mockResolvedValueOnce('http')
      .mockResolvedValueOnce('edit-messaging-mode')
      .mockResolvedValueOnce('socket')
      .mockResolvedValueOnce('back');
    mocks.input.mockResolvedValueOnce('https://new.example.invalid/api/messages');
    mocks.updateDetails.mockRejectedValueOnce(
      Object.assign(new Error('sensitive-domains-response'), { status: 503 })
    );
    await showUpdateMenu({ teamsAppId }, 'generated-test-token');
    await fixture.tracker.finalize('succeeded');
    const rows = await events();
    expect(rows.map((row) => row.data.result)).toEqual(['started', 'failed']);
    expect(rows[1].data.errorCode).toBe('HTTP_503');
    expect(mocks.socket).toHaveBeenCalledOnce();
  });

  it('keeps successful menu configuration separate from a later unrelated editor failure', async () => {
    const { showUpdateMenu } = await import('../src/commands/app/update.js');
    const error = new Error('sensitive-unrelated-editor');
    mocks.select
      .mockResolvedValueOnce('edit-messaging-mode')
      .mockResolvedValueOnce('socket')
      .mockResolvedValueOnce('edit-basic-info');
    mocks.basicEditor.mockRejectedValueOnce(error);
    await expect(showUpdateMenu({ teamsAppId }, 'generated-test-token')).rejects.toBe(error);
    await fixture.tracker.finalize('failed');
    expect((await events()).map((row) => row.data.result)).toEqual(['started', 'succeeded']);
  });

  it('does not create a configure operation for parent navigation or unrelated edits', async () => {
    const { showUpdateMenu, appUpdateCommand } = await import('../src/commands/app/update.js');
    mocks.select.mockResolvedValueOnce('back');
    await showUpdateMenu({ teamsAppId }, 'generated-test-token');
    await appUpdateCommand.parseAsync([teamsAppId, '--name', 'new-name-canary', '--json'], {
      from: 'user',
    });
    expect(await events()).toEqual([]);
  });

  it('observes only awaited install opens and preserves the browser result or error', async () => {
    const { openInBrowser } = await import('../src/utils/browser.js');
    await openInBrowser('https://portal.example.invalid');
    await openInstallLink('https://teams.microsoft.com/l/app/test-only');
    const error = new Error('sensitive-browser-response');
    mocks.browser.mockRejectedValueOnce(error);
    await expect(openInstallLink('https://teams.microsoft.com/l/app/test-only')).rejects.toBe(
      error
    );
    expect((await events()).map((row) => row.data.result)).toEqual(['succeeded', 'failed']);
    expect((await events()).every((row) => row.data.durationMs === undefined)).toBe(true);
  });

  it('does not replace browser results with a synchronous observer failure', async () => {
    setTelemetryTracker({
      ...NOOP_TELEMETRY,
      enabled: true,
      workflowEnabled: true,
      track: (): Promise<void> => {
        throw new Error('observer-failure');
      },
    });
    await expect(
      openInstallLink('https://teams.microsoft.com/l/app/test-only')
    ).resolves.toBeUndefined();
    const error = new Error('original-browser-failure');
    mocks.browser.mockRejectedValueOnce(error);
    await expect(openInstallLink('https://teams.microsoft.com/l/app/test-only')).rejects.toBe(
      error
    );
    expect(mocks.browser).toHaveBeenCalledTimes(2);
  });

  it('queues the loaded version atomically and suppresses the self-update invocation', async () => {
    const scope = { deadline: performance.now() + 1000, signal: new AbortController().signal };
    await observeWorkflowReady(fixture.tracker, scope, false, fixture.cwd);
    expect(await events()).toEqual([]);
    await observeWorkflowReady(fixture.tracker, scope, true, fixture.cwd);
    expect((await events()).map((row) => row.data.telemetryMarker)).toEqual(['cli.version_change']);
    expect((await fixture.state.read(fixture.session))?.version).toBe('3.0.0');
    await observeWorkflowReady(fixture.tracker, scope, true, fixture.cwd);
    expect(await events()).toHaveLength(1);
  });

  it('keeps every source-built event free of names, paths, URLs, account objects, and raw errors', async () => {
    const { createTypescriptProject } = await import('../src/commands/project/new/typescript.js');
    const { createApp } = await import('../src/commands/app/create-action.js');
    const { loginCommand } = await import('../src/commands/auth/login.js');
    const { appUpdateCommand } = await import('../src/commands/app/update.js');
    await observeWorkflowReady(
      fixture.tracker,
      {
        deadline: performance.now() + 1000,
        signal: new AbortController().signal,
      },
      true,
      fixture.cwd
    );
    await createTypescriptProject('sensitive-project-canary', { template: 'echo', json: true });
    await loginCommand.parseAsync([], { from: 'user' });
    await createApp(input);
    await appUpdateCommand.parseAsync([teamsAppId, '--messaging-mode', 'socket', '--json'], {
      from: 'user',
    });
    await openInstallLink('https://teams.microsoft.com/l/app/test-only');
    const rows = await events();
    expect(new Set(rows.map((row) => row.data.telemetryMarker)).size).toBe(6);
    const serialized = JSON.stringify(rows);
    expect(serialized).not.toMatch(
      /sensitive-|example\.invalid|https?:|[A-Z]:\\\\|@(?!microsoft)|\.env|raw-error/i
    );
    expect(serialized).not.toContain(fixture.cwd);
    await writeFile(join(fixture.root, 'checked-events.json'), serialized);
  });
});
