<!-- download-credential -->

The SDK uses the first of these settings that's set:

1. `MANAGED_IDENTITY_CLIENT_ID`: a managed identity. Set it to the `CLIENT_ID` value when the bot's app is itself a user-assigned managed identity. Set it to another managed identity's client ID, or to `system` for the system-assigned identity, to use that managed identity through a federated identity credential (FIC).
2. A certificate: `CLIENT_CERTIFICATE_PATH`, a PEM or PFX file, or `CLIENT_CERTIFICATE_BASE64`, a base64-encoded PFX. If both are set, the path is used. Set `CLIENT_CERTIFICATE_PASSWORD` if the key or the PFX is encrypted. A PFX certificate, including `CLIENT_CERTIFICATE_BASE64`, needs the `node-forge` package: run `npm install node-forge`. A PEM file doesn't.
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
- In code, these are the `managedIdentityClientId`, `clientCertificatePath`, `clientCertificateBase64`, `clientCertificatePassword`, `sendX5C`, and `token` options.

<!-- accessing-files -->

```typescript
app.on('message', async ({ files, send }) => {
  const attached = await files.list();

  if (attached.length === 0) {
    await send('Send me a file and I will read it.');
    return;
  }

  await send(`You sent ${attached.length} file(s): ${attached.map((f) => f.name).join(', ')}`);
});
```

<!-- first-file -->

```typescript
const file = await files.first();

if (file) {
  await send(`Reading ${file.name}...`);
}
```

<!-- filter-by-style -->

```typescript
// Only files sent as file attachments
const attachedFiles = await files.list({ attachmentStyle: 'file' });

// Only images pasted into the message
const pastedImages = await files.list({ attachmentStyle: 'inlineImage' });
```

<!-- reading-download -->

```typescript
const file = await files.first({ attachmentStyle: 'file' });

if (file) {
  const downloaded = await file.download();

  await send(`Downloaded ${downloaded.filename} (${downloaded.bytes.length} bytes, ${downloaded.contentType})`);
}
```

<!-- reading-text -->

```typescript
const file = await files.first({ attachmentStyle: 'file' });

if (file) {
  const contents = await file.text();
  await send(`The file starts with: ${contents.slice(0, 100)}`);
}
```

<!-- saving-to-disk -->

```typescript
await file.saveAs('./downloads/report.pdf');
```

<!-- streaming -->

```typescript
const stream = await file.stream();

for await (const chunk of stream) {
  // process each chunk (e.g. pipe to a parser)
}
```

<!-- metadata-table -->

| Property | Description |
|---|---|
| `uniqueId` | The OneDrive/SharePoint drive-item id, when the platform provides it. Present only for files backed by ODSP storage. |
| `name` | File name including its extension (e.g. `report.pdf`). |
| `extension` | File extension without the dot (e.g. `pdf`), from the platform-supplied `fileType`. Absent when the platform omits it. |
| `attachmentStyle` | How the file was attached: `'file'` when sent as a file attachment, or `'inlineImage'` when pasted into the message. |
| `contentType` | The file's MIME type, when the source provides one. Always unset for file attachments received from a bot activity: the `file.download.info` attachment carries no MIME type, only the extension surfaced as `extension`. To learn the type of the bytes you actually received, read `contentType` on the downloaded file, which is resolved from the download response. For an inline image, see [Receiving Inline Images](./receiving-inline-images#how-pasted-images-are-named-and-typed). |
| `scope` | The conversation scope the file arrived in (`personal`, `groupChat`, or `channel`). |
| `source` | Where the SDK found the file. Currently always `botActivity`. |
| `contentUrl` | A browsable link to the file in OneDrive/SharePoint, when known. Not a fetchable download URL. For an inline image, it is the image's Bot API location. |
| `raw` | The original wire attachment (the metadata object, not the bytes) — see [Access the raw attachment](#access-the-raw-attachment). |

<!-- reusing-downloaded-file -->

```typescript
const downloaded = await file.download();

const text = downloaded.text();          // decode as UTF-8
const buffer = downloaded.arrayBuffer(); // the raw bytes
await downloaded.saveAs('./copy.bin');   // write to disk, no re-fetch
```

<!-- downloaded-table -->

| Property / method | Description |
|---|---|
| `bytes` | The buffered file bytes as a `Uint8Array`. |
| `contentType` | MIME type resolved from the download response header, or the incoming file's metadata type if the response omits one. Falls back to `application/octet-stream` when neither provides a type, so this is never empty. |
| `filename` | The resolved file name. |
| `sourceUrl` | The URL the bytes were fetched from. |
| `text(encoding?)` | Decode the bytes as UTF-8 (or a given encoding). Lossy; never throws. |
| `arrayBuffer()` | Return the bytes as an `ArrayBuffer`. |
| `saveAs(path)` | Write the buffered bytes to a local path (no re-fetch). |

<!-- errors-import -->

```typescript
import {
  FileAccessError,
  FileCredentialError,
  FileDownloadError,
  FileError,
  FileScopeNotSupportedError,
  FileSharePointTokenError,
  FileUrlExpiredError,
  InlineImageAccessError,
  InlineImageTransformationError,
} from '@microsoft/teams.apps';
```

<!-- errors-handling -->

```typescript
try {
  const downloaded = await file.download();
  // ...
} catch (err) {
  if (err instanceof FileUrlExpiredError && err.reason === 'firstFetch') {
    await send('That file link has expired before it could be read.');
  } else if (err instanceof FileCredentialError) {
    await send(`Could not read that file as ${err.actor ?? 'the identity used'}: no Graph credential was available.`);
  } else if (err instanceof FileAccessError) {
    await send(`Could not read that file as ${err.actor ?? 'the identity used'}: the service returned ${err.status}.`);
  } else if (err instanceof InlineImageTransformationError) {
    await send('That pasted image cannot be downloaded. Try sending it as a file attachment instead.');
  } else if (err instanceof InlineImageAccessError) {
    await send(`Could not read that pasted image as ${err.actor ?? 'the identity used'}: the service returned ${err.status}.`);
  } else if (err instanceof FileScopeNotSupportedError) {
    await send(`Downloading files from ${err.scope} conversations is not supported yet.`);
  } else if (err instanceof FileSharePointTokenError) {
    // No request was sent. `err.reason` says what to fix in the bot's download credential.
    await send(`Could not download that file: the bot has no SharePoint token (${err.reason}).`);
  } else if (err instanceof FileDownloadError && err.reason === 'throttled') {
    await send('The file service is busy. Try again later.');
  } else if (err instanceof FileDownloadError) {
    await send(`Could not download that file: the service returned ${err.status}.`);
  } else if (err instanceof FileError) {
    // A download URL that isn't on SharePoint or OneDrive lands here, and so does any future inbound-file failure.
    await send('That file could not be read.');
  }
}
```

<!-- telemetry -->

The SDK records downloads with the OpenTelemetry API, through a tracer and a meter named `Microsoft.Teams.Apps`. It records nothing until your app registers global tracer and meter providers with exporters, for example with `@opentelemetry/sdk-node`.

| Name | Type | What it records |
|---|---|---|
| `microsoft.teams.files.download` | Span | A download from a file's download URL |
| `microsoft.teams.auth.outbound` | Span | The SharePoint token request, as a child of the download span |
| `microsoft.teams.files.download.requests` | Counter | Requests sent to a download URL, plus downloads stopped without a SharePoint token |
| `microsoft.teams.auth.credentials` | Gauge | At startup, the kinds of credential the bot uses for its own tokens and for file downloads |
| `microsoft.teams.auth.app_token.client_secret_sharepoint` | Counter | Tokens issued for a client secret that `getAppToken()` returned for a SharePoint scope |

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

```typescript
import { Attachment } from '@microsoft/teams.api';

const file = await files.first();

if (file) {
  // `raw` is the attachment as the platform sent it. Read the field you need
  // rather than logging it whole, because it holds the file's URLs.
  const attachment = file.raw as Attachment;
  log.debug(`file attachment content type: ${attachment.contentType}`);
}
```
