using Microsoft.Bot.Builder;
using Microsoft.Bot.Connector.Authentication;
using Microsoft.Bot.Schema;
using Microsoft.Rest;
using Microsoft.Teams.AI.State;
using Microsoft.Teams.AI.Utilities;
using Newtonsoft.Json.Linq;

namespace Microsoft.Teams.AI.Application
{
    /// <summary>
    /// Downloads attachments from Teams using the Bot access token.
    /// </summary>
    /// <typeparam name="TState"></typeparam>
    public class TeamsAttachmentDownloader<TState> : IInputFileDownloader<TState> where TState : TurnState, new()
    {
        private TeamsAttachmentDownloaderOptions _options;
        private HttpClient _httpClient;
        private readonly bool _isSdkControlledClient;


        /// <summary>
        /// Creates the TeamsAttachmentDownloader
        /// </summary>
        /// <param name="options">The options</param>
        /// <param name="httpClient">Optional. The http client</param>
        /// <exception cref="ArgumentException"></exception>
        public TeamsAttachmentDownloader(TeamsAttachmentDownloaderOptions options, HttpClient? httpClient = null)
            : this(options, httpClient ?? AttachmentDownloadHttpClient.Instance, httpClient == null)
        {
        }

        internal TeamsAttachmentDownloader(TeamsAttachmentDownloaderOptions options, HttpClient httpClient, bool isSdkControlledClient)
        {
            this._options = options;
            this._httpClient = httpClient;
            this._isSdkControlledClient = isSdkControlledClient;

            if (this._options.Adapter.CredentialsFactory == null)
            {
                throw new ArgumentException("The credentials factory is not set in the adapter");
            }
        }

        /// <inheritdoc />
        public async Task<List<InputFile>> DownloadFilesAsync(ITurnContext turnContext, TState turnState, CancellationToken cancellationToken = default)
        {
            // Filter out HTML attachments
            IEnumerable<Attachment>? attachments = turnContext.Activity.Attachments?.Where((a) => !a.ContentType.StartsWith("text/html"));
            if (attachments == null || !attachments.Any())
            {
                return new List<InputFile>();
            }

            string? accessToken = null;
            async Task<string> GetAccessToken(CancellationToken token)
            {
                if (accessToken != null)
                {
                    return accessToken;
                }
                if (await this._options.Adapter.CredentialsFactory!.IsAuthenticationDisabledAsync(token))
                {
                    return accessToken = "";
                }
                if (!this._isSdkControlledClient)
                {
                    throw new InvalidOperationException("Authenticated attachment downloads cannot use a custom HttpClient. Construct the downloader without a custom HttpClient.");
                }
                string result = await _GetAccessTokenAsync(token);
                if (string.IsNullOrWhiteSpace(result))
                {
                    throw new InvalidOperationException("Attachment authentication returned an empty bot token.");
                }
                return accessToken = result;
            }

            List<InputFile> files = new();

            foreach (Attachment attachment in attachments)
            {
                InputFile? file = await _DownloadFile(attachment, turnContext.Activity.ServiceUrl, GetAccessToken, cancellationToken);
                if (file != null)
                {
                    files.Add(file);
                }
            }

            return files;
        }


        private async Task<InputFile?> _DownloadFile(Attachment attachment, string? serviceUrl, Func<CancellationToken, Task<string>> getAccessToken, CancellationToken cancellationToken)
        {
            string? name = attachment.Name;

            if (attachment.ContentUrl != null && (attachment.ContentUrl.StartsWith("https://") || attachment.ContentUrl.StartsWith("http://localhost")))
            {
                // Get downloadable content link
                string? downloadUrl = (attachment.Content as JObject)?.Value<string>("downloadUrl");
                if (downloadUrl == null)
                {
                    downloadUrl = attachment.ContentUrl;
                }

                string? origin = attachment.ContentType == "application/vnd.microsoft.teams.file.download.info"
                    ? null : AttachmentTokenPolicy.GetTrustedMediaOrigin(downloadUrl, serviceUrl);
                string accessToken = origin != null ? await getAccessToken(cancellationToken) : "";

                for (int redirects = 0; ; redirects++)
                {
                    using HttpRequestMessage request = new(HttpMethod.Get, downloadUrl);
                    if (accessToken.Length > 0)
                    {
                        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", accessToken);
                    }

                    using HttpResponseMessage response = await _httpClient.SendAsync(request, cancellationToken).ConfigureAwait(false);
                    int status = (int)response.StatusCode;
                    if (this._isSdkControlledClient && status >= 300 && status < 400)
                    {
                        if (status != 301 && status != 302 && status != 303 && status != 307 && status != 308)
                        {
                            throw new InvalidOperationException("Unsupported attachment redirect response.");
                        }
                        if (redirects >= 5)
                        {
                            throw new InvalidOperationException("Attachment redirect limit exceeded.");
                        }
                        string[] locations = response.Headers.TryGetValues("Location", out IEnumerable<string>? values)
                            ? values.ToArray() : Array.Empty<string>();
                        if (locations.Length != 1 || string.IsNullOrWhiteSpace(locations[0]) ||
                            locations[0].Any(c => char.IsControl(c) || char.IsWhiteSpace(c)) || locations[0].Contains("\\") ||
                            !Uri.TryCreate(new Uri(downloadUrl), locations[0], out Uri? next) ||
                            (next.Scheme != Uri.UriSchemeHttps && next.Scheme != Uri.UriSchemeHttp))
                        {
                            throw new InvalidOperationException("Invalid attachment redirect location.");
                        }
                        downloadUrl = next.OriginalString;
                        if (AttachmentTokenPolicy.GetTrustedMediaOrigin(downloadUrl, serviceUrl) != origin)
                        {
                            accessToken = "";
                        }
                        continue;
                    }

                    // Failed to download file
                    if (!response.IsSuccessStatusCode)
                    {
                        return null;
                    }

                    // Convert to a buffer
                    byte[] content = await response.Content.ReadAsByteArrayAsync();

                    // Fixup content type
                    string contentType = response.Content.Headers.ContentType.MediaType;
                    if (contentType.StartsWith("image/"))
                    {
                        contentType = "image/png";
                    }

                    return new InputFile(new BinaryData(content), contentType)
                    {
                        ContentUrl = attachment.ContentUrl,
                        Filename = name
                    };
                }
            }
            else
            {
                return new InputFile(new BinaryData(attachment.Content), attachment.ContentType)
                {
                    ContentUrl = attachment.ContentUrl,
                    Filename = name
                };
            }
        }


        private async Task<string> _GetAccessTokenAsync(CancellationToken cancellationToken = default)
        {
            // Normalize the ToChannelFromBotLoginUrlPrefix (and use a default value when it is undefined).
            // If non-public (specific tenant) login URL is to be used, make sure the full url including tenant ID is provided to TeamsAdapter on setup.
            string? toChannelFromBotLoginUrl = this._options.Adapter.Configuration?.GetSection("ToChannelFromBotLoginUrl")?.Value;
            if (toChannelFromBotLoginUrl == null)
            {
                toChannelFromBotLoginUrl = string.Format(AuthenticationConstants.ToChannelFromBotLoginUrlTemplate, AuthenticationConstants.DefaultChannelAuthTenant);
            }

            string? audience = this._options.Adapter.Configuration?.GetSection("ToChannelFromBotOAuthScope")?.Value;

            string ToChannelFromBotLoginUrlPrefix = "https://login.microsoftonline.com/";
            string ToChannelFromBotLoginUrlPrefixGov = "https://login.microsoftonline.us/";

            // If there is no toChannelFromBotLoginUrl set on the provided configuration, or it starts with 'https://login.microsoftonline.com/', the bot is operating in Public Azure.
            // So we use the Public Azure audience or the specified audience.
            if (toChannelFromBotLoginUrl.StartsWith(ToChannelFromBotLoginUrlPrefix))
            {
                audience ??= AuthenticationConstants.ToChannelFromBotOAuthScope;
            }
            else if (toChannelFromBotLoginUrl.StartsWith(ToChannelFromBotLoginUrlPrefixGov))
            {
                audience ??= GovernmentAuthenticationConstants.ToChannelFromBotOAuthScope;
            }

            ServiceClientCredentials appCreds = await this._options.Adapter.CredentialsFactory!.CreateCredentialsAsync(
                this._options.BotAppId,
                audience,
                toChannelFromBotLoginUrl,
                true,
                cancellationToken
            );

            return await ((AppCredentials)appCreds).GetTokenAsync();
        }
    }

    /// <summary>
    /// The TeamsAttachmentDownloader options
    /// </summary>
    public class TeamsAttachmentDownloaderOptions
    {
        /// <summary>
        /// The bot app id.
        /// </summary>
        public string BotAppId { get; set; } = string.Empty;

        /// <summary>
        /// The bot app password.
        /// </summary>
        public TeamsAdapter Adapter { get; set; }

        /// <summary>
        /// The constructor.
        /// </summary>
        /// <param name="botAppId">The bot's application id.</param>
        /// <param name="adapter">The teams adapter</param>
        public TeamsAttachmentDownloaderOptions(string botAppId, TeamsAdapter adapter)
        {
            BotAppId = botAppId;
            Adapter = adapter;
        }
    }
}