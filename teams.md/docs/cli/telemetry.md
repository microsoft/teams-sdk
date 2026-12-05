# Usage telemetry

Telemetry measures observable CLI progress, not installation success, unique
people, or a working agent in Teams. This build is **inert**: ingestion keys are
absent, the production compliance-boundary resolver returns `unknown`, and
account-identifier collection and workflow collection are separately disabled.
Saving `on` does not enable
collection when those prerequisites are absent. There is no installation hook,
background uploader, or public destination override.

## Consent and controls

```bash
teams config get telemetry --json
teams config set telemetry on
teams config set telemetry off
```

The default is `off`; missing, invalid, unsupported, or unreadable telemetry state
does not authorize collection. The telemetry preference is separate from
`config.json` and the authentication cache. The configuration menu also exposes
the preference. Turning it off purges telemetry identifiers and queued events,
even when the preference already reads `off`; opting in again starts fresh.
Opt-out also removes stored project attempts and the last observed CLI version.

In a build with approved destinations, the one-time consent question defaults to
No and precedes the command's output and prompts. It requires both stdin and
stdout to be terminals, with neither `CI` nor `TEAMS_NO_INTERACTIVE` set. It is not
shown for JSON/automated runs, `--yes`, help, version, or configuration commands.
Answering Yes starts that command's first-use clock after the answer. Enabling
telemetry with `config set` makes the next command the first use instead. The
question's wording remains subject to product and privacy review.

| Environment variable           | Behavior                                                             |
| ------------------------------ | -------------------------------------------------------------------- |
| `TEAMS_CLI_TELEMETRY_OPTOUT=1` | Veto collection for the current run.                                 |
| `DO_NOT_TRACK=1`               | Same veto, independent of the saved preference.                      |
| `TEAMS_CLI_TELEMETRY_DEBUG=1`  | Preview only: print event bodies to stderr, with zeroed identifiers. |

A veto set to `0` only removes that veto; it never opts in. Preview ignores
collection prerequisites only to show what would be sent. It never sends,
prompts, changes consent, or writes telemetry state. An explicitly requested
configuration command still performs its ordinary preference read/write.

## Recorded facts

One event name, `TeamsSDKCLI`, carries every marker. The `cli.first_use` rows
describe `started` and the observed `succeeded`, `failed`, or `cancelled` outcome.
They share random invocation and correlation identifiers; the outcome adds a
rounded `durationMs` measured with `performance.now()`. Recorded UTC is retained
when an event waits in the queue.

Common fields are `cliVersion`, `nodeVersion`, `os`, `Environment`, and the literal
key `AppInfo.Host` (`cli`). Failure categories are fixed CLI codes or bounded
network, HTTP, filesystem, usage, and unknown categories. Messages are fixed text,
not exception messages. An approved account-identifier gate would add GUID-only
`UserInfo.TenantId` and `ext.user.localId` from the observed MSAL account; this gate
is off and there is no home-account fallback.

Arguments, project/app names, paths, URLs, prompts, manifests, tokens,
credentials, email addresses, and raw errors are not collected. The sender also
validates the complete SDK envelope rather than trusting only explicit fields.

## Workflow milestones

An additional build-time workflow gate is **off**. While off, hooks record no
workflow events and write no project or version state, even in a configured,
opted-in build. Neither configuration nor an environment variable enables this
gate. First-use collection has its own prerequisites and remains independent.

| Marker                  | Observation boundary                                                                                                                                                                                                                                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project.create`        | Real creation intent before name/language/template prompts or validation. Completes after scaffolding, before JSON output, optional provisioning, or `--start`.                                                                                                |
| `auth.login`            | Before the cached-account check. Completes when cached metadata or an actual sign-in result is observed, before optional environment checks; outcome `source` is `cached` or `new`.                                                                            |
| `app.register`          | Before registration preparation and validation, including registration during project creation. Completes after the credential-output/write stage, before later menus.                                                                                         |
| `app.configure`         | Endpoint, valid-domain, and socket-toggle intent through menus or flags. One aggregate operation per command; requested failures count even when the UI catches them. Flag configuration ends before unrelated name, icon, scope, or version edits.            |
| `app.install_link_open` | One `succeeded` or `failed` row from an awaited install-specific browser open. No start or duration; printed URLs, portal/sign-in/feedback pages, and cancelled menus do not count.                                                                            |
| `cli.version_change`    | One outcome-free row when the loaded package version differs from stored state, including its first observation. `previousVersion` is absent initially. Downgrades and revisits count; `self-update` is excluded and the next run observes its loaded version. |

The four operations have a `started` row and an observed outcome row sharing a
fresh `correlationId`. Outcomes add rounded monotonic `durationMs`; only failures
add an allowlisted `errorCode`. Explicit prompt rejection/cancellation and owned
signals cancel open operations. A completed earlier stage is not changed by a
later unrelated failure. Missing outcome delivery is not inferred success.

Registration also records one `source: link` row with the IDs confirmed so far:
`teamsAppId` after Teams app import, and `appId` after bot registration confirms
the AAD client ID, not its Graph object ID. These rows survive later credential
write failures and have no result, duration, or error category, so they do not
double outcome counts. A project can register multiple apps. Supplied-credential
scaffolds skip registration entirely and label the project outcome with
`source: supplied_credentials`.

Project `language` and `template` use the fixed CLI catalogue; other values become
`custom`. Agent 365 shares the same scaffold and is an optional post-scaffold
provisioning choice, not a separate template. Its agent commands and Azure sign-in
are not instrumented, so later Agent 365 progress cannot be distinguished here.
Actual Teams installation, user messages, and replies are not CLI observations.

## Correlating local project work

`invocationId` groups one CLI process; `correlationId` pairs one operation and is
new on retry. A project `attemptId` spans commands only when their local context
can be established. `attemptOrigin` is `new_project`, `existing_project`, or
`boundary_change`. These identifiers describe local workflow context, not people.

A project attempt is generated at creation intent, so both project rows carry
it. It becomes persistent only when the target is bound; earlier target-less
failures/cancellations remain ephemeral. From that start onward, the creating
command's events use the same attempt, including optional registration. A new
creation bound to a known root replaces that root's generation.

The CLI knows a root only from that target binding, or from successful app
registration outside every known root that writes credentials inside its working
directory. That working directory then becomes an `existing_project` root, except
for the home directory and filesystem roots. Credential contents and arbitrary
project/source files are never read solely for telemetry.

For subsequent commands, compare real working-directory and known-root paths,
case-insensitively on Windows and macOS. Check the working directory plus at most
ten parent levels. Exactly one matching root supplies the attempt; zero or
several matches supply none. There is no most-recent-project fallback. Subfolders
and nested .NET folders use the outer known root. External credential destinations
cannot create an app-first root.

At most fifty roots are stored locally, oldest dropped first. Paths and generation
keys never leave the machine. An exported attempt is assigned alongside its
invocation's boundary; moving to another boundary gives it a fresh ID and
`boundary_change` origin, without exporting the old ID as a parent. No invocation
or operation is sent to multiple boundaries, and previously assigned events are
never restamped.

Sequence numbers retain recording order; original UTC event times survive queued
delivery. Use installation ID plus sequence for delivery deduplication. Operation
duration is not end-to-end setup time, and this context does not prove developer
identity, actual installation, or a causal successful reply.

## Local queue and compliance boundaries

Telemetry uses the platform's local application-data directory, not roaming
configuration or project files. Before a supported boundary is known, at most
100 events are retained, oldest dropped first. Expiry is checked on later CLI
runs, 30 days from the original queue anchor; drops do not reset that clock.
Expired events are deleted without an anonymous summary.

The pending destination map distinguishes commercial, EMEA, EDPS, and GCC.
GCC High, DoD, sovereign, and unknown boundaries send nothing. Resolution is a
stub in this build: it does not acquire tokens, request scopes, or call discovery
services. A signed-in tenant change invalidates the cached route; a supported
cached route is refreshed daily. Signed-out runs retain the last saved route.

Only a resolved boundary receives a random installation identifier, one per
boundary. All events from an invocation are assigned at command end to one
boundary; assigned events are never restamped for another. Installation
identifiers identify the local consent/state scope, not people or clone-proof
physical devices. Copies or rollbacks of that state can merge apparent continuity.

## Delivery and termination

The exact-pinned 1DS SDK is loaded lazily after consent and destination checks.
Events are normally sent together as the command finishes. The shared shutdown
budget is one second, with cancellation and timer cleanup; telemetry failures
remain silent. Synchronous sample startup first completes that handoff without
claiming sample readiness.

A queued event leaves the queue only after its sequence appears in a request
whose true response is 200 or 204. Failed queued events may be attempted on up to
three separate commands, never resent within the same command. Events first
recorded with a known route are sent once and dropped on failure. Acceptance
followed by a lost response can duplicate events: installation ID plus sequence
is the deduplication key. HTTP acceptance is not proof of downstream ingestion.

Gracefully delivered interruption cancels open work and uses the same bounded
finalization owner, preserving native console, prompt, and spinner exit choices.
There is no delivery guarantee for crashes, power loss, SIGKILL, or Windows forced
process termination.

## Local inspection

```bash
TEAMS_CLI_TELEMETRY_DEBUG=1 node dist/index.js --version
```

In PowerShell:

```powershell
$env:TEAMS_CLI_TELEMETRY_DEBUG = '1'
node .\dist\index.js --version
Remove-Item Env:\TEAMS_CLI_TELEMETRY_DEBUG
```

The JSON bodies describe the serializer's output, not evidence of ingestion.
Preview also shows workflow markers with the gate off, marked as not collected.
It uses only current-operation facts: it does not inspect saved project attempts
or the saved version, and it never imports the sending SDK.
CLI tests use only localhost collectors and an inherited external-network guard.
