import { Command } from 'commander';
import pc from 'picocolors';
import { CliError, wrapAction } from '../../../utils/errors.js';
import { outputJson } from '../../../utils/json-output.js';
import { logger } from '../../../utils/logger.js';
import { parseScopes, requireAgentAccount } from '../shared.js';
import {
  addBlueprintPermissions,
  listBlueprintPermissions,
  removeBlueprintPermissions,
  resolveResourceAppId,
  setBlueprintPermissions,
  type BlueprintPermissionEntry,
  type BlueprintPermissionListEntry,
} from './blueprint-actions.js';
import {
  addAgentIdentityPermissions,
  listAgentIdentityPermissions,
  removeAgentIdentityPermissions,
  setAgentIdentityPermissions,
  type AgentIdentityPermissionEntry,
  type AgentIdentityPermissionTarget,
} from './identity-actions.js';

interface AgentPermissionOptions {
  blueprintId?: string;
  identityObjectId?: string;
  user?: string;
  json?: boolean;
}

interface AgentPermissionMutationOptions extends AgentPermissionOptions {
  resource: string;
  inheritable?: boolean;
}

type AgentPermissionTarget = AgentIdentityPermissionTarget | { kind: 'blueprint'; id: string };
type AgentPermissionListOutput = BlueprintPermissionListEntry[] | AgentIdentityPermissionEntry[];
type AgentPermissionMutationOutput = BlueprintPermissionEntry | AgentIdentityPermissionEntry;

function resolveTarget(options: AgentPermissionOptions): AgentPermissionTarget {
  const targets: AgentPermissionTarget[] = [];
  if (options.blueprintId !== undefined) targets.push({ kind: 'blueprint', id: options.blueprintId.trim() });
  if (options.identityObjectId !== undefined) targets.push({ kind: 'identity', id: options.identityObjectId.trim() });
  if (options.user !== undefined) targets.push({ kind: 'user', id: options.user.trim() });
  if (targets.length !== 1) {
    throw new CliError(
      targets.length ? 'VALIDATION_CONFLICT' : 'VALIDATION_MISSING',
      'Specify exactly one target: --blueprint-id, --identity-object-id, or --user.'
    );
  }
  const target = targets[0];
  if (!target.id) throw new CliError('VALIDATION_MISSING', 'The permission target cannot be empty.');
  if (target.kind !== 'user' && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(target.id)) {
    throw new CliError('VALIDATION_FORMAT', 'Provide a Blueprint Application ID or agent identity service principal Object ID (GUID).');
  }
  return target;
}

function addTargetOptions(command: Command): Command {
  return command
    .option('--blueprint-id <id>', 'Blueprint Application ID; choose exactly one target')
    .option('--identity-object-id <id>', 'AAI service principal Object ID; choose exactly one target')
    .option('--user <id-or-upn>', 'Agentic user whose backing AAI grants to manage; choose exactly one target')
    .option('--json', '[OPTIONAL] Output as JSON');
}

export const agentPermissionsCommand = new Command('permissions')
  .description('Manage delegated API permissions for a Blueprint, AAI, or agentic user');

agentPermissionsCommand.addCommand(
  addTargetOptions(new Command('list')
    .description('List direct grants; Blueprint targets also show inheritance configuration'))
    .action(wrapAction(async (options: AgentPermissionOptions): Promise<void> => {
      const target = resolveTarget(options);
      const silent = Boolean(options.json);
      const account = await requireAgentAccount(silent);
      const result: AgentPermissionListOutput = target.kind === 'blueprint'
        ? await listBlueprintPermissions(target.id, account, silent)
        : await listAgentIdentityPermissions(target, account, silent);
      if (options.json) {
        outputJson(result);
        return;
      }
      if (target.kind !== 'blueprint') {
        logger.info(pc.dim('Direct AAI grants only; inherited Blueprint permissions are not included.'));
      }
      if (result.length === 0) logger.info('No direct delegated permissions found.');
      for (const entry of result) {
        logger.info(pc.bold(entry.resourceAppName));
        for (const scope of entry.scopes) {
          logger.info(typeof scope === 'string'
            ? `  ${scope}`
            : `  ${scope.scope}${scope.inheritable ? pc.dim(' (inheritable)') : ''}`);
        }
      }
    }))
);

for (const operation of ['add', 'remove', 'set'] as const) {
  const command = addTargetOptions(new Command(operation)
    .description(operation === 'add'
      ? 'Add delegated scopes, preserving existing grants'
      : operation === 'remove'
        ? 'Remove delegated scopes; Blueprint targets also remove their inheritance'
        : 'Replace delegated scopes for a resource; use an empty string to clear them')
    .argument('<scopes>', 'Comma- or space-separated delegated permission scopes')
    .option('--resource <name-or-guid>', '[OPTIONAL] Resource: graph, smba, powerplatform, or an Application ID', 'graph'));
  if (operation !== 'remove') {
    command.option(
      '--inheritable',
      operation === 'set'
        ? '[OPTIONAL] Blueprint only: make these scopes inheritable; omitting clears inheritance for this resource'
        : '[OPTIONAL] Blueprint only: also make these scopes inheritable; omitting preserves existing inheritance'
    );
  }
  command.action(wrapAction(async (rawScopes: string, options: AgentPermissionMutationOptions): Promise<void> => {
    const target = resolveTarget(options);
    if (options.inheritable && target.kind !== 'blueprint') {
      throw new CliError('VALIDATION_CONFLICT', '--inheritable is only valid with --blueprint-id.');
    }
    const scopes = parseScopes(rawScopes);
    if (operation !== 'set' && scopes.length === 0) {
      throw new CliError('VALIDATION_MISSING', 'Provide at least one delegated permission scope.');
    }
    const resourceAppId = resolveResourceAppId(options.resource);
    const silent = Boolean(options.json);
    const account = await requireAgentAccount(silent);
    let result: AgentPermissionMutationOutput;
    if (target.kind === 'blueprint') {
      result = operation === 'remove'
        ? await removeBlueprintPermissions(target.id, account, resourceAppId, scopes, silent)
        : await (operation === 'add' ? addBlueprintPermissions : setBlueprintPermissions)(
          target.id, account, resourceAppId, scopes, Boolean(options.inheritable), silent
        );
    } else {
      const action = operation === 'add'
        ? addAgentIdentityPermissions
        : operation === 'remove' ? removeAgentIdentityPermissions : setAgentIdentityPermissions;
      result = await action(target, account, resourceAppId, scopes, silent);
    }
    if (options.json) {
      outputJson(result);
      return;
    }
    logger.info(pc.bold(pc.green(`${result.resourceAppName} delegated permissions updated.`)));
    if ('alreadyAbsent' in result && result.alreadyAbsent?.length) {
      logger.info(pc.dim(`Already absent: ${result.alreadyAbsent.join(', ')}`));
    }
    if (target.kind !== 'blueprint') {
      logger.info(pc.dim('Only direct AAI grants were changed; Blueprint inheritance is unchanged.'));
    }
  }));
  agentPermissionsCommand.addCommand(command);
}
