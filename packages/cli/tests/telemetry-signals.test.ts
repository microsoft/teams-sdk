import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { WireEvent } from './helpers/telemetry-collector.js';

const dist = join(import.meta.dirname, '..', 'dist');
const controller = pathToFileURL(join(dist, 'telemetry', 'controller.js')).href;
const spinner = pathToFileURL(join(dist, 'utils', 'spinner.js')).href;
const lifecycle = pathToFileURL(join(dist, 'telemetry', 'lifecycle.js')).href;
const context = pathToFileURL(join(dist, 'telemetry', 'context.js')).href;
const httpHelper = pathToFileURL(join(dist, 'utils', 'http.js')).href;
const azHelper = pathToFileURL(join(dist, 'utils', 'az.js')).href;

function events(stderr: string): WireEvent[] {
  return stderr
    .split(/\r?\n/)
    .filter((line: string) => line.startsWith('{"name":"TeamsSDKCLI"'))
    .map((line: string): WireEvent => JSON.parse(line));
}

describe('owned CLI signal finalization', () => {
  it('removes only its own signal listeners when the command finishes', () => {
    const script = `
      import { Command } from 'commander';
      import { createCommandTelemetry } from ${JSON.stringify(controller)};
      const external = () => {};
      process.on('SIGINT', external);
      process.on('SIGTERM', external);
      const before = ['SIGINT','SIGTERM'].map(signal => process.listenerCount(signal));
      const owner = await createCommandTelemetry({
        version: '3.0.0', env: { TEAMS_CLI_TELEMETRY_DEBUG: '1' }
      });
      await owner.beforeAction(new Command('work'));
      const during = ['SIGINT','SIGTERM'].map(signal => process.listenerCount(signal));
      await owner.finalize('succeeded');
      const after = ['SIGINT','SIGTERM'].map(signal => process.listenerCount(signal));
      process.stdout.write(JSON.stringify({before,during,after,
        externalPresent: process.listeners('SIGINT').includes(external)}));
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: join(import.meta.dirname, '..'),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
    });
    expect(result.status).toBe(0);
    const output: {
      before: number[];
      during: number[];
      after: number[];
      externalPresent: boolean;
    } = JSON.parse(result.stdout);
    expect(output.during).toEqual(output.before.map((count: number): number => count + 1));
    expect(output.after).toEqual(output.before);
    expect(output.externalPresent).toBe(true);
  });

  it.runIf(process.platform === 'win32')(
    'preserves the Windows console-interrupt status without a spinner',
    () => {
      const script = `
      import { Command } from 'commander';
      import { createCommandTelemetry } from ${JSON.stringify(controller)};
      const owner = await createCommandTelemetry({
        version: '3.0.0', env: { TEAMS_CLI_TELEMETRY_DEBUG: '1' }
      });
      await owner.beforeAction(new Command('work'));
      setImmediate(() => process.emit('SIGINT', 'SIGINT'));
      setTimeout(() => process.exit(99), 100);
    `;
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: join(import.meta.dirname, '..'),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 6000,
      });
      expect(result.status).toBe(0xc000013a);
      expect(events(result.stderr).map((row: WireEvent) => row.data?.result)).toEqual([
        'started',
        'cancelled',
      ]);
    }
  );

  it.runIf(process.platform !== 'win32').each(['SIGINT', 'SIGTERM'] as const)(
    'flushes cancellation and re-raises the actual %s without a spinner',
    async (signal: 'SIGINT' | 'SIGTERM') => {
      const script = `
        import { Command } from 'commander';
        import { createCommandTelemetry } from ${JSON.stringify(controller)};
        const owner = await createCommandTelemetry({
          version: '3.0.0', env: { TEAMS_CLI_TELEMETRY_DEBUG: '1' }
        });
        await owner.beforeAction(new Command('work'));
        process.stdout.write('READY\\n');
        setInterval(() => {}, 100);
      `;
      const child = spawn(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: join(import.meta.dirname, '..'),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (chunk: Buffer): void => {
        stderr += chunk.toString();
      });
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
      expect(events(stderr).map((row: WireEvent) => row.data?.result)).toEqual([
        'started',
        'cancelled',
      ]);
    }
  );

  it.each([
    { signal: 'SIGINT', status: 130 },
    { signal: 'SIGTERM', status: 143 },
  ])(
    'defers the existing spinner $signal exit ($status) until cancellation is flushed once',
    ({ signal, status }) => {
      const script = `
      import { Command } from 'commander';
      import { createCommandTelemetry } from ${JSON.stringify(controller)};
      import { createSilentSpinner } from ${JSON.stringify(spinner)};
      const owner = await createCommandTelemetry({
        version: '3.0.0',
        env: { TEAMS_CLI_TELEMETRY_DEBUG: '1' }
      });
      await owner.beforeAction(new Command('work'));
      createSilentSpinner('Fixture', true).start();
      setImmediate(() => process.emit(${JSON.stringify(signal)}, ${JSON.stringify(signal)}));
      setInterval(() => {}, 100);
    `;
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        cwd: join(import.meta.dirname, '..'),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 6000,
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(status);
      expect(result.stdout).toBe('');
      const rows = events(result.stderr);
      expect(rows.map((row: WireEvent) => row.data?.result)).toEqual(['started', 'cancelled']);
      expect(rows[1].data?.durationMs).toEqual(expect.any(Number));
    }
  );

  it('keeps an explicit prompt-cancellation exit zero even if a signal arrives during finalization', () => {
    const script = `
      import { Command } from 'commander';
      import { createCommandTelemetry } from ${JSON.stringify(controller)};
      import { exitWithTelemetry } from ${JSON.stringify(lifecycle)};
      const owner = await createCommandTelemetry({
        version: '3.0.0', env: { TEAMS_CLI_TELEMETRY_DEBUG: '1' }
      });
      await owner.beforeAction(new Command('work'));
      const pending = exitWithTelemetry(0, 'cancelled');
      process.emit('SIGINT', 'SIGINT');
      await pending;
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: join(import.meta.dirname, '..'),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(events(result.stderr).map((row: WireEvent) => row.data?.result)).toEqual([
      'started',
      'cancelled',
    ]);
  });

  it('aborts pending product requests and blocks later mutations during the bounded signal flush', () => {
    const script = `
      import { Command } from 'commander';
      import { createServer } from 'node:http';
      import childProcess from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      import { promisify } from 'node:util';
      import { createCommandTelemetry } from ${JSON.stringify(controller)};
      import { createSilentSpinner } from ${JSON.stringify(spinner)};
      import { getTelemetry } from ${JSON.stringify(context)};
      import { apiFetch } from ${JSON.stringify(httpHelper)};
      let azureCalls = 0, azureAborted = false;
      const fakeExec = () => { throw new Error('Unexpected direct execution'); };
      fakeExec[promisify.custom] = async (_command, args, options) => {
        azureCalls++;
        if (args.includes('show')) return new Promise((_resolve, reject) => {
          options.signal?.addEventListener('abort', () => {
            azureAborted = true;
            reject(options.signal.reason);
          }, { once: true });
        });
        return { stdout: '{}', stderr: '' };
      };
      childProcess.execFile = fakeExec;
      syncBuiltinESMExports();
      const { runAz } = await import(${JSON.stringify(azHelper)});
      let mutations = 0, aborted = false, blocked = false;
      const server = createServer((request, response) => {
        if (request.url === '/first') {
          process.emit('SIGINT', 'SIGINT');
          setTimeout(() => response.end('{}'), 10);
        } else { mutations++; response.end('{}'); }
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      const endpoint = 'http://127.0.0.1:' + server.address().port;
      const owner = await createCommandTelemetry({
        version: '3.0.0', env: { TEAMS_CLI_TELEMETRY_DEBUG: '1' }
      });
      await owner.beforeAction(new Command('work'));
      getTelemetry().onFinalize(async () => {
        await new Promise(resolve => setTimeout(resolve, 200));
        process.stdout.write(JSON.stringify({ mutations, aborted, blocked, azureCalls, azureAborted }));
      });
      createSilentSpinner('Fixture', true).start();
      void runAz(['account', 'show']).catch(() => {});
      try { await apiFetch(endpoint + '/first'); } catch (error) { aborted = error.name === 'AbortError'; }
      try { await apiFetch(endpoint + '/mutation', { method: 'POST' }); } catch (error) { blocked = error.name === 'AbortError'; }
      try { await runAz(['resource', 'create']); } catch {}
      await new Promise(() => {});
    `;
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
      cwd: join(import.meta.dirname, '..'),
      encoding: 'utf8',
      windowsHide: true,
      timeout: 6000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(130);
    const output: {
      mutations: number;
      aborted: boolean;
      blocked: boolean;
      azureCalls: number;
      azureAborted: boolean;
    } = JSON.parse(result.stdout);
    expect(output).toEqual({
      mutations: 0,
      aborted: true,
      blocked: true,
      azureCalls: 1,
      azureAborted: true,
    });
  });
});
