using Microsoft.Bot.Builder;
using Microsoft.Bot.Connector.Authentication;
using Microsoft.Bot.Schema;
using Microsoft.Extensions.Configuration;
using Microsoft.Rest;
using Microsoft.Teams.AI.Application;
using Microsoft.Teams.AI.State;
using Moq;
using Newtonsoft.Json.Linq;
using System.Net;
using System.Net.Http.Headers;

namespace Microsoft.Teams.AI.Tests.Application
{
    public class TeamsAttachmentDownloaderTests
    {
        private const string Media = "https://smba.trafficmanager.net/v3/attachments/id/views/original";
        private const string Custom = "https://files.example/file";
        private const string Document = "application/vnd.microsoft.teams.file.download.info";

        [Fact]
        public async Task OnlyTrustedMediaGetsToken()
        {
            using DownloadFixture fixture = new();
            List<InputFile> files = await fixture.Download(Attachment(Custom), Attachment(Media), Attachment("http://localhost/file"));
            Assert.Equal(new string?[] { null, "Bearer fake-token", null }, fixture.Handler.Requests.Select(r => r.Authorization));
            Assert.Equal(3, files.Count);
            fixture.VerifyCredentialCalls(1);
        }

        [Theory]
        [InlineData(Media, Custom, null)]
        [InlineData(Custom, Media, "Bearer fake-token")]
        public async Task ClassifiesActualDownloadUrl(string contentUrl, string downloadUrl, string? authorization)
        {
            using DownloadFixture fixture = new();
            Attachment attachment = Attachment(contentUrl);
            attachment.Content = JObject.FromObject(new { downloadUrl });
            List<InputFile> files = await fixture.Download(attachment);
            Assert.Equal(downloadUrl, fixture.Handler.Requests.Single().Url);
            Assert.Equal(authorization, fixture.Handler.Requests.Single().Authorization);
            Assert.Equal(contentUrl, files.Single().ContentUrl);
            Assert.Equal("file.png", files.Single().Filename);
            Assert.Equal("image/png", files.Single().ContentType);
        }

        [Fact]
        public async Task TokenFollowsActivityServiceUrl()
        {
            const string tenantMedia = "https://smba.trafficmanager.net/amer/72f988bf-86f1-41af-91ab-2d7cd011db47/v3/attachments/id/views/original";
            using DownloadFixture fixture = new() { ServiceUrl = "https://smba.trafficmanager.net/amer/72f988bf-86f1-41af-91ab-2d7cd011db47/" };
            await fixture.Download(Attachment(Media), Attachment(tenantMedia));
            fixture.ServiceUrl = null;
            await fixture.Download(Attachment(Media));
            Assert.Equal(new string?[] { null, "Bearer fake-token", null }, fixture.Handler.Requests.Select(r => r.Authorization));
        }

        [Fact]
        public async Task DocumentsNeverGetToken()
        {
            using DownloadFixture fixture = new();
            await fixture.Download(Attachment(Media, Document));
            Assert.Null(fixture.Handler.Requests.Single().Authorization);
            fixture.VerifyCredentialCalls(0);
        }

        [Fact]
        public async Task MixedBatchAndNextInvocationAreIsolated()
        {
            using DownloadFixture fixture = new();
            List<InputFile> files = await fixture.Download(Attachment(Media, Document), Attachment(Media),
                Attachment(Custom), Attachment("http://localhost/file"),
                new Attachment { ContentType = "image/png", Content = new byte[] { 1 } }, Attachment(Media));
            await fixture.Download(Attachment(Custom));
            Assert.Equal(new string?[] { null, "Bearer fake-token", null, null, "Bearer fake-token", null }, fixture.Handler.Requests.Select(r => r.Authorization));
            Assert.Equal(new string?[] { Media, Media, Custom, "http://localhost/file", null, Media }, files.Select(f => f.ContentUrl));
            fixture.VerifyCredentialCalls(1);
            await fixture.Download(Attachment(Media));
            fixture.VerifyCredentialCalls(2);
        }

        [Fact]
        public async Task CustomClientFailsBeforeCredentialAcquisition()
        {
            using DownloadFixture fixture = new(sdkControlled: false);
            InvalidOperationException error = await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Download(Attachment(Media)));
            Assert.Contains("custom HttpClient", error.Message);
            fixture.VerifyCredentialCalls(0);
            Assert.Empty(fixture.Handler.Requests);
            Assert.False(fixture.Handler.Disposed);
        }

        [Fact]
        public async Task DisabledAuthAllowsCustomClient()
        {
            using DownloadFixture fixture = new(sdkControlled: false, disabledAuth: true);
            await fixture.Download(Attachment(Media));
            Assert.Null(fixture.Handler.Requests.Single().Authorization);
            fixture.VerifyCredentialCalls(0);
        }

        [Fact]
        public async Task SuppliedClientOwnsAnonymousRedirects()
        {
            using DownloadFixture fixture = new(sdkControlled: false);
            fixture.Handler.Responses.Enqueue(Redirect(302, Media));
            Assert.Empty(await fixture.Download(Attachment(Custom)));
            Assert.Single(fixture.Handler.Requests);
            fixture.VerifyCredentialCalls(0);
        }

        [Fact]
        public async Task BlankEnabledAuthTokenFailsBeforeRequest()
        {
            using DownloadFixture fixture = new(token: " ");
            await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Download(Attachment(Media)));
            Assert.Empty(fixture.Handler.Requests);
        }

        [Fact]
        public async Task CredentialFailuresPropagate()
        {
            using DownloadFixture fixture = new();
            fixture.Authenticator.Setup(c => c.GetTokenAsync(It.IsAny<bool>())).ThrowsAsync(new InvalidOperationException("credential failure"));
            await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Download(Attachment(Media)));
            Assert.Empty(fixture.Handler.Requests);
        }

        [Theory]
        [InlineData("/v3/attachments/next/views/original", "Bearer fake-token")]
        [InlineData("/other", null)]
        [InlineData("https://smba.infra.gov.teams.microsoft.us/v3/attachments/id/views/original", null)]
        [InlineData("https://smba.trafficmanager.net:444/v3/attachments/id/views/original", null)]
        [InlineData("http://smba.trafficmanager.net/v3/attachments/id/views/original", null)]
        [InlineData(Custom, null)]
        public async Task RedirectsKeepTokenOnlyAtOriginalMediaOrigin(string location, string? authorization)
        {
            using DownloadFixture fixture = new();
            fixture.Handler.Responses.Enqueue(Redirect(302, location));
            await fixture.Download(Attachment(Media));
            Assert.Equal(new string?[] { "Bearer fake-token", authorization }, fixture.Handler.Requests.Select(r => r.Authorization));
        }

        [Fact]
        public async Task NeverRestoresRedirectCredentials()
        {
            using DownloadFixture fixture = new();
            fixture.Handler.Responses.Enqueue(Redirect(302, Custom));
            fixture.Handler.Responses.Enqueue(Redirect(302, Media));
            await fixture.Download(Attachment(Media));
            Assert.Equal(new string?[] { "Bearer fake-token", null, null }, fixture.Handler.Requests.Select(r => r.Authorization));
        }

        [Fact]
        public async Task AnonymousRedirectsCannotGainToken()
        {
            using DownloadFixture fixture = new();
            fixture.Handler.Responses.Enqueue(Redirect(302, Media));
            await fixture.Download(Attachment(Custom));
            Assert.Equal(new string?[] { null, null }, fixture.Handler.Requests.Select(r => r.Authorization));
            fixture.VerifyCredentialCalls(0);
        }

        [Theory]
        [InlineData(301)]
        [InlineData(302)]
        [InlineData(303)]
        [InlineData(307)]
        [InlineData(308)]
        public async Task FollowsSupportedRedirects(int status)
        {
            using DownloadFixture fixture = new();
            fixture.Handler.Responses.Enqueue(Redirect(status, "/v3/attachments/next/views/original"));
            await fixture.Download(Attachment(Media));
            Assert.Equal(2, fixture.Handler.Requests.Count);
        }

        [Theory]
        [InlineData(300, "/next", false)]
        [InlineData(304, "/next", false)]
        [InlineData(305, "/next", false)]
        [InlineData(306, "/next", false)]
        [InlineData(302, null, false)]
        [InlineData(302, "", false)]
        [InlineData(302, "http://[", false)]
        [InlineData(302, "file:///tmp/file", false)]
        [InlineData(302, "/one", true)]
        public async Task RejectsInvalidRedirectsWithoutLeakingUrls(int status, string? location, bool duplicate)
        {
            using DownloadFixture fixture = new();
            HttpResponseMessage response = Redirect(status, location);
            if (duplicate)
            {
                response.Headers.TryAddWithoutValidation("Location", "/two?signed=secret-value");
            }
            fixture.Handler.Responses.Enqueue(response);
            InvalidOperationException error = await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Download(Attachment(Media + "?signed=secret-value")));
            Assert.DoesNotContain("secret-value", error.Message);
            Assert.DoesNotContain("fake-token", error.Message);
            Assert.Single(fixture.Handler.Requests);
        }

        [Fact]
        public async Task CapsRedirectsAtFiveAndDisposesResponses()
        {
            using DownloadFixture fixture = new();
            List<TrackedContent> contents = new();
            for (int i = 0; i < 6; i++)
            {
                HttpResponseMessage response = Redirect(302, Media);
                TrackedContent content = new();
                contents.Add(content);
                response.Content = content;
                fixture.Handler.Responses.Enqueue(response);
            }
            await Assert.ThrowsAsync<InvalidOperationException>(() => fixture.Download(Attachment(Media)));
            Assert.Equal(6, fixture.Handler.Requests.Count);
            Assert.All(contents, content => Assert.True(content.Disposed));
        }

        [Fact]
        public async Task PreservesFinalStatusAndDisposesContent()
        {
            using DownloadFixture fixture = new();
            TrackedContent content = new();
            fixture.Handler.Responses.Enqueue(new HttpResponseMessage(HttpStatusCode.NotFound) { Content = content });
            Assert.Empty(await fixture.Download(Attachment(Custom)));
            Assert.True(content.Disposed);
        }

        [Fact]
        public async Task ForwardsCancellation()
        {
            using DownloadFixture fixture = new();
            using CancellationTokenSource source = new();
            source.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => fixture.DownloadWithCancellation(source.Token, Attachment(Custom)));
            fixture.VerifyCredentialCalls(0);
        }

        [Fact]
        public async Task PreservesGovernmentCredentialArguments()
        {
            using DownloadFixture fixture = new(government: true);
            await fixture.Download(Attachment(Media));
            fixture.Factory.Verify(f => f.CreateCredentialsAsync("bot", GovernmentAuthenticationConstants.ToChannelFromBotOAuthScope,
                "https://login.microsoftonline.us/botframework.us", true, It.IsAny<CancellationToken>()), Times.Once);
        }

        private static Attachment Attachment(string url, string contentType = "image/png") =>
            new() { ContentUrl = url, ContentType = contentType, Name = "file.png" };

        private static HttpResponseMessage Redirect(int status, string? location)
        {
            HttpResponseMessage response = new((HttpStatusCode)status);
            if (location != null)
            {
                response.Headers.TryAddWithoutValidation("Location", location);
            }
            return response;
        }

        private sealed record CapturedRequest(string Url, string? Authorization);

        private sealed class CaptureHandler : HttpMessageHandler
        {
            public List<CapturedRequest> Requests { get; } = new();
            public Queue<HttpResponseMessage> Responses { get; } = new();
            public bool Disposed { get; private set; }

            protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            {
                cancellationToken.ThrowIfCancellationRequested();
                Requests.Add(new(request.RequestUri!.AbsoluteUri, request.Headers.Authorization?.ToString()));
                return Task.FromResult(Responses.Count > 0 ? Responses.Dequeue() :
                    new HttpResponseMessage(HttpStatusCode.OK) { Content = new TrackedContent() });
            }

            protected override void Dispose(bool disposing)
            {
                Disposed = true;
                base.Dispose(disposing);
            }
        }

        private sealed class TrackedContent : ByteArrayContent
        {
            public bool Disposed { get; private set; }

            public TrackedContent() : base(new byte[] { 1 })
            {
                Headers.ContentType = new MediaTypeHeaderValue("image/jpeg");
            }

            protected override void Dispose(bool disposing)
            {
                Disposed = true;
                base.Dispose(disposing);
            }
        }

        private sealed class TestCredentials : AppCredentials
        {
            private readonly IAuthenticator _authenticator;

            public TestCredentials(IAuthenticator authenticator) : base(null, null, null, null)
            {
                _authenticator = authenticator;
            }

            protected override Lazy<IAuthenticator> BuildIAuthenticator() => new(() => _authenticator);
        }

        private sealed class DownloadFixture : IDisposable
        {
            public Mock<ServiceClientCredentialsFactory> Factory { get; } = new();
            public Mock<IAuthenticator> Authenticator { get; } = new();
            public CaptureHandler Handler { get; } = new();
            private readonly HttpClient _client;
            private readonly TeamsAdapter _adapter;
            private readonly TeamsAttachmentDownloader<TurnState> _downloader;

            public DownloadFixture(bool sdkControlled = true, bool disabledAuth = false, string token = "fake-token", bool government = false)
            {
                Authenticator.Setup(c => c.GetTokenAsync(It.IsAny<bool>())).ReturnsAsync(new AuthenticatorResult { AccessToken = token });
                Factory.Setup(f => f.IsAuthenticationDisabledAsync(It.IsAny<CancellationToken>())).ReturnsAsync(disabledAuth);
                Factory.Setup(f => f.CreateCredentialsAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), It.IsAny<bool>(), It.IsAny<CancellationToken>()))
                    .ReturnsAsync(new TestCredentials(Authenticator.Object));
                Dictionary<string, string?> configuration = new();
                if (government)
                {
                    configuration["ToChannelFromBotLoginUrl"] = "https://login.microsoftonline.us/botframework.us";
                }
                _adapter = new TeamsAdapter(new ConfigurationBuilder().AddInMemoryCollection(configuration).Build(), Factory.Object);
                _client = new HttpClient(Handler);
                TeamsAttachmentDownloaderOptions options = new("bot", _adapter);
                _downloader = sdkControlled ? new(options, _client, true) : new(options, _client);
            }

            public string? ServiceUrl { get; set; } = "https://smba.trafficmanager.net/";

            public Task<List<InputFile>> Download(params Attachment[] attachments) =>
                DownloadWithCancellation(CancellationToken.None, attachments);

            public Task<List<InputFile>> DownloadWithCancellation(CancellationToken cancellationToken, params Attachment[] attachments) =>
                _downloader.DownloadFilesAsync(new TurnContext(_adapter, new Activity { Attachments = attachments.ToList(), ServiceUrl = ServiceUrl }), new TurnState(), cancellationToken);

            public void VerifyCredentialCalls(int count) =>
                Factory.Verify(f => f.CreateCredentialsAsync(It.IsAny<string>(), It.IsAny<string>(), It.IsAny<string>(), true, It.IsAny<CancellationToken>()), Times.Exactly(count));

            public void Dispose() => _client.Dispose();
        }
    }
}