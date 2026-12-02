<!-- download-credential -->

The SDK uses the first of these settings that's set:

1. `MANAGED_IDENTITY_CLIENT_ID`: a managed identity. Set it to the `CLIENT_ID` value when the bot's app is itself a user-assigned managed identity. Set it to another managed identity's client ID, or to `system` for the system-assigned identity, to use that managed identity through a federated identity credential (FIC).
2. A certificate: `CLIENT_CERTIFICATE_PATH`, a PEM or PFX file, or `CLIENT_CERTIFICATE_BASE64`, a base64-encoded PFX. If both are set, the path is used. Set `CLIENT_CERTIFICATE_PASSWORD` if the key or the PFX is encrypted.
3. The `token` option.

For example, a bot that uses a client secret can add FIC for file downloads:

```env
CLIENT_ID=your-client-id-here
CLIENT_SECRET=your-client-secret-here
TENANT_ID=your-tenant-id
MANAGED_IDENTITY_CLIENT_ID=your-managed-identity-client-id-here
# Or, instead of FIC, a certificate:
# CLIENT_CERTIFICATE_PATH=./certs/bot.pem
```

- The bot keeps using `CLIENT_SECRET` for its other tokens.
- The certificate is used only for file downloads, and only when `MANAGED_IDENTITY_CLIENT_ID` isn't set.
- To send the certificate chain, for subject name and issuer authentication, set `SEND_X5C=true`.
- A bot that authenticates with its own managed identity, with no `CLIENT_SECRET`, needs nothing more.
- If the `token` option returns a token issued for a client secret, the SDK doesn't send it and logs a warning.
- The `token` option must return a token for the scope it's given. The SDK sends that token to the host the scope is for.
- In code, these are the `managed_identity_client_id`, `client_certificate_path`, `client_certificate_base64`, `client_certificate_password`, `send_x5c`, and `token` options.

<!-- accessing-files -->

```python
@app.on_message
async def handle_message(ctx: ActivityContext[MessageActivity]) -> None:
    attached = await ctx.files.list()

    if not attached:
        await ctx.reply("Send me a file and I will read it.")
        return

    names = ", ".join(f.name for f in attached)
    await ctx.reply(f"You sent {len(attached)} file(s): {names}")
```

<!-- first-file -->

```python
file = await ctx.files.first()

if file:
    await ctx.reply(f"Reading {file.name}...")
```

<!-- filter-by-style -->

```python
# Only files sent as file attachments
attached_files = await ctx.files.list(attachment_style="file")

# Only images pasted into the message
pasted_images = await ctx.files.list(attachment_style="inlineImage")
```

<!-- reading-download -->

```python
file = await ctx.files.first(attachment_style="file")

if file:
    downloaded = await file.download()

    await ctx.reply(f"Downloaded {downloaded.filename} ({len(downloaded.bytes)} bytes, {downloaded.content_type})")
```

<!-- reading-text -->

```python
file = await ctx.files.first(attachment_style="file")

if file:
    contents = await file.text()
    await ctx.reply(f"The file starts with: {contents[:100]}")
```

<!-- saving-to-disk -->

```python
await file.save_as("./downloads/report.pdf")
```

<!-- streaming -->

```python
async for chunk in file.stream():
    ...  # process each chunk (e.g. pipe to a parser)
```

<!-- metadata-table -->

| Property | Description |
|---|---|
| `unique_id` | The OneDrive/SharePoint drive-item id, when the platform provides it. Present only for files backed by ODSP storage. |
| `name` | File name including its extension (e.g. `report.pdf`). |
| `extension` | File extension without the dot (e.g. `pdf`), from the platform-supplied `file_type`. Absent when the platform omits it. |
| `attachment_style` | How the file was attached: `"file"` when sent as a file attachment, or `"inlineImage"` when pasted into the message. |
| `content_type` | The file's MIME type, when the source provides one. Always unset for file attachments received from a bot activity: the `file.download.info` attachment carries no MIME type, only the extension surfaced as `extension`. To learn the type of the bytes you actually received, read `content_type` on the downloaded file, which is resolved from the download response. For an inline image, see [Receiving Inline Images](./receiving-inline-images#how-pasted-images-are-named-and-typed). |
| `scope` | The conversation scope the file arrived in (`personal`, `groupChat`, or `channel`). |
| `source` | Where the SDK found the file. Currently always `botActivity`. |
| `content_url` | A browsable link to the file in OneDrive/SharePoint, when known. Not a fetchable download URL. For an inline image, it is the image's Bot API location. |
| `raw` | The original wire attachment (the metadata object, not the bytes) — see [Access the raw attachment](#access-the-raw-attachment). |

<!-- reusing-downloaded-file -->

```python
downloaded = await file.download()

text = downloaded.text()               # decode as UTF-8
data = downloaded.bytes                # the raw bytes
await downloaded.save_as("./copy.bin") # write to disk, no re-fetch
```

<!-- downloaded-table -->

| Property / method | Description |
|---|---|
| `bytes` | The buffered file bytes. |
| `content_type` | MIME type resolved from the download response header, or the incoming file's metadata type if the response omits one. Falls back to `application/octet-stream` when neither provides a type, so this is never empty. |
| `filename` | The resolved file name. |
| `source_url` | The URL the bytes were fetched from. |
| `text(encoding="utf-8")` | Decode the bytes as UTF-8 (or a given encoding). Lossy; never throws. |
| `save_as(path)` | Write the buffered bytes to a local path (no re-fetch). |

<!-- errors-import -->

```python
from microsoft_teams.apps import (
    FileAccessError,
    FileCredentialError,
    FileDownloadError,
    FileError,
    FileScopeNotSupportedError,
    FileSharePointTokenError,
    FileUrlExpiredError,
    InlineImageAccessError,
    InlineImageTransformationError,
)
```

<!-- errors-handling -->

```python
try:
    downloaded = await file.download()
    # ...
except FileUrlExpiredError as err:
    if err.reason == "first_fetch":
        await ctx.reply("That file link has expired before it could be read.")
except FileCredentialError as err:
    await ctx.reply(f"Could not read that file as {err.actor or 'the identity used'}: no Graph credential was available.")
except FileAccessError as err:
    await ctx.reply(f"Could not read that file as {err.actor or 'the identity used'}: the service returned {err.status}.")
except InlineImageTransformationError:
    await ctx.reply("That pasted image cannot be downloaded. Try sending it as a file attachment instead.")
except InlineImageAccessError as err:
    await ctx.reply(f"Could not read that pasted image as {err.actor or 'the identity used'}: the service returned {err.status}.")
except FileScopeNotSupportedError as err:
    await ctx.reply(f"Downloading files from {err.scope} conversations is not supported yet.")
except FileSharePointTokenError as err:
    # No request was sent. err.reason says what to fix in the bot's download credential.
    await ctx.reply(f"Could not download that file: the bot has no SharePoint token ({err.reason}).")
except FileDownloadError as err:
    if err.reason == "throttled":
        await ctx.reply("The file service is busy. Try again later.")
    else:
        await ctx.reply(f"Could not download that file: the service returned {err.status}.")
except FileError:
    # A download URL that isn't on SharePoint or OneDrive lands here, and so does any future inbound-file failure.
    await ctx.reply("That file could not be read.")
```

<!-- telemetry -->

The SDK records downloads with the OpenTelemetry API, through a tracer and a meter named `Microsoft.Teams.Apps`. It records nothing until your app sets global tracer and meter providers with exporters, for example from the `opentelemetry-sdk` package.

| Name | Type | What it records |
|---|---|---|
| `microsoft.teams.files.download` | Span | A download from a file's download URL |
| `microsoft.teams.auth.outbound` | Span | The SharePoint token request, as a child of the download span |
| `microsoft.teams.files.download.requests` | Counter | Requests sent to a download URL, plus downloads stopped without a SharePoint token |
| `microsoft.teams.auth.credentials` | Gauge | At startup, the kinds of credential the bot uses for its own tokens and for file downloads |
| `microsoft.teams.auth.app_token.client_secret_sharepoint` | Counter | Tokens issued for a client secret that `get_app_token()` returned for a SharePoint scope |

The download span and the requests counter have these attributes:

| Attribute | Values |
|---|---|
| `files.download.token` | `sent` or `not_sent` |
| `files.download.stopped` | Whether the download stopped before sending a request |
| `files.download.no_token_reason` | `no_credential`, `credential_failed`, `client_secret_token`, or `unexpected_activity` |
| `files.download.url.pre_authorized` | Whether the URL is pre-authorized, so it works without a token |
| `files.download.url.expired` | After a `401` or `403`, whether the link had expired: `true`, `false`, or `unknown` when the SDK can't tell. `true` is reported as an expired link, and so is `unknown` when no token was sent. |
| `files.download.error_reason` | `expired`, `refused`, `not_found`, `throttled`, `failed`, `network` when no response arrived, or `cancelled` when the download was cancelled |
| `auth.credential.kind` | `certificate`, `federated_identity`, `managed_identity`, `token_function`, `agentic_app` (an agentic app instance's own token), or `none` |
| `http.response.status_code` | The response's status |

The download span also has `files.download.error_code`, the service's error code when the response gives one.

On an agentic user's turn, the file is read through Graph, which has no download span and isn't counted in the requests counter.

The token request span has `auth.credential.kind`, `auth.tenant.source` (`attachment` or `conversation`), `auth.token.result` (`acquired`, `none`, or `failed`), and `auth.error.code` when Entra returns one.

The credentials gauge has one point for the bot's own tokens and one for file downloads, with `auth.credential.use` set to `main` or `sharepoint`, and `auth.credential.kind`. The main credential's kind can also be `client_secret`. A certificate also has `auth.certificate.source`: `pem`, `pfx`, or `base64`.

<!-- raw-attachment -->

```python
file = await ctx.files.first()

if file:
    # `raw` is the attachment as the platform sent it. Read the field you need
    # rather than logging it whole, because it holds the file's URLs.
    ctx.logger.debug("file attachment content type: %s", file.raw.content_type)
```
