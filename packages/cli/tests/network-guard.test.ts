import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { startCollector } from './helpers/telemetry-collector.js';

const directories: string[] = [];
const guardUrl = pathToFileURL(join(import.meta.dirname, 'helpers', 'network-guard.mjs')).href;

afterEach(async (): Promise<void> => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory: string) => rm(directory, { recursive: true, force: true }))
  );
});

describe('offline CLI test network boundary', () => {
  it.each(['net', 'tls', 'fetch'] as const)(
    'blocks %s before a connection and records a bounded violation without the destination',
    async (mechanism): Promise<void> => {
      const directory = await mkdtemp(join(tmpdir(), 'teams-network-guard-'));
      directories.push(directory);
      const log = join(directory, 'violations.jsonl');
      const script = `
        import net from 'node:net';
        import tls from 'node:tls';
        let blocked = false;
        try {
          if (${JSON.stringify(mechanism)} === 'net') new net.Socket().connect({ host: 'example.invalid', port: 443 });
          else if (${JSON.stringify(mechanism)} === 'tls') tls.connect({ host: 'example.invalid', port: 443 });
          else await fetch('https://example.invalid/');
        } catch (error) { blocked = error.code === 'CLI_TEST_NETWORK_BLOCKED'; }
        process.stdout.write(JSON.stringify({ blocked }));
      `;
      const result = spawnSync(process.execPath, ['--input-type=module', '--eval', script], {
        encoding: 'utf8',
        timeout: 10000,
        windowsHide: true,
        env: {
          ...process.env,
          NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${guardUrl}`,
          CLI_TEST_NETWORK_GUARD_LOG: log,
        },
      });
      expect(result.error).toBeUndefined();
      expect(result.status).toBe(0);
      expect(result.stderr).toBe('');
      const output: { blocked: boolean } = JSON.parse(result.stdout);
      expect(output.blocked).toBe(true);
      expect(await readFile(log, 'utf8')).toBe('{"blocked":true}\n');
    }
  );

  it('inherits into a grandchild while allowing a real localhost request', async (): Promise<void> => {
    const directory = await mkdtemp(join(tmpdir(), 'teams-network-guard-'));
    directories.push(directory);
    const log = join(directory, 'violations.jsonl');
    const collector = await startCollector();
    try {
      const script = `
        import { spawnSync } from 'node:child_process';
        const child = spawnSync(process.execPath, ['--input-type=module', '--eval',
          "import http from 'node:http'; let blocked = false; try { await fetch('https://example.invalid/'); } catch (error) { blocked = error.code === 'CLI_TEST_NETWORK_BLOCKED'; } await new Promise((resolve, reject) => { http.get(" + ${JSON.stringify(JSON.stringify(collector.url))} + ", response => { response.resume(); response.on('end', resolve); }).on('error', reject); }); process.stdout.write(JSON.stringify({ blocked }));"
        ], { encoding: 'utf8', timeout: 10000, windowsHide: true });
        process.stdout.write(JSON.stringify({ status: child.status, stderr: child.stderr, output: child.stdout }));
      `;
      // Keep the collector's event loop free while the descendant makes the positive request.
      const { execFile } = await import('node:child_process');
      const result = await new Promise<{ stdout: string; stderr: string }>(
        (resolve, reject): void => {
          execFile(
            process.execPath,
            ['--input-type=module', '--eval', script],
            {
              timeout: 15000,
              windowsHide: true,
              env: {
                ...process.env,
                NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${guardUrl}`,
                CLI_TEST_NETWORK_GUARD_LOG: log,
              },
            },
            (error, stdout, stderr): void => {
              if (error) reject(error);
              else resolve({ stdout, stderr });
            }
          );
        }
      );
      expect(result.stderr).toBe('');
      const parent: { status: number; stderr: string; output: string } = JSON.parse(result.stdout);
      expect(parent.status).toBe(0);
      expect(parent.stderr).toBe('');
      const child: { blocked: boolean } = JSON.parse(parent.output);
      expect(child.blocked).toBe(true);
      expect(collector.state.requests).toHaveLength(1);
      expect(await readFile(log, 'utf8')).toBe('{"blocked":true}\n');
    } finally {
      await collector.close();
    }
  });
});
