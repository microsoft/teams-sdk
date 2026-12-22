import { Command } from 'commander';
import { agentIdentityCreateCommand } from './create.js';
import { agentIdentityDeleteCommand } from './delete.js';
import { agentIdentityUpdateCommand } from './update.js';

export const agentIdentityCommand = new Command('identity')
  .description('Manage Agent 365 identities independently of agentic users')
  .action(function (this: Command): void { this.help(); });

agentIdentityCommand.addCommand(agentIdentityCreateCommand);
agentIdentityCommand.addCommand(agentIdentityUpdateCommand);
agentIdentityCommand.addCommand(agentIdentityDeleteCommand);
