import { Command } from 'commander';
import type { AccountInfo } from '@azure/msal-node';
import { login, getAccount } from '../../auth/index.js';
import { logger } from '../../utils/logger.js';
import { isInteractive, isLocalSession } from '../../utils/interactive.js';
import { wrapAction } from '../../utils/errors.js';
import { checkAndDisplayEnvironment } from '../../utils/environment.js';
import { createSilentSpinner } from '../../utils/spinner.js';
import { observeTelemetryAccount } from '../../telemetry/context.js';
import { withOperation } from '../../telemetry/operations.js';

interface LoginCommandOptions {
  deviceCode?: boolean;
}

export const loginCommand = new Command('login')
  .description('Log in to Microsoft 365')
  .option('--device-code', '[OPTIONAL] Use device code flow instead of opening a browser')
  .action(
    wrapAction(async (options: LoginCommandOptions) => {
      await withOperation('auth.login', {}, async (operation) => {
        const existingAccount = await getAccount();

        if (existingAccount) {
          logger.info(`Already logged in as ${existingAccount.username}`);
          logger.info('Run "teams logout" first to switch accounts.');
          await observeTelemetryAccount({
            localAccountId: existingAccount.localAccountId,
            tenantId: existingAccount.tenantId,
          });
          operation.setFields({ source: 'cached' });
          await operation.finish('succeeded').catch(() => {});
          return;
        }

        const forceDeviceCode = options.deviceCode;
        const useBrowser = !forceDeviceCode && isInteractive() && isLocalSession();

        let account: AccountInfo;
        if (useBrowser) {
          const spinner = createSilentSpinner('Opening browser for login...').start();
          try {
            account = await login();
            spinner.success({ text: `Logged in as ${account.username}` });
          } catch (error) {
            spinner.error({ text: 'Login failed' });
            throw error;
          }
        } else {
          // No spinner for device code — MSAL prints the code/URL to stdout
          account = await login({ forceDeviceCode });
          logger.info(`Logged in as ${account.username}`);
        }

        await observeTelemetryAccount({
          localAccountId: account.localAccountId,
          tenantId: account.tenantId,
        });
        operation.setFields({ source: 'new' });
        await operation.finish('succeeded').catch(() => {});
        await checkAndDisplayEnvironment(account);
      });
    })
  );
