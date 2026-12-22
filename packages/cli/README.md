# Teams Developer CLI

[![npm version](https://img.shields.io/npm/v/@microsoft/teams.cli.svg)](https://www.npmjs.com/package/@microsoft/teams.cli)

Teams Developer CLI helps you create, configure, and manage Microsoft Teams apps from the command line. Use it to scaffold projects, register Teams apps and bots, manage manifests and packages, configure authentication, and automate common app lifecycle tasks.

## Install

```bash
npm install -g @microsoft/teams.cli
```

## Usage

```bash
teams
```

This launches the interactive CLI. You can also run commands directly for scripting and automation.

## Documentation

For command reference, guides, and examples, see:

https://aka.ms/teamscli

## Automation

Use these options for CI and agent workflows:

| Flag                    | Description                            |
| ----------------------- | -------------------------------------- |
| `--json`                | Output structured JSON where supported |
| `--yes` / `-y`          | Skip confirmation prompts              |
| `--disable-auto-update` | Disable automatic update checks        |
| `-v, --verbose`         | Enable verbose logging                 |

Set `TEAMS_NO_INTERACTIVE=1` to disable interactive prompts entirely.

## Create apps and bots

| Command | Behavior |
| ------- | -------- |
| `teams app create` | Creates a new Teams app, bot, and non-agentic Entra app registration together |
| `teams app create --agentic` | Creates an AAI-backed Azure bot and Teams app, creating or reusing its identity |

```powershell
teams app create --name "Support bot" --endpoint "https://example.com/api/messages"
teams app create --name "Support bot" --azure --subscription <subscription-id> --resource-group <existing-group> --env .env --json
```

Ordinary app creation uses the configured default bot location unless `--teams-managed` or
`--azure` is supplied. Azure creation uses an existing resource group; subscription
and resource group are required in JSON/non-interactive mode, and both active
and selected subscription tenants are verified against Teams login.
Without an endpoint, creation returns `needsEndpoint: true`; configure an endpoint
before using the bot.

Ordinary app creation supports `--no-secret`, `--env` / `--env-file`, and
`--json`. Credentials contain `CLIENT_ID`, `CLIENT_SECRET` (unless skipped), and
`TENANT_ID`. An explicit credential file keeps credentials out of JSON output.
Bot creation and deletion are part of the app lifecycle, not standalone
commands. `teams app bot` contains only `get` and `migrate`.

## Delete a Teams app

`teams app delete [appId]` deletes the app definition from **Teams Developer
Portal**. Bot cleanup is a separate, default-no opt-in. Use the **Teams app ID** from `teams app list`
or `teamsAppId` in the generated config, not an identity Object ID or Application
ID. Omitting the argument opens the app picker; JSON/non-interactive mode
requires an explicit ID.

```powershell
teams app delete <teams-app-id> --dry-run
teams app delete <teams-app-id>
teams app delete <teams-app-id> --json
teams app delete <teams-app-id> --delete-bot --subscription <subscription-id> --resource-group <group> --delete-entra-app --dry-run --json
```

The command confirms the app name, ID, and deletion scope. `--yes` skips the
confirmation; `--json` never prompts. `--dry-run` reads the app without deleting
it or changing local records. JSON output contains `teamsAppId`, `appId`
(manifest ID), `name`, and `dryRun`, plus a `bots` array when bot cleanup is selected.

`--delete-bot` explicitly opts into deleting **all distinct bot registrations**
referenced by the app. Without the flag, interactive deletion offers the same
all-bots cleanup choice, defaulting to **No**, before the final confirmation.
Declining keeps all bots.
`--yes`, JSON, non-interactive mode, and dry-run alone never opt into cleanup.
Bot cleanup preflights every registration before deleting any resources, using
live Bot ID matching within the selected Azure subscription and resource group.
There is no per-bot selection or Azure resource-name override on app deletion.
Ordinary Entra application
cleanup is a further, separate opt-in (`--delete-entra-app`, requiring
`--delete-bot`). Interactive Azure bot cleanup also offers to delete its ordinary
Entra application and revoke its credentials, defaulting to **No**. Declining,
`--yes`, JSON, and non-interactive runs keep it unless the flag is supplied;
**AAIs, their AUs, and Blueprints are never deleted here**.
All selected bots and ordinary Entra apps are deleted before the Portal app.
Cleanup failures leave the Portal reference available for retries; completed
deletions are not rolled back.
Deleting a shared bot also affects other apps referencing that registration.

Unselected resources and Azure resource groups are kept.
This does **not** uninstall existing Teams installations or remove an
organization's published app catalog entry. Matching local AAI records are
marked `appDeleted` while retaining the app and bot IDs for cleanup; creation
retries cannot mistake a deleted app for a completed provisioning result.

## Agent identities and bots

Interactive `teams project new` (including `ts`, `python`, and `csharp`) offers
**Agentic identity backed app** alongside Teams app and Agentic user after scaffolding.
This provisions a new Blueprint, child identity, Azure Bot, and Teams app
using the same commands below. Blueprint credentials go into the project's
`.env` or nested C# `appsettings.Development.json`; they are not relabeled as
an AAI client secret. The bot's HTTPS endpoint is configured on the Azure Bot,
not through the AU Blueprint endpoint registration flow.

AAI provisioning returns `needsRuntimeSetup: true` and skips `--start` until
AAI-aware runtime authentication is configured and verified. The usual
language-specific install and run instructions are still displayed. Provisioning
failures leave the scaffold and generated configuration intact for recovery.
Existing non-interactive/JSON, `--yes`, and supplied-credential project flows
continue to scaffold without prompting to provision resources.

Use the app creation flow for an AAI-backed Teams app:

```powershell
teams app create --agentic --name "Support agent" --endpoint https://<host>/api/messages --subscription <subscription-id> --resource-group <existing-resource-group> --env .env
```

Identity lifecycle remains separate. To create only an Agent Application Identity
(AAI), then reuse it for a Teams app:

```powershell
teams agent blueprint create "Support" --env .env
teams agent identity create <blueprint-id> --identity-name "Support agent" --env .env
teams app create --agentic --identity-object-id <identity-object-id> --endpoint https://<host>/api/messages --subscription <subscription-id> --resource-group <existing-resource-group>
```

These commands require Teams login, Azure CLI login in the same tenant, and
the administrative permissions required by the existing `teams agent`
commands. Bot creation also requires deployment permissions in the selected
Azure subscription and an existing resource group.

### `teams agent identity create [blueprintId]`

Creates an identity under an existing or newly created Blueprint without creating an AU,
assigning an AU license, registering a bot, or creating a Teams app.

When the ID is omitted, the command offers to reuse the Blueprint in
`agent.generated.config.json`, like `agent user create`. Without a saved
Blueprint, or after declining reuse, it offers to enter an existing ID or
create a new Blueprint. JSON and non-interactive runs reuse the saved ID
without prompting, or create a new Blueprint when none is available.
A new Blueprint requires `--blueprint-name` or `--identity-name` in those modes.
An explicit ID takes precedence. Replacing a different local Blueprint asks
for overwrite confirmation, using the same `--yes`, JSON and non-interactive
confirmation behavior as `agent user create`. This replaces local records and
credentials only; it does not delete the previous Blueprint's remote resources.

| Option | Behavior |
| ------ | -------- |
| `--identity-name <name>` | Prompts interactively; defaults to the Blueprint name when non-interactive |
| `--blueprint-name <name>` | Names a newly created Blueprint; defaults to the identity name; invalid when reusing a Blueprint |
| `--env <path>` | Writes **Blueprint** credentials to `.env` or C# configuration; otherwise returns them in terminal/JSON output |
| `--json` | Structured output; never prompts |

Returns `agentBlueprintId`, `agentIdentityObjectId` (Object ID),
`agentIdentityApplicationId` (Application ID), and `generatedConfigPath`,
plus `credentialsFile` or `credentials`. `secretMinted: true` indicates that
no matching local Blueprint credential was found and a new secret was created.
The sponsor is the signed-in Teams account. AU creation continues to create
its own identity using the same provisioning action, and now also returns
both `agentIdentityObjectId` and `agentIdentityApplicationId` in terminal and JSON output.

To create both a Blueprint and identity in one command:

```powershell
teams agent identity create --blueprint-name "Support" --identity-name "Support agent" --env .env
```

### `teams agent identity update [identityObjectId]`

Renames the Entra identity using `--identity-name <name>`. Without an identity
object ID, exactly one distinct identity must be recorded locally (including
identities recorded by AU creation or bot registration). Without a name, prompts
interactively using the live identity name as the default; JSON/non-interactive
runs require the flag.

```powershell
teams agent identity update <identity-object-id> --identity-name "New name"
```

Updates the matching local identity record, but does **not** rename associated
AUs, bots, Teams apps, or the Blueprint, or change credentials. Explicit IDs work
without local configuration and do not modify an unrelated project's records.
`--json` returns `agentIdentityObjectId`, `agentIdentityApplicationId`, `identityName`, and
`generatedConfigPath` when a local record was updated.

### `teams agent identity delete [identityObjectId]`

Deletes an identity and **all associated agentic users**, keeping its Blueprint.
The argument is the identity's **Object ID**, not its Application ID. Without an
argument, exactly one distinct identity must be recorded locally (including
identities recorded by AU creation).

The command looks up associated users live, follows all result pages, and
deletes the users before deleting the identity. It checks locally recorded
user object IDs live when the eventually consistent list omits them. Failed
deletions retain local recovery records so the same command can be retried.

| Option | Behavior |
| ------ | -------- |
| `--dry-run` | Lists the identity and associated user IDs without changing resources or local records |
| `--json` | Structured output; never prompts |

Interactive deletion confirms the identity/AU cascade and explicitly warns
that **bots using the identity will stop authenticating**. Bot registrations
are always kept; there is no bot deletion flag or cleanup prompt.
Use `teams app delete <teams-app-id> --delete-bot` to remove its Teams app and
referenced bot registrations together.

JSON output contains `agentIdentityObjectId`, `agenticUserIds`, and `dryRun`, plus
`needsBotCleanup: true` when active bot registrations are recorded locally.
Previously deleted-bot records produce
`needsAppCleanup: true` unless app deletion was already recorded. Teams apps are
**not** deleted by identity deletion. The Blueprint
and its credentials remain unchanged; local Teams app cleanup records are kept.

### `teams agent permissions list|add|remove|set`

Manage **delegated API grants**, choosing exactly one target:

```powershell
teams agent permissions list --blueprint-id <blueprint-application-id>
teams agent permissions add "Mail.Send" --blueprint-id <blueprint-application-id> --inheritable
teams agent permissions add "Mail.Send" --identity-object-id <identity-object-id>
teams agent permissions list --user <agentic-user-id-or-upn> --json
teams agent permissions remove "Mail.Send" --identity-object-id <identity-object-id>
teams agent permissions set "Mail.Read,Mail.Send" --user <agentic-user-id-or-upn>
teams agent permissions set "" --identity-object-id <identity-object-id>
```

`--blueprint-id` takes a Blueprint **Application ID**. `--identity-object-id`
takes an AAI service principal **Object ID**, validated against the live identity.
`--user` resolves an AU to its backing AAI: it changes that identity's grants,
not permissions isolated to that AU. Mutations default to Microsoft Graph;
use `--resource graph|smba|powerplatform|<resource-application-id>` for another API.
All four commands support `--json` without interactive prompts.

These replace `teams agent blueprint permissions` and `teams agent user permissions`;
the nested groups are removed. Blueprint, identity, and user lifecycle commands
are unchanged. Unlike the old Blueprint commands, inheritance now requires
explicit `--inheritable` on Blueprint `add` or `set`. The flag is invalid for
AAI/AU targets and is not supported by `list` or `remove`.

Blueprint `add` without `--inheritable` preserves existing inheritance but does
not add any. Blueprint `set` replaces the selected resource's direct grant and
**clears its inheritance** unless `--inheritable` is supplied. Blueprint `remove`
removes the selected scopes from both the direct grant and inheritance.
An empty `set` clears the selected resource's direct grant.

AAI/AU `list` shows **direct grants only**, not effective direct-plus-inherited
permissions. AAI/AU mutations never change Blueprint inheritance; removing a
direct grant does not cancel inherited permission. These commands do not assign
application roles, RSC permissions, resource membership, or mailbox/file access.

### `teams app create --agentic`

Creates an AAI under an existing or newly created Blueprint, an Azure Bot and a
Teams app. Use `--identity-object-id <id>` to reuse an existing AAI instead.
Resolves its Application ID and parent Blueprint through Microsoft Graph,
registers an Azure Bot with that Application ID,
enables the Teams channel, and imports a Teams app with a distinct manifest ID
and `bots[].botId` set to the identity's Application ID.
Ordinary `teams app create` is unchanged. Agentic-only identity/Blueprint options
without `--agentic` are rejected instead of silently creating an ordinary app.

| Option | Behavior |
| ------ | -------- |
| `--identity-object-id <id>` | Reuses an existing AAI Object ID, not its Application ID; cannot combine with identity/Blueprint creation or credential destination options |
| `--blueprint-id <id>` | Existing Blueprint client ID for a new AAI; otherwise offers local reuse or Blueprint creation, like `agent identity create` |
| `--identity-name <name>` | New AAI name; defaults to `--name` or the Blueprint name |
| `--blueprint-name <name>` | Name for a new Blueprint; invalid when reusing one |
| `--name <name>` | Defaults to the identity name; must fit Teams app name limits |
| `--endpoint <url>` | Required HTTPS messaging endpoint; prompts interactively or reuses the saved endpoint on retries |
| `--subscription <id>` | Prompts interactively; required in JSON/non-interactive mode |
| `--resource-group <name>` | Selects an existing group interactively; required in JSON/non-interactive mode |
| `--env <path>` / `--env-file <path>` | Saves Blueprint credentials when creating an AAI; not an AAI client secret |
| `--json` | Structured output; never prompts |

Reusing an identity does not create another identity or change credentials.
Neither mode creates an AU or a conventional AAD app for the bot.
Agentic creation supports only Azure Bot registration and an HTTPS endpoint.
Teams-managed bots, socket mode, custom icons, resource-group creation, and
ordinary Entra app options such as `--no-secret`, `--sign-in-audience` and
`--service-management-reference` are rejected before provisioning. A configured
Teams-managed default does not override `--agentic`.

**Provisioning is not runtime readiness.** The command returns
`needsRuntimeSetup: true`: host your bot and configure and verify an AAI-aware
authentication implementation separately. Do not treat the Blueprint secret
as an ordinary client secret belonging to the AAI. Blueprint authentication,
the AAI messaging identity, and any SSO/OBO setup are separate concerns.

The JSON result includes `appName`, Blueprint/identity IDs, `botId` (identity Application ID),
`teamsAppId`, endpoint, subscription, resource group, installation/portal links,
`socketMode: false`, `needsRuntimeSetup: true`, and the generated config path.
New identity creation also returns `credentialsFile` or Blueprint `credentials`,
plus `secretMinted: true` when applicable.
Install the Teams app to interact with this bot;
this flow does not create a searchable AU.
Use `teams app update <teams-app-id>` for bot/app settings;
`teams agent identity update` remains an identity-only rename.

### Compatibility with app commands

`teams app auth secret create` checks the backing Entra identity before credential
prompts or writes. Ordinary application secrets work as before. AAIs receive an
error directing them to the parent Blueprint credentials associated with the
identity and to `agent.generated.config.json` for the parent Blueprint details.
The app secret command never creates or rotates a Blueprint secret.

`teams app doctor` recognizes AAIs and checks their parent Blueprint instead of
reporting a missing ordinary application or client secret. Distinct Teams
manifest and bot IDs are valid. For AAI SSO manifests, `webApplicationInfo.id`
must reference the parent Blueprint Application ID; the resource URI remains
`api://botid-<AAI-application-id>`. Classic Bot Framework OAuth connection checks
do not apply to this flow. Runtime authentication and delegated SSO remain
explicitly unverified; these checks do not certify end-to-end readiness.

App details read Azure bot endpoints when Azure CLI is installed, signed in,
and able to discover/read the bot. Otherwise the app details remain available
with an unknown endpoint (`null`); verbose logs explain the read failure.
Teams-managed endpoint reads do not require Azure CLI.

### Persistence and cleanup

User, identity, and Blueprint creation reject unreadable or malformed
`agent.generated.config.json` before making remote changes. An explicit ID,
`--yes`, or JSON mode does not bypass this check. Errors include the config
path and underlying read/parse error; repair the file, or explicitly move it
aside to start fresh. Existing configuration and credentials are left intact.
Valid existing configurations still support the normal overwrite confirmation.

Identity fields in JSON output and generated config are
`agentIdentityObjectId` (Graph `id`) and `agentIdentityApplicationId` (Graph `appId`).
These represent different roles even when Graph returns the same GUID for both.
Neither is the Teams app ID. Existing configs using `agentIdentityId` and
`agentIdentityClientId` remain readable; a subsequent config write uses the new
names. Reading or previewing does not rewrite files. Conflicting old/new values
fail explicitly rather than choosing a target. Scripts consuming JSON output
must use the new field names.

`agent.generated.config.json` records identities separately from users and
checkpoints bot registration and app import. Keep it: after partial provisioning,
use `teams app create --agentic --identity-object-id <id>` from the same folder
with the same settings to resume without creating another
identity or app. A completed retry returns the saved registration. Different
settings or a different local Blueprint are rejected rather than overwritten.
An Azure bot that already exists without its original registration record is
also rejected rather than adopted implicitly.
Rerunning `--agentic` without `--identity-object-id` requests a new identity,
not a retry; failure messages name the retained identity and a reuse command.

`teams app update <teamsAppId> --endpoint <url>` updates a completed app.
Successful app renames synchronize only that app's completed local checkpoint.
Azure endpoint changes synchronize completed checkpoints sharing the same bot
and Azure target. Pending, partial, and deleted records are not rewritten.
If the remote update succeeds but local synchronization fails, the command
reports that partial success with recovery guidance rather than rolling it back.
The creation checkpoint is not a live resource inventory; creation retries
do not repair resources deleted outside the CLI. App/bot deletion through the
CLI records the deletion and blocks resuming a stale creation checkpoint.

Deleting an AU also deletes its identity, which can break a bot registered
against that identity. Deleting a Blueprint deletes its child identities but
does not delete Azure bots or Teams apps. When locally recorded bots remain,
Blueprint deletion preserves their configuration and returns
`needsBotCleanup: true`; remove those Azure resources and Teams apps separately.

## AI Agent Skills

Use Teams developer skills to help AI assistants manage Teams bot infrastructure:

https://aka.ms/Teams-Skills

## Issues

Run `teams feedback` to open the CLI issue form on GitHub and submit feedback.
The form is prefilled with your CLI version and Node.js version. Select your operating system and install method manually.
In remote or non-interactive sessions, the command prints the link instead.
Use `teams feedback --json` to return the URL without opening a browser.

You can also report CLI issues at https://aka.ms/teams-cli-issues.

## License

MIT
