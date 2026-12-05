#!/usr/bin/env node
import { createRequire } from 'node:module';
import { program, Command, CommanderError } from 'commander';
import { loginCommand, logoutCommand } from './commands/auth/index.js';
import { statusCommand } from './commands/status.js';
import { feedbackCommand } from './commands/feedback.js';
import { appCommand } from './commands/app/index.js';
import { agentCommand } from './commands/agent/index.js';
import { selfUpdateCommand } from './commands/self-update.js';
import { configCommand } from './commands/config/index.js';
import { projectCommand } from './commands/project/index.js';
import { CliError } from './utils/errors.js';
import { handleJsonHelp } from './utils/json-help.js';
import { logger, setVerbose } from './utils/logger.js';
import { isInteractive, setAutoConfirm } from './utils/interactive.js';
import { checkForUpdates } from './utils/update-check.js';
import { createCommandTelemetry, type CommandTelemetry } from './telemetry/controller.js';
import {
  onTelemetryReady,
  prepareTelemetryExit,
  waitForTelemetryCancellation,
} from './telemetry/lifecycle.js';
import { WORKFLOW_COLLECTION_APPROVED } from './telemetry/workflow-gate.js';
import { observeWorkflowReady } from './telemetry/workflow.js';
import pc from 'picocolors';

let telemetry: CommandTelemetry | undefined;
const entered = { time: new Date(), monotonic: performance.now() };
let versionEligible = true;
onTelemetryReady(
  (tracker, scope): Promise<void> => observeWorkflowReady(tracker, scope, versionEligible)
);

interface RootOptions {
  verbose?: boolean;
  yes?: boolean;
  disableAutoUpdate?: boolean;
  json?: boolean;
}

function renderUnhandledError(error: unknown): never {
  if (error instanceof CliError) {
    logger.error(pc.red(error.message));
    if (error.suggestion) logger.error(error.suggestion);
  } else {
    logger.error(pc.red(error instanceof Error ? error.message : 'Unknown error'));
  }
  process.exit(1);
}

// Preserve human rendering for failures in commands without a JSON error wrapper.
process.on('unhandledRejection', (error: unknown): void => {
  if (waitForTelemetryCancellation(error)) return;
  const pending = prepareTelemetryExit(1, 'failed', error);
  if (pending) void pending.then((): never => renderUnhandledError(error));
  else renderUnhandledError(error);
});

const require = createRequire(import.meta.url);
const { version }: { version: string } = require('../package.json');

// Teams brand purple (#7B83EB) via truecolor escape
function teamsColor(text: string): string {
  if (!process.stdout.isTTY) return text;
  return `\x1b[38;2;123;131;235m${text}\x1b[39m`;
}

program
  .name('teams')
  .description('Teams Developer CLI for managing Microsoft Teams apps')
  .addHelpText('beforeAll', `${pc.bold(teamsColor('Teams Developer CLI'))}\n`)
  .version(version)
  .option('-v, --verbose', '[OPTIONAL] Enable verbose logging')
  .option('-y, --yes', '[OPTIONAL] Auto-confirm prompts (for CI/agent use)')
  .option('--disable-auto-update', '[OPTIONAL] Disable automatic update checks')
  .helpOption('-h, --help', 'Display help (use with --json for structured output)')
  .addHelpText('after', () => {
    const status = isInteractive() ? pc.green('on') : pc.yellow('off');
    return `\nInteractive mode: ${status}\n  Set ${pc.cyan('TEAMS_NO_INTERACTIVE=1')} to disable, unset to enable.`;
  })
  .hook('preAction', async (thisCommand, actionCommand) => {
    const opts = thisCommand.optsWithGlobals<RootOptions>();
    if (opts.verbose) {
      setVerbose(true);
    }
    if (opts.yes) {
      setAutoConfirm(true);
    }
    versionEligible = actionCommand.name() !== 'self-update';
    await telemetry?.beforeAction(actionCommand);
    if (
      !opts.disableAutoUpdate &&
      !actionCommand.optsWithGlobals<RootOptions>().json &&
      actionCommand.name() !== 'self-update' &&
      // status reports the version itself
      actionCommand.name() !== 'status'
    ) {
      await checkForUpdates();
    }
  });

program.addCommand(loginCommand);
program.addCommand(logoutCommand);
program.addCommand(statusCommand);
program.addCommand(feedbackCommand);
program.addCommand(appCommand);
program.addCommand(agentCommand);
program.addCommand(selfUpdateCommand);
program.addCommand(configCommand);
program.addCommand(projectCommand);

// Redirect `teams new` → `teams project new`
const newRedirect = new Command('new')
  .description('Create a new project (see: teams project new)')
  .argument('[args...]')
  .allowUnknownOption()
  .action(() => {
    logger.info(`Did you mean ${pc.cyan('teams project new')}?`);
    logger.info(`Run ${pc.cyan('teams project new --help')} for usage.`);
  });
program.addCommand(newRedirect);

async function main(): Promise<void> {
  telemetry = await createCommandTelemetry({
    version,
    start: entered,
    workflowEnabled: WORKFLOW_COLLECTION_APPROVED,
  });
  telemetry.bind(program);
  try {
    if (!handleJsonHelp(program, version)) await program.parseAsync();
    await telemetry.finalize('succeeded');
    if (telemetry.timedOut) process.exit(process.exitCode ?? 0);
  } catch (error) {
    const cancelled = waitForTelemetryCancellation(error);
    if (cancelled) {
      await cancelled;
      return;
    }
    if (error instanceof CommanderError) {
      await telemetry.beforeExit(
        error.exitCode,
        error.exitCode === 0 ? 'succeeded' : 'failed',
        error
      );
      process.exit(error.exitCode);
    }
    await telemetry.beforeExit(1, 'failed', error);
    renderUnhandledError(error);
  }
}

void main();
