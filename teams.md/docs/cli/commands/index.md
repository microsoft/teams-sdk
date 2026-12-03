# Command Reference

All teams commands. Run any command with `--help` for inline usage.

## Global Options

| Flag | Description |
|------|-------------|
| `-v, --verbose` | Enable verbose logging |
| `-y, --yes` | Auto-confirm prompts (for CI/agent use) |
| `--disable-auto-update` | Disable automatic update checks |
| `-V, --version` | Show version |
| `-h, --help` | Show help (use with `--json` for structured output) |

## Command Tree

```
teams
├── login                          Log in to Microsoft 365
├── logout                         Log out of Microsoft 365
├── status                         Show current CLI status
├── feedback                       Open the CLI feedback issue form on GitHub
├── app                            Manage Teams apps (interactive menu)
│   ├── list                       List your Teams apps
│   ├── create                     Create a Teams app with a bot and Microsoft Entra ID app registration
│   ├── get [appId]                Get a Teams app
│   ├── update [appId]             Update app properties
│   ├── doctor [appId]             Run diagnostic checks
│   ├── manifest
│   │   ├── download [appId]       Download manifest
│   │   ├── upload [appId]         Upload manifest
│   │   └── update [appId]         Update manifest fields
│   ├── package
│   │   └── download [appId]       Download app package
│   ├── bot
│   │   ├── get [appId]            Get bot location
│   │   └── migrate [appId]        Migrate bot to Azure
│   ├── rsc
│   │   ├── list <teamsAppId>      List RSC permissions
│   │   ├── add <teamsAppId>       Add RSC permission
│   │   ├── remove <teamsAppId>    Remove RSC permission
│   │   └── set <teamsAppId>       Declaratively set RSC permissions
│   └── auth
│       └── secret
│           └── create [appId]     Generate client secret
├── agent                          Manage Microsoft Agent 365 agents
│   ├── blueprint
│   │   ├── create [name]          Create an Agent 365 agent blueprint
│   │   ├── update                 Update the agent blueprint's messaging endpoint
│   │   └── delete                 Delete an agent blueprint
│   └── user
│       └── create [blueprintId]   Create an Agent 365 agentic user (and its identity + blueprint if needed)
├── project                        Create and configure Teams app projects
│   └── new                        Create a new Teams app project
│       ├── typescript <name>      Create a new TypeScript Teams app
│       ├── csharp <name>          Create a new C# Teams app
│       └── python <name>          Create a new Python Teams app
├── config                         Manage CLI configuration
│   ├── get [key]                  Show configuration values
│   └── set <key> [value]          Set a configuration value
└── self-update                    Update to latest version
```

## Structured Help

Use `--help --json` on any command to get the command tree as structured JSON — useful for AI agents and tooling that need to discover CLI capabilities programmatically:

```bash
teams --help --json          # Full command tree with version
teams app --help --json      # Subtree for 'app'
teams app rsc --help --json  # Subtree for 'app rsc'
```

## Interactive vs Scripted

Most commands work in two modes:

- **Interactive** — omit the `[appId]` argument and the CLI presents a searchable app picker. Subcommands like `app` and `app manifest` show action menus.
- **Scripted** — pass `[appId]` and all required flags directly for CI/CD or automation. Use `--json` where available for structured output.

Set `TEAMS_NO_INTERACTIVE=1` to disable interactive prompts entirely.

## Messaging Mode Commands

Socket mode receives bot messages without a public HTTP endpoint or tunnel. HTTP mode uses a public HTTPS endpoint and is recommended for production. Both modes are supported for Teams-managed and Azure-managed bot registrations, subject to the [current socket-mode limitations](app/create#messaging-mode).

| Task | Command |
|------|---------|
| Create a socket-mode bot | `teams app create --name "My Bot" --messaging-mode socket --env .env` |
| Enable socket mode | `teams app update <appId> --messaging-mode socket` |
| Switch to HTTP and set an endpoint | `teams app update <appId> --messaging-mode http --endpoint https://mybot.azurewebsites.net/api/messages` |
| Inspect the configured mode | `teams app get <appId> --json` |
| Check bot configuration | `teams app doctor <appId>` |

Restart your Teams SDK application after changing modes; changing `--endpoint` alone does not switch modes.
