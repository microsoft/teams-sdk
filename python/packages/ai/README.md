> [!WARNING]
> **Deprecated** — This package is no longer maintained. We recommend migrating to [teams.py](https://github.com/microsoft/teams.py), which is the successor to this package.

# Teams AI Library

Welcome to the Teams AI Library Python package! 

This SDK is specifically designed to assist you in creating bots capable of interacting with Teams and Microsoft 365 applications. It is constructed using the [Bot Framework SDK](https://github.com/microsoft/botbuilder-python) as its foundation, simplifying the process of developing bots that interact with Teams' artificial intelligence capabilities. See the [Teams AI repo README.md](https://github.com/microsoft/teams-ai), for general information.

Requirements:
*   [Python](https://www.python.org/downloads/) (>=3.9, <4.0)
*   [Poetry](https://python-poetry.org/docs/)

## Getting Started

To get started, take a look at the [getting started docs](https://github.com/microsoft/teams-ai/blob/main/getting-started/README.md).

### Install Dependencies

```bash
$: poetry install
```

### Build

```bash
$: poetry build
```

### Test

```bash
$: poetry run test
```

### Lint

```bash
$: poetry run lint
```

## Format

```bash
$: poetry run fmt
```

## Clean

```bash
$: poetry run clean
```


## Attachment download credentials

`TeamsAttachmentDownloader` acquires a bot token only for attachment views under the incoming activity's `serviceUrl`, the authenticated endpoint the bot already sends its token to when replying. The download URL must use HTTPS on port 443, have the same origin as `serviceUrl`, and its path must be the `serviceUrl` path, with or without its trailing tenant ID, followed by exactly `v3/attachments/{id}/views/{view}`. For example, with a `serviceUrl` of `https://smba.trafficmanager.net/amer/{tenantId}/`, both `https://smba.trafficmanager.net/amer/{tenantId}/v3/attachments/{id}/views/{view}` and `https://smba.trafficmanager.net/amer/v3/attachments/{id}/views/{view}` qualify; a different tenant ID does not. With a `serviceUrl` of `https://smba.trafficmanager.net/amer/`, the route qualifies with or without a tenant ID. Without a `serviceUrl`, no token is sent. Userinfo, fragments, encoded separators, dot segments, and ambiguous authorities do not qualify. Tokens are cached only within one `download_files` call.

Other downloads, including `application/vnd.microsoft.teams.file.download.info` attachments, are anonymous. Protected media outside the activity's `serviceUrl` may therefore fail to download. URL selection is unchanged: a dictionary's `content["downloadUrl"]` overrides `content_url`; credential eligibility uses the selected URL.

Redirects are followed explicitly, up to five hops. A token survives only while every hop stays on the original origin and an eligible media route under `serviceUrl`. Once removed, it is never restored, even if a later redirect returns; anonymous downloads never acquire tokens during redirects.

This protects SDK-acquired bot credentials, not download destinations. It does not prevent SSRF or restrict anonymous downloads to public addresses.

## Migration

If you're migrating an existing project, switching to add on the Teams AI Library layer is quick and simple. See the [migration guide](https://github.com/microsoft/teams-ai/blob/main/getting-started/MIGRATION/03.PYTHON.md).
