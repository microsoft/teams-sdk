import { afterAll, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { networkViolationCount } from './network-guard.mjs';

const previousOptions = process.env.NODE_OPTIONS;
const previousLog = process.env.CLI_TEST_NETWORK_GUARD_LOG;
const providedLog = previousLog ?? process.env.TELEMETRY_TEST_GUARD_LOG;
let directory: string | undefined;
let log: string;
if (providedLog) log = providedLog;
else {
  directory = mkdtempSync(join(tmpdir(), 'teams-cli-network-'));
  log = join(directory, 'violations.jsonl');
  writeFileSync(log, '');
}
process.env.CLI_TEST_NETWORK_GUARD_LOG = log;
const guard = pathToFileURL(join(import.meta.dirname, 'network-guard.mjs')).href;
process.env.NODE_OPTIONS = `${previousOptions ?? ''} --import=${guard}`;

afterEach((): void => {
  if (networkViolationCount() !== 0 || readFileSync(log, 'utf8').trim()) {
    throw new Error('CLI tests attempted external networking, including a descendant process.');
  }
});

afterAll((): void => {
  if (previousOptions === undefined) delete process.env.NODE_OPTIONS;
  else process.env.NODE_OPTIONS = previousOptions;
  if (previousLog === undefined) delete process.env.CLI_TEST_NETWORK_GUARD_LOG;
  else process.env.CLI_TEST_NETWORK_GUARD_LOG = previousLog;
  if (directory) rmSync(directory, { recursive: true, force: true });
});
