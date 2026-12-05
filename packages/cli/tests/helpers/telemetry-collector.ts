import http, { type IncomingHttpHeaders } from 'node:http';
import type { Socket } from 'node:net';
import { gunzipSync } from 'node:zlib';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { EventData } from '../../src/telemetry/contract.js';

export type CollectorMode = 'ok' | '204' | '206' | '503' | 'drop' | 'stall' | 'slow';

export interface WireEvent {
  name: string;
  time?: string;
  ver?: string;
  iKey?: string;
  ext?: {
    sdk?: { ver?: string };
    web?: { consentDetails?: string };
    user?: { localId?: string };
    metadata?: { f?: { durationMs?: { t: number }; sequence?: { t: number } } };
  };
  data?: Partial<EventData> & { baseData?: { properties?: { version?: string } } };
}

export interface CapturedRequest {
  label: string;
  mode: CollectorMode;
  receivedAt: string;
  method: string | undefined;
  url: string | undefined;
  headers: IncomingHttpHeaders;
  bodyBytes: number;
  body: string;
  events: WireEvent[];
  unparsed?: string[];
}

export interface StubCollector {
  url: string;
  state: {
    mode: CollectorMode;
    label: string;
    requests: CapturedRequest[];
    events: WireEvent[];
  };
  openSockets(): number;
  reset(mode: CollectorMode, label?: string): void;
  close(): Promise<void>;
}

export async function startCollector(
  mode: CollectorMode = 'ok',
  captureFile?: string
): Promise<StubCollector> {
  const state: StubCollector['state'] = { mode, label: '', requests: [], events: [] };
  if (captureFile) {
    mkdirSync(dirname(captureFile), { recursive: true });
    writeFileSync(captureFile, '');
  }
  const sockets = new Set<Socket>();
  const server = http.createServer((request, response): void => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer): void => {
      chunks.push(chunk);
    });
    request.on('end', (): void => {
      let buffer = Buffer.concat(chunks);
      if (/gzip/i.test(request.headers['content-encoding'] ?? '')) buffer = gunzipSync(buffer);
      const body = buffer.toString();
      const events: WireEvent[] = [];
      const unparsed: string[] = [];
      for (const line of body.split('\n')) {
        if (!line.trim()) continue;
        try {
          events.push(JSON.parse(line) as WireEvent);
        } catch {
          unparsed.push(line);
        }
      }
      state.events.push(...events);
      const captured: CapturedRequest = {
        label: state.label,
        mode: state.mode,
        receivedAt: new Date().toISOString(),
        method: request.method,
        url: request.url,
        headers: request.headers,
        bodyBytes: buffer.length,
        body,
        events,
        ...(unparsed.length ? { unparsed } : {}),
      };
      state.requests.push(captured);
      if (captureFile) appendFileSync(captureFile, `${JSON.stringify(captured)}\n`);
      if (state.mode === 'drop') request.socket.destroy();
      else if (state.mode !== 'stall') {
        const reply = (): void => {
          response.writeHead(
            state.mode === '503'
              ? 503
              : state.mode === '204'
                ? 204
                : state.mode === '206'
                  ? 206
                  : 200,
            { 'content-type': 'application/json' }
          );
          response.end('{"acc":1}');
        };
        if (state.mode === 'slow') setTimeout(reply, 300).unref();
        else reply();
      }
    });
  });
  server.on('connection', (socket: Socket): void => {
    sockets.add(socket);
    socket.on('close', (): void => {
      sockets.delete(socket);
    });
  });
  await new Promise<void>((resolve, reject): void => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP collector address.');
  return {
    url: `http://127.0.0.1:${address.port}/OneCollector/1.0/`,
    state,
    openSockets: (): number => sockets.size,
    reset(newMode: CollectorMode, label = ''): void {
      state.mode = newMode;
      state.label = label;
      state.requests.length = 0;
      state.events.length = 0;
    },
    async close(): Promise<void> {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject): void => {
        server.close((error?: Error): void => (error ? reject(error) : resolve()));
      });
    },
  };
}
