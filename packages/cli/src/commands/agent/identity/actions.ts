import type { AccountInfo } from '@azure/msal-node';
import { createAgentIdentity, getBlueprintToken } from '../../../apps/graph.js';
import { CliError } from '../../../utils/errors.js';
import { withAgentSpinner } from '../shared.js';

export interface AgentIdentityResult {
  agentIdentityObjectId: string;
}

export async function runCreateAgentIdentity(
  identityName: string,
  agentBlueprintId: string,
  clientSecret: string,
  account: AccountInfo,
  silent: boolean
): Promise<AgentIdentityResult> {
  try {
    const blueprintToken = await withAgentSpinner(
      {
        start: 'Authenticating as the agent blueprint...',
        success: 'Authenticated as the agent blueprint.',
        error: 'Failed to authenticate as the agent blueprint.',
      },
      silent,
      () => getBlueprintToken(account.tenantId, agentBlueprintId, clientSecret)
    );
    const identity = await withAgentSpinner(
      {
        start: 'Creating agent identity...',
        success: 'Agent identity created.',
        error: 'Failed to create agent identity.',
      },
      silent,
      () => createAgentIdentity(blueprintToken, {
        displayName: identityName,
        agentIdentityBlueprintId: agentBlueprintId,
        sponsorObjectId: account.localAccountId,
      })
    );
    return { agentIdentityObjectId: identity.id };
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      'AGENT_IDENTITY_FAILED',
      error instanceof Error ? error.message : String(error),
      'Verify the blueprint was granted the AgentIdentity.CreateAsManager role, then retry.'
    );
  }
}
