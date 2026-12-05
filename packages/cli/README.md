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

## Usage telemetry

Usage telemetry is off by default. This build has no configured ingestion keys and
no production boundary lookup, so it never prompts, records, queues, or sends
telemetry. An explicit configuration command can still save your preference:

```bash
teams config get telemetry --json
teams config set telemetry on
teams config set telemetry off
```

In a configured build, the first opted-in command records its start and outcome,
CLI/Node versions, OS, and rounded monotonic duration. Random identifiers correlate
the command and its compliance-boundary-specific installation, not a person.
Arguments, paths, project names, credentials, and raw errors are excluded; account
identifiers remain behind a separate, disabled privacy gate.

Workflow milestones have an additional build-time gate, also off. After approval,
they can describe project scaffolding, cached/new sign-in, registration and
confirmed app links, endpoint/socket configuration, install-link opening, and
first observed use of a changed CLI version. Opening an install link is not proof
that an app was installed or replied in Teams.

`TEAMS_CLI_TELEMETRY_OPTOUT=1` or `DO_NOT_TRACK=1` disables collection for that run.
Neither a zero-valued veto, signing in, nor `--yes` opts you in. Setting the
preference to `off` deletes telemetry identifiers and queued events without
changing authentication or ordinary configuration.

Set `TEAMS_CLI_TELEMETRY_DEBUG=1` to preview the exact event bodies on stderr with
zeroed identifiers. Preview works without keys and never sends, prompts, or saves
telemetry state. See [the telemetry guide](../../teams.md/docs/cli/telemetry.md) for
consent, workflow boundaries, local project correlation, routing, and delivery
details.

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
