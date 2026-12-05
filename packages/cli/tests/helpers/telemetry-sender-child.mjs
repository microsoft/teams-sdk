import { createSender, createTelemetryClient } from '../../dist/telemetry/sender.js';
import { logger } from '../../dist/utils/logger.js';

const [mode, url] = process.argv.slice(2);
const sender = createSender();
if (mode === 'send') {
  logger.info(JSON.stringify({ start: Date.now() }));
  sender.override.sendPOST({ urlString: url, data: 'x', headers: {} }, () => {}, true);
  await sender.drain(Date.now() + 1000);
  logger.info(JSON.stringify({ drained: Date.now() }));
} else {
  const client = await createTelemetryClient({
    endpointUrl: url,
    instrumentationKey:
      '00000000000000000000000000000000-00000000-0000-0000-0000-000000000000-0000',
    sender,
  });
  client.track({ telemetryMarker: 'cli.first_use', result: 'started' });
  logger.info(JSON.stringify({ shutdownStart: Date.now() }));
  await client.shutdown(1000);
  logger.info(JSON.stringify({ shutdownEnd: Date.now(), requests: sender.requests }));
}
