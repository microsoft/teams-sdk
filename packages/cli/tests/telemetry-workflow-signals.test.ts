import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { OperationMarker } from '../src/telemetry/operations.js';
import type { WireEvent } from './helpers/telemetry-collector.js';

const cli = join(import.meta.dirname, '..');
const url = (...file: string[]): string => pathToFileURL(join(cli, 'dist', ...file)).href;

function script(marker: OperationMarker, signal: string | undefined, spinner: boolean): string {
  return `
    import { Command } from 'commander';
    import { createCommandTelemetry } from ${JSON.stringify(url('telemetry', 'controller.js'))};
    import { withOperation } from ${JSON.stringify(url('telemetry', 'operations.js'))};
    import { createSilentSpinner } from ${JSON.stringify(url('utils', 'spinner.js'))};
    const owner = await createCommandTelemetry({
      version: '3.0.0', env: { TEAMS_CLI_TELEMETRY_DEBUG: '1' }
    });
    await owner.beforeAction(new Command('fixture'));
    await withOperation(${JSON.stringify(marker)}, {}, async () => {
      ${spinner ? "createSilentSpinner('Fixture', true).start();" : ''}
      process.stdout.write('READY\\n');
      ${signal ? `setImmediate(() => process.emit(${JSON.stringify(signal)}, ${JSON.stringify(signal)}));` : ''}
      setInterval(() => {}, 100);
      await new Promise(() => {});
    });
  `;
}

function assertCancelled(stderr: string, marker: OperationMarker): void {
  const rows: WireEvent[] = stderr
    .split(/\r?\n/)
    .filter((line: string): boolean => line.startsWith('{"name":"TeamsSDKCLI"'))
    .map((line: string): WireEvent => JSON.parse(line));
  const operations = rows.filter((row: WireEvent): boolean => row.data?.telemetryMarker === marker);
  expect(operations.map((row: WireEvent) => row.data?.result)).toEqual(['started', 'cancelled']);
  expect(operations[1].data?.correlationId).toBe(operations[0].data?.correlationId);
  expect(operations[1].data?.durationMs).toEqual(expect.any(Number));
  expect(operations[1].data?.errorCode).toBeUndefined();
  expect(
    rows
      .filter((row: WireEvent) => row.data?.telemetryMarker === 'cli.first_use')
      .map((row: WireEvent) => row.data?.result)
  ).toEqual(['started', 'cancelled']);
}

describe('workflow operation signal ownership', () => {
  it.each<OperationMarker>(['project.create', 'auth.login', 'app.register', 'app.configure'])(
    'finishes an open %s once before preserving the spinner SIGINT exit',
    (marker: OperationMarker) => {
      const result = spawnSync(
        process.execPath,
        ['--input-type=module', '--eval', script(marker, 'SIGINT', true)],
        { cwd: cli, encoding: 'utf8', timeout: 6000, windowsHide: true }
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(130);
      expect(result.stdout).toBe('READY\n');
      assertCancelled(result.stderr, marker);
    }
  );

  it('preserves the spinner SIGTERM exit after finishing registration', () => {
    const result = spawnSync(
      process.execPath,
      ['--input-type=module', '--eval', script('app.register', 'SIGTERM', true)],
      { cwd: cli, encoding: 'utf8', timeout: 6000, windowsHide: true }
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(143);
    assertCancelled(result.stderr, 'app.register');
  });

  it.runIf(process.platform === 'win32')(
    'preserves the Windows no-spinner console interrupt status with an open operation',
    () => {
      const result = spawnSync(
        process.execPath,
        ['--input-type=module', '--eval', script('project.create', 'SIGINT', false)],
        { cwd: cli, encoding: 'utf8', timeout: 6000, windowsHide: true }
      );
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0xc000013a);
      assertCancelled(result.stderr, 'project.create');
    }
  );

  it.runIf(process.platform !== 'win32').each(['SIGINT', 'SIGTERM'] as const)(
    're-raises the actual %s after finishing an open operation',
    async (signal: 'SIGINT' | 'SIGTERM') => {
      const child = spawn(
        process.execPath,
        ['--input-type=module', '--eval', script('project.create', undefined, false)],
        { cwd: cli, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer): void => {
        stderr += chunk.toString();
      });
      try {
        await new Promise<void>((resolve, reject): void => {
          child.once('error', reject);
          child.stdout.once('data', (): void => {
            resolve();
          });
        });
        const closed = new Promise<NodeJS.Signals | null>((resolve): void => {
          child.once('close', (_status: number | null, received: NodeJS.Signals | null): void => {
            resolve(received);
          });
        });
        child.kill(signal);
        expect(await closed).toBe(signal);
        assertCancelled(stderr, 'project.create');
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }
    }
  );
});
