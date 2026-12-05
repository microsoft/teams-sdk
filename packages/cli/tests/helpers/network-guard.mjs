import net from 'node:net';
import tls from 'node:tls';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const localHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
let violations = 0;

export function networkViolationCount() {
  return violations;
}

function assertLocal(host) {
  if (typeof host === 'string' && localHosts.has(host.toLowerCase())) return;
  violations++;
  if (process.env.CLI_TEST_NETWORK_GUARD_LOG) {
    appendFileSync(process.env.CLI_TEST_NETWORK_GUARD_LOG, '{"blocked":true}\n');
  }
  const error = new Error('External networking is forbidden in CLI tests.');
  error.code = 'CLI_TEST_NETWORK_BLOCKED';
  throw error;
}

function hostFromArgs(args) {
  if (Array.isArray(args[0])) return hostFromArgs(args[0]);
  const options = args[0];
  if (options && typeof options === 'object')
    return options.host ?? options.hostname ?? 'localhost';
  if (
    (typeof options === 'number' || (typeof options === 'string' && /^\d+$/.test(options))) &&
    typeof args[1] === 'string'
  )
    return args[1];
  return 'localhost';
}

net.Socket.prototype.connect = new Proxy(net.Socket.prototype.connect, {
  apply(target, receiver, args) {
    assertLocal(hostFromArgs(args));
    return Reflect.apply(target, receiver, args);
  },
});

tls.connect = new Proxy(tls.connect, {
  apply(target, receiver, args) {
    assertLocal(hostFromArgs(args));
    return Reflect.apply(target, receiver, args);
  },
});

if (globalThis.fetch) {
  globalThis.fetch = new Proxy(globalThis.fetch, {
    apply(target, receiver, args) {
      const input = args[0];
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (url.protocol === 'http:' || url.protocol === 'https:') assertLocal(url.hostname);
      return Reflect.apply(target, receiver, args);
    },
  });
}

syncBuiltinESMExports();
