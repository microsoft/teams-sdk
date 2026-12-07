# Teams AI Library

Welcome to the Teams AI Library JavaScript package!

This SDK is specifically designed to assist you in creating bots capable of interacting with Teams and Microsoft 365 applications. It is constructed using the [Bot Framework SDK](https://github.com/microsoft/botbuilder-js) as its foundation, simplifying the process of developing bots that interact with Teams' artificial intelligence capabilities. See the [Teams AI repo README.md](https://github.com/microsoft/teams-ai), for general information, and .Net & Python support is available via the [dotnet](https://github.com/microsoft/teams-ai/tree/main/dotnet) & [python](https://github.com/microsoft/teams-ai/tree/main/python) folder respectively.

Requirements:

-   node v18.x &nbsp; &nbsp; &nbsp; - See [details about ending support for node 16](https://github.com/microsoft/teams-ai/issues/1371)

To get started with the SDK [see](https://github.com/microsoft/teams-ai/tree/main/getting-started).

## Getting Started

To get started, take a look at the [getting started docs](https://github.com/microsoft/teams-ai/blob/main/getting-started/README.md).

## Attachment download credentials

`TeamsAttachmentDownloader` acquires a bot token only for attachment views under the incoming activity's `serviceUrl`, the authenticated endpoint the bot already sends its token to when replying. The download URL must use HTTPS on port 443, have the same origin as `serviceUrl`, and its path must be the `serviceUrl` path, with or without its trailing tenant ID, followed by exactly `v3/attachments/{id}/views/{view}`. For example, with a `serviceUrl` of `https://smba.trafficmanager.net/amer/{tenantId}/`, both `https://smba.trafficmanager.net/amer/{tenantId}/v3/attachments/{id}/views/{view}` and `https://smba.trafficmanager.net/amer/v3/attachments/{id}/views/{view}` qualify; a different tenant ID does not. With a `serviceUrl` of `https://smba.trafficmanager.net/amer/`, the route qualifies with or without a tenant ID. Without a `serviceUrl`, no token is sent. Userinfo, fragments, encoded separators, dot segments, and ambiguous authorities do not qualify. Tokens are cached only within one `downloadFiles` call.

Other downloads, including `application/vnd.microsoft.teams.file.download.info` attachments, are anonymous. Protected media outside the activity's `serviceUrl` may therefore fail to download. URL selection is unchanged: TypeScript downloads `contentUrl` and ignores `content.downloadUrl`.

Redirects are followed explicitly, up to five hops. A token survives only while every hop stays on the original origin and an eligible media route under `serviceUrl`. Once removed, it is never restored, even if a later redirect returns; anonymous downloads never acquire tokens during redirects.

This protects SDK-acquired bot credentials, not download destinations. It does not prevent SSRF or restrict anonymous downloads to public addresses.

## Migration

If you're migrating an existing project, switching to add on the Teams AI Library layer is quick and simple. See the [migration guide](https://github.com/microsoft/teams-ai/blob/main/getting-started/MIGRATION/01.JS.md).
