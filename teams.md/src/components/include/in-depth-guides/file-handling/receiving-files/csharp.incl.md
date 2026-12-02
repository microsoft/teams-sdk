<!-- download-credential -->

Add a certificate or FIC entry to `AzureAd:ClientCredentials`. File downloads use the certificate and FIC entries in the order they're listed, and skip client secrets. With the secret listed first, as below, the bot keeps using it for everything else.

```json title="appsettings.json"
{
  "AzureAd": {
    "ClientId": "your-client-id-here",
    "TenantId": "your-tenant-id",
    "ClientCredentials": [
      {
        "SourceType": "ClientSecret",
        "ClientSecret": "your-client-secret-here"
      },
      {
        "SourceType": "Path",
        "CertificateDiskPath": "./certs/bot.pfx",
        "CertificatePassword": "your-certificate-password"
      }
    ]
  }
}
```

For FIC, add a managed identity entry instead. For a system-assigned identity, omit `ManagedIdentityClientId`:

```json title="appsettings.json"
{
  "AzureAd": {
    "ClientId": "your-client-id-here",
    "TenantId": "your-tenant-id",
    "ClientCredentials": [
      {
        "SourceType": "ClientSecret",
        "ClientSecret": "your-client-secret-here"
      },
      {
        "SourceType": "SignedAssertionFromManagedIdentity",
        "ManagedIdentityClientId": "your-managed-identity-client-id-here"
      }
    ]
  }
}
```

- `CertificateDiskPath` can point to a PFX file, or to a PEM file that holds the certificate and its private key. Set `CertificatePassword` only if the file is encrypted. An encrypted PEM key must be PKCS#8, which starts with `-----BEGIN ENCRYPTED PRIVATE KEY-----`. For any other encrypted PEM key, convert it to PKCS#8 or use a PFX file.
- Other certificate sources work too, such as `KeyVault`, `StoreWithThumbprint`, and `Base64Encoded`. See [Use certificates with Microsoft.Identity.Web](https://learn.microsoft.com/entra/msidweb/authentication/certificates).
- To send the certificate chain, for subject name and issuer authentication, set `"SendX5C": true` in `AzureAd`.
- A bot that authenticates with its own managed identity, with a `ClientId` and no `ClientCredentials`, needs nothing more.
- The older `Teams` configuration section holds only a client secret. To add one of these, move the bot's settings to `AzureAd`.

<!-- accessing-files -->

```csharp
teamsApp.OnMessage(async (context, cancellationToken) =>
{
    IList<IncomingFile> attached = await context.Files.ListAsync(cancellationToken);

    if (attached.Count == 0)
    {
        await context.ReplyAsync("Send me a file and I will read it.", cancellationToken);
        return;
    }

    string names = string.Join(", ", attached.Select(f => f.Name));
    await context.ReplyAsync($"You sent {attached.Count} file(s): {names}", cancellationToken);
});
```

<!-- first-file -->

```csharp
IncomingFile? file = await context.Files.FirstAsync(cancellationToken);

if (file is not null)
{
    await context.ReplyAsync($"Reading {file.Name}...", cancellationToken);
}
```

<!-- filter-by-style -->

```csharp
// Only files sent as file attachments
IList<IncomingFile> attachedFiles = await context.Files.ListAsync(
    new FileListOptions { AttachmentStyle = AttachmentStyle.File },
    cancellationToken);

// Only images pasted into the message
IList<IncomingFile> pastedImages = await context.Files.ListAsync(
    new FileListOptions { AttachmentStyle = AttachmentStyle.InlineImage },
    cancellationToken);
```

<!-- reading-download -->

```csharp
IncomingFile? file = await context.Files.FirstAsync(
    new FileListOptions { AttachmentStyle = AttachmentStyle.File },
    cancellationToken);

if (file is not null)
{
    DownloadedFile downloaded = await file.DownloadAsync(cancellationToken);

    await context.ReplyAsync($"Downloaded {downloaded.Filename} ({downloaded.Bytes.Length} bytes, {downloaded.ContentType})", cancellationToken);
}
```

<!-- reading-text -->

```csharp
IncomingFile? file = await context.Files.FirstAsync(
    new FileListOptions { AttachmentStyle = AttachmentStyle.File },
    cancellationToken);

if (file is not null)
{
    string contents = await file.TextAsync(cancellationToken: cancellationToken);
    await context.ReplyAsync($"The file starts with: {contents[..Math.Min(100, contents.Length)]}", cancellationToken);
}
```

<!-- saving-to-disk -->

```csharp
await file.SaveAsAsync("./downloads/report.pdf", cancellationToken);
```

<!-- streaming -->

```csharp
await using Stream stream = await file.StreamAsync(cancellationToken);

byte[] buffer = new byte[8192];
int read;
while ((read = await stream.ReadAsync(buffer, cancellationToken)) > 0)
{
    // process only the bytes read this iteration (e.g. pipe to a parser)
    ReadOnlyMemory<byte> chunk = buffer.AsMemory(0, read);
}
```

<!-- metadata-table -->

| Property | Description |
|---|---|
| `UniqueId` | The OneDrive/SharePoint drive-item id, when the platform provides it. Present only for files backed by ODSP storage. |
| `Name` | File name including its extension (e.g. `report.pdf`). |
| `Extension` | File extension without the dot (e.g. `pdf`), from the platform-supplied `fileType`. Absent when the platform omits it. |
| `AttachmentStyle` | How the file was attached: `AttachmentStyle.File` when sent as a file attachment, or `AttachmentStyle.InlineImage` when pasted into the message. |
| `ContentType` | The file's MIME type, when the source provides one. Always unset for file attachments received from a bot activity: the `file.download.info` attachment carries no MIME type, only the extension surfaced as `Extension`. To learn the type of the bytes you actually received, read `ContentType` on the downloaded file, which is resolved from the download response. For an inline image, see [Receiving Inline Images](./receiving-inline-images#how-pasted-images-are-named-and-typed). |
| `Scope` | The conversation scope the file arrived in (`personal`, `groupChat`, or `channel`). |
| `Source` | Where the SDK found the file. Currently always `botActivity`. |
| `ContentUrl` | A browsable link to the file in OneDrive/SharePoint, when known. Not a fetchable download URL. For an inline image, it is the image's Bot API location. |
| `Raw` | The original wire attachment (the metadata object, not the bytes) — see [Access the raw attachment](#access-the-raw-attachment). |

<!-- reusing-downloaded-file -->

```csharp
DownloadedFile downloaded = await file.DownloadAsync(cancellationToken);

string text = downloaded.Text();                               // decode as UTF-8
byte[] bytes = downloaded.Bytes;                               // the raw bytes
await downloaded.SaveAsAsync("./copy.bin", cancellationToken); // write to disk, no re-fetch
```

<!-- downloaded-table -->

| Property / method | Description |
|---|---|
| `Bytes` | The buffered file bytes as a `byte[]`. |
| `ContentType` | MIME type resolved from the download response header, or the incoming file's metadata type if the response omits one. Falls back to `application/octet-stream` when neither provides a type, so this is never empty. |
| `Filename` | The resolved file name. |
| `SourceUrl` | The URL the bytes were fetched from. |
| `Text(encoding?)` | Decode the bytes as UTF-8 (or a given encoding). Lossy; never throws. |
| `SaveAsAsync(path)` | Write the buffered bytes to a local path (no re-fetch). |

<!-- errors-import -->

```csharp
using Microsoft.Teams.Apps.Files;
```

<!-- errors-handling -->

```csharp
try
{
    DownloadedFile downloaded = await file.DownloadAsync(cancellationToken);
    // ...
}
catch (FileUrlExpiredException err) when (err.Reason == FileUrlExpiredReason.FirstFetch)
{
    await context.ReplyAsync("That file link has expired before it could be read.", cancellationToken);
}
catch (FileCredentialException err)
{
    await context.ReplyAsync($"Could not read that file as {err.Actor?.ToString() ?? "the identity used"}: no Graph credential was available.", cancellationToken);
}
catch (FileAccessException err)
{
    await context.ReplyAsync($"Could not read that file as {err.Actor?.ToString() ?? "the identity used"}: the service returned {err.Status}.", cancellationToken);
}
catch (InlineImageTransformationException)
{
    await context.ReplyAsync("That pasted image cannot be downloaded. Try sending it as a file attachment instead.", cancellationToken);
}
catch (InlineImageAccessException err)
{
    await context.ReplyAsync($"Could not read that pasted image as {err.Actor?.ToString() ?? "the identity used"}: the service returned {err.Status}.", cancellationToken);
}
catch (FileScopeNotSupportedException err)
{
    await context.ReplyAsync($"Downloading files from {err.Scope} conversations is not supported yet.", cancellationToken);
}
catch (FileSharePointTokenException err)
{
    // No request was sent. err.Reason says what to fix in the bot's download credential.
    await context.ReplyAsync($"Could not download that file: the bot has no SharePoint token ({err.Reason}).", cancellationToken);
}
catch (FileDownloadException err) when (err.Reason == FileDownloadReason.Throttled)
{
    await context.ReplyAsync("The file service is busy. Try again later.", cancellationToken);
}
catch (FileDownloadException err)
{
    // FileDownloadException derives from HttpRequestException, so catch it before any HttpRequestException.
    await context.ReplyAsync($"Could not download that file: the service returned {err.Status}.", cancellationToken);
}
catch (FileException)
{
    // A download URL that isn't on SharePoint or OneDrive lands here, and so does any future inbound-file failure.
    await context.ReplyAsync("That file could not be read.", cancellationToken);
}
```

<!-- telemetry -->

The SDK records downloads under the sources and meters that the setup in [OpenTelemetry](../observability/opentelemetry) registers, and that page lists the spans and metrics. A download from a file's download URL is a `files.download` span. Its SharePoint token request is a child `auth.outbound` span.

The download span and the `teams.files.download.requests` counter have these attributes:

| Attribute | Values |
|---|---|
| `files.download.token` | `sent` or `not_sent` |
| `files.download.stopped` | Whether the download stopped before sending a request |
| `files.download.no_token_reason` | `no_credential`, `credential_failed`, `client_secret_token`, or `unexpected_activity` |
| `files.download.url.pre_authorized` | Whether the URL is pre-authorized, so it works without a token |
| `files.download.url.expired` | After a `401` or `403`, whether the link had expired: `true`, `false`, or `unknown` when the SDK can't tell. `true` is reported as an expired link, and so is `unknown` when no token was sent. |
| `files.download.error_reason` | `expired`, `refused`, `not_found`, `throttled`, `failed`, `network` when no response arrived, or `cancelled` when the download was cancelled |
| `auth.credential.kind` | `certificate`, `federated_identity`, `managed_identity`, `agentic_app` (an agentic app instance's own token), or `none` |
| `http.response.status_code` | The response's status |

The download span also has `files.download.error_code`, the service's error code when the response gives one.

On an agentic user's turn, the file is read through Graph, which has no download span and isn't counted in the requests counter.

The token request span has `auth.credential.kind`, `auth.tenant.source` (`attachment` or `conversation`), `auth.token.result` (`acquired`, `none`, or `failed`), and `auth.error.code` when Entra returns one. It also has `auth.token.cached_secret_dropped` when the SDK dropped a cached token issued for a client secret and requested a new one.

The `teams.auth.credentials` gauge has one point for the bot's own tokens and one for file downloads, with `auth.credential.use` set to `main` or `sharepoint`, and `auth.credential.kind`. The main credential's kind can also be `client_secret`. A certificate also has `auth.certificate.source`: `pem`, `pfx`, `base64`, `store`, `key_vault`, or `other`.

<!-- raw-attachment -->

```csharp
using Microsoft.Teams.Apps.Schema;

IncomingFile? file = await context.Files.FirstAsync(cancellationToken);

if (file?.Raw is TeamsAttachment attachment)
{
    // `Raw` is the attachment as the platform sent it. Read the field you need
    // rather than logging or replying with it whole, because it holds the file's URLs.
    await context.ReplyAsync($"Attachment content type: {attachment.ContentType}", cancellationToken);
}
```
