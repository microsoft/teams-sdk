import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSender,
  createTelemetryClient,
  NO_RETRY_STATUS,
  EVENT_NAME,
  type NativeSender,
  type SdkClient,
} from '../src/telemetry/sender.js';
import { startCollector, type StubCollector } from './helpers/telemetry-collector.js';

const TEST_KEY = '00000000000000000000000000000000-00000000-0000-0000-0000-000000000000-0000';
const require = createRequire(import.meta.url);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface PackageInfo {
  version: string;
}

interface ChildLine {
  start?: number;
  shutdownStart?: number;
}

interface ChildResult {
  code: number | null;
  exitAt: number;
  lines: ChildLine[];
}

function packageInfo(name: string): PackageInfo {
  return JSON.parse(readFileSync(require.resolve(`${name}/package.json`), 'utf8')) as PackageInfo;
}

function coreCopies(): string[] {
  const core = require.resolve('@microsoft/applicationinsights-core-js/package.json');
  const nodeModules = dirname(dirname(dirname(core)));
  const found = [core];
  for (const scope of ['@microsoft', '@nevware21']) {
    let names: string[] = [];
    try {
      names = readdirSync(join(nodeModules, scope));
    } catch {
      /* Optional scope. */
    }
    for (const name of names) {
      const nested = join(
        nodeModules,
        scope,
        name,
        'node_modules',
        '@microsoft',
        'applicationinsights-core-js',
        'package.json'
      );
      try {
        readFileSync(nested);
        found.push(nested);
      } catch {
        /* Hoisted dependency. */
      }
    }
  }
  return found;
}

function post(
  sender: NativeSender,
  url: string,
  timeout?: number
): Promise<{ status: number; ms: number }> {
  return new Promise((resolve): void => {
    const start = Date.now();
    sender.override.sendPOST(
      { urlString: url, data: '{"name":"probe"}', headers: {}, ...(timeout ? { timeout } : {}) },
      (status: number): void => resolve({ status, ms: Date.now() - start }),
      false
    );
  });
}

function runChild(mode: 'send' | 'sdk', url: string): Promise<ChildResult> {
  return new Promise((resolve, reject): void => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('./helpers/telemetry-sender-child.mjs', import.meta.url)), mode, url],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer): void => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer): void => {
      errors += chunk.toString();
    });
    child.once('error', reject);
    const timeout = setTimeout((): void => {
      child.kill();
      reject(new Error('Sender subprocess did not exit within its bounded test window.'));
    }, 10000);
    child.once('close', (code: number | null): void => {
      clearTimeout(timeout);
      if (errors) reject(new Error(errors));
      else
        resolve({
          code,
          exitAt: Date.now(),
          lines: output
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((line: string) => JSON.parse(line) as ChildLine),
        });
    });
  });
}

let collector: StubCollector;
beforeAll(async (): Promise<void> => {
  collector = await startCollector(
    'ok',
    process.env.TELEMETRY_TEST_CAPTURE_DIR
      ? join(process.env.TELEMETRY_TEST_CAPTURE_DIR, `sender-node-${process.version}.jsonl`)
      : undefined
  );
});
afterAll(async (): Promise<void> => {
  await collector.close();
});

describe('ported sender controls: native transport', () => {
  it('passes through 200 once and closes the connection', async () => {
    collector.reset('ok', 'A1 200');
    expect((await post(createSender(), collector.url)).status).toBe(200);
    expect(collector.state.requests).toHaveLength(1);
    await sleep(50);
    expect(collector.openSockets()).toBe(0);
  });

  it('cancels a stall at one second and reports a non-retriable status', async () => {
    collector.reset('stall', 'A2 stall');
    const result = await post(createSender({ timeoutMs: 1000 }), collector.url);
    expect(result.status).toBe(NO_RETRY_STATUS);
    expect(result.ms).toBeGreaterThanOrEqual(950);
    expect(result.ms).toBeLessThan(1250);
    expect(collector.state.requests).toHaveLength(1);
  });

  it('honors a shorter payload timeout', async () => {
    collector.reset('stall', 'A3 payload.timeout');
    const result = await post(createSender({ timeoutMs: 1000 }), collector.url, 300);
    expect(result.ms).toBeGreaterThanOrEqual(250);
    expect(result.ms).toBeLessThan(550);
  });

  it('reports a dropped connection once without retry', async () => {
    collector.reset('drop', 'A4 drop');
    expect((await post(createSender(), collector.url)).status).toBe(NO_RETRY_STATUS);
    expect(collector.state.requests).toHaveLength(1);
  });

  it('maps 503 while preserving the explicit SDK retry-control case', async () => {
    collector.reset('503', 'A5 503');
    expect((await post(createSender(), collector.url)).status).toBe(NO_RETRY_STATUS);
    expect((await post(createSender({ mapFailures: false }), collector.url)).status).toBe(503);
  });

  it('drain cancels every outstanding request at its earlier deadline', async () => {
    collector.reset('stall', 'A6 drain');
    const sender = createSender({ timeoutMs: 5000 });
    sender.override.sendPOST(
      { urlString: collector.url, data: 'x', headers: {} },
      (): void => {},
      true
    );
    const start = Date.now();
    await sender.drain(start + 400);
    expect(Date.now() - start).toBeLessThan(600);
    await sleep(20);
    expect(sender.inFlight).toBe(0);
  });

  it('exits promptly with a stalled native request', async () => {
    collector.reset('stall', 'A7 child exit');
    const result = await runChild('send', collector.url);
    expect(result.code).toBe(0);
    expect(result.exitAt - (result.lines[0].start ?? 0)).toBeLessThan(1400);
  });
});

describe('ported sender controls: real pinned SDK', () => {
  const client = (sender: NativeSender): Promise<SdkClient> =>
    createTelemetryClient({
      endpointUrl: collector.url,
      instrumentationKey: TEST_KEY,
      sender,
    });

  it('uses AppInsightsExtCore with one installed copy of the exact pinned core', async () => {
    collector.reset('ok', 'B0 core check');
    const sdk = await client(createSender());
    expect(sdk.coreName).toMatch(/applicationinsights-core-js \(AppInsightsExtCore\)/);
    expect(coreCopies()).toHaveLength(1);
    expect(packageInfo('@microsoft/applicationinsights-core-js').version).toBe('3.4.6');
    expect(packageInfo('@microsoft/1ds-post-js').version).toBe('4.4.6');
    await sdk.shutdown(200);
  });

  it('sends the sample first-use pair in one request with every required field', async () => {
    collector.reset('ok', 'B1 sample first-use pair');
    const sdk = await client(createSender());
    const common = {
      telemetryMarker: 'cli.first_use' as const,
      correlationId: randomUUID(),
      invocationId: randomUUID(),
      installationId: randomUUID(),
      cliVersion: '0.0.0-test',
      os: process.platform,
      nodeVersion: process.version,
      Environment: 'int' as const,
      'AppInfo.Host': 'cli' as const,
    };
    sdk.track({ ...common, result: 'started', sequence: 1 }, new Date(Date.now() - 1500));
    sdk.track({ ...common, result: 'succeeded', durationMs: 1500, sequence: 2 });
    await sdk.shutdown(1000);
    expect(collector.state.requests).toHaveLength(1);
    expect(collector.state.events).toHaveLength(2);
    expect(collector.state.events[0].data?.['AppInfo.Host']).toBe('cli');
    for (const recorded of collector.state.events) {
      expect(recorded.name).toBe(EVENT_NAME);
      for (const key of [
        'telemetryMarker',
        'result',
        'correlationId',
        'invocationId',
        'installationId',
        'cliVersion',
        'os',
        'nodeVersion',
        'Environment',
        'sequence',
      ]) {
        expect(recorded.data).toHaveProperty(key);
      }
    }
  });

  it('keeps recorded UTC time and numeric duration types in one named batch', async () => {
    collector.reset('ok', 'B2 time and types');
    const sdk = await client(createSender());
    const weekAgo = new Date(Date.now() - 7 * 86400000);
    sdk.track({ telemetryMarker: 'cli.first_use', result: 'started' }, weekAgo);
    sdk.track({ telemetryMarker: 'cli.first_use', result: 'succeeded', durationMs: 1234 });
    await sdk.shutdown(1000);
    expect(collector.state.requests).toHaveLength(1);
    expect(collector.state.events).toHaveLength(2);
    expect(collector.state.events.every((recorded) => recorded.name === EVENT_NAME)).toBe(true);
    expect(
      collector.state.events.find((recorded) => recorded.data?.result === 'started')?.time
    ).toBe(weekAgo.toISOString());
    expect(
      typeof collector.state.events.find((recorded) => recorded.data?.result === 'succeeded')?.data
        ?.durationMs
    ).toBe('number');
  });

  it('control: the SDK resends a failed batched request once when given real failure statuses', async () => {
    collector.reset('503', 'B3 control resend');
    const sdk = await client(createSender({ mapFailures: false }));
    sdk.track({ telemetryMarker: 'cli.first_use', result: 'started' });
    sdk.flushBatched();
    await sleep(5000);
    await sdk.shutdown(200);
    expect(collector.state.requests).toHaveLength(2);
  });

  it('never resends a batched failure reported as non-retriable', async () => {
    collector.reset('503', 'B4 fix 1');
    const sdk = await client(createSender());
    sdk.track({ telemetryMarker: 'cli.first_use', result: 'started' });
    sdk.flushBatched();
    await sleep(5000);
    await sdk.shutdown(200);
    expect(collector.state.requests).toHaveLength(1);
  });

  it('synchronous flush sends once even when the SDK sees 503', async () => {
    collector.reset('503', 'B5 fix 2');
    const sdk = await client(createSender({ mapFailures: false }));
    sdk.track({ telemetryMarker: 'cli.first_use', result: 'started' });
    sdk.flushSync();
    await sleep(5000);
    await sdk.shutdown(200);
    expect(collector.state.requests).toHaveLength(1);
  });

  it('stalled SDK shutdown is bounded to one second with one request and no resend', async () => {
    collector.reset('stall', 'B6 stall');
    const sdk = await client(createSender());
    sdk.track({ telemetryMarker: 'cli.first_use', result: 'started' });
    const start = Date.now();
    await sdk.shutdown(1000);
    expect(Date.now() - start).toBeLessThan(1200);
    await sleep(4000);
    expect(collector.state.requests).toHaveLength(1);
  });

  it('a dropped SDK request is not resent', async () => {
    collector.reset('drop', 'B7 drop');
    const sdk = await client(createSender());
    sdk.track({ telemetryMarker: 'cli.first_use', result: 'started' });
    await sdk.shutdown(1000);
    await sleep(4000);
    expect(collector.state.requests).toHaveLength(1);
  });

  it('exits promptly with the SDK loaded and a stalled collector', async () => {
    collector.reset('stall', 'B8 child exit');
    const result = await runChild('sdk', collector.url);
    expect(result.code).toBe(0);
    expect(result.exitAt - (result.lines[0].shutdownStart ?? 0)).toBeLessThan(1400);
    expect(collector.state.requests).toHaveLength(1);
  });
});
