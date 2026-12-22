import type { AgentBotRecord } from './agent-config.js';
import { createAzureBotHandler, type CreateBotOpts } from './bot-handler.js';
import { createManifestZip } from './manifest.js';
import { importAppPackage } from './tdp.js';

export async function provisionAgentBot(
  record: AgentBotRecord,
  tdpToken: string,
  save: (record: AgentBotRecord) => void
): Promise<AgentBotRecord> {
  let current = record;
  const handler = createAzureBotHandler(record.azure);
  const botOptions: CreateBotOpts = {
    botId: record.agentIdentityApplicationId,
    name: record.name,
    endpoint: record.endpoint,
  };
  if (current.stage === 'pending') {
    await handler.validateCreateBot(botOptions);
    await handler.createBot(botOptions);
    current = { ...current, stage: 'registered' };
    save(current);
  }
  if (current.stage === 'registered') {
    const zip = createManifestZip({
      teamsAppId: record.manifestId,
      botId: record.agentIdentityApplicationId,
      botName: record.name,
      endpoint: record.endpoint,
      scopes: ['personal', 'team', 'groupChat'],
    });
    // The manifest ID is saved before import so an uncertain response can be retried safely.
    const app = await importAppPackage(tdpToken, zip, true);
    current = { ...current, teamsAppId: app.teamsAppId, stage: 'complete' };
    save(current);
  }
  return current;
}
