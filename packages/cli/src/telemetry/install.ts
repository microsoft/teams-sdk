import { openInBrowser } from '../utils/browser.js';
import { errorCategory, type TelemetryFields } from './contract.js';
import { getTelemetry } from './context.js';

export async function openInstallLink(url: string): Promise<void> {
  try {
    await openInBrowser(url);
  } catch (error) {
    await observeInstall({
      result: 'failed',
      errorCode: errorCategory(error),
    });
    throw error;
  }
  await observeInstall({ result: 'succeeded' });
}

async function observeInstall(fields: TelemetryFields): Promise<void> {
  try {
    await getTelemetry().track('app.install_link_open', fields);
  } catch {
    /* Observation must not replace the browser result. */
  }
}
