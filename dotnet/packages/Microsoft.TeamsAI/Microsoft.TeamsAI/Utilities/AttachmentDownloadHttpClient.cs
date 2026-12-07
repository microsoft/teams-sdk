namespace Microsoft.Teams.AI.Utilities
{
    internal static class AttachmentDownloadHttpClient
    {
        internal static HttpClient Instance { get; } = new(new HttpClientHandler { AllowAutoRedirect = false });
    }
}