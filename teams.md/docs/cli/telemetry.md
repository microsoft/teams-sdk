# Usage telemetry

Telemetry measures observable CLI progress, not installation success, unique
people, or a working agent in Teams. This build is **inert**: ingestion keys are
absent, the production compliance-boundary resolver returns `unknown`, and
account-identifier collection is separately disabled. Saving `on` does not enable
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

One event name, `TeamsSDKCLI`, carries the `cli.first_use` marker. Its two rows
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
CLI tests use only localhost collectors and an inherited external-network guard.
