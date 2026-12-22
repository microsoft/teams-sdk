import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readGeneratedConfig, updateGeneratedConfig } from '../src/apps/agent-config.js';

let cwd: string;
let path: string;
const legacyConfig = {
  agentBlueprintId: 'blueprint', agentBlueprintObjectId: 'blueprint-object',
  agentBlueprintServicePrincipalObjectId: 'principal', agentBlueprintName: 'Support', completedAt: '2026-12-17',
  agentIdentities: [{ agentIdentityId: 'object', agentIdentityClientId: 'application', agentIdentityName: 'Support' }],
  agentUsers: [{
    agentIdentityId: 'object', agentIdentityClientId: 'application',
    agenticUserId: 'user', agenticUserName: 'Support', userPrincipalName: 'support@example.com',
  }],
  agentBots: [{
    agentIdentityId: 'object', agentIdentityClientId: 'application', manifestId: 'manifest', teamsAppId: 'app',
    name: 'Support', endpoint: 'https://example.com/api/messages', stage: 'complete',
    azure: { subscription: 'subscription', resourceGroup: 'group', region: 'global', tenantId: 'tenant' },
  }],
};

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'teams-agent-config-ids-'));
  path = join(cwd, 'agent.generated.config.json');
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe('agent identity config identifier names', () => {
  it('reads legacy keys across identities, users and bots without modifying the file', () => {
    const raw = JSON.stringify(legacyConfig);
    writeFileSync(path, raw);
    const config = readGeneratedConfig(cwd);
    for (const record of [...config.agentIdentities!, ...config.agentUsers!, ...config.agentBots!]) {
      expect(record).toMatchObject({ agentIdentityObjectId: 'object', agentIdentityApplicationId: 'application' });
      expect(record).not.toHaveProperty('agentIdentityId');
      expect(record).not.toHaveProperty('agentIdentityClientId');
    }
    expect(readFileSync(path, 'utf8')).toBe(raw);
    updateGeneratedConfig(cwd, { messagingEndpoint: 'https://example.com' });
    const written = readFileSync(path, 'utf8');
    expect(written).toContain('"agentIdentityObjectId"');
    expect(written).toContain('"agentIdentityApplicationId"');
    expect(written).not.toContain('"agentIdentityId"');
    expect(written).not.toContain('"agentIdentityClientId"');
    expect(readGeneratedConfig(cwd).agentBots?.[0].teamsAppId).toBe('app');
  });

  it('preserves identical Object ID and Application ID values without treating them as conflicting roles', () => {
    writeFileSync(path, JSON.stringify({
      ...legacyConfig,
      agentIdentities: [{
        agentIdentityObjectId: 'same-id', agentIdentityApplicationId: 'same-id', agentIdentityName: 'Support',
      }],
      agentUsers: [], agentBots: [],
    }));
    expect(readGeneratedConfig(cwd).agentIdentities?.[0]).toMatchObject({
      agentIdentityObjectId: 'same-id', agentIdentityApplicationId: 'same-id',
    });
  });

  it('rejects conflicting old/new Object ID keys rather than silently choosing a deletion target', () => {
    const raw = JSON.stringify({
      ...legacyConfig,
      agentIdentities: [{ ...legacyConfig.agentIdentities[0], agentIdentityObjectId: 'different-object' }],
    });
    writeFileSync(path, raw);
    expect(() => readGeneratedConfig(cwd)).toThrow(/conflict.*agentIdentityObjectId.*agentIdentityId/i);
    expect(readFileSync(path, 'utf8')).toBe(raw);
  });
});
