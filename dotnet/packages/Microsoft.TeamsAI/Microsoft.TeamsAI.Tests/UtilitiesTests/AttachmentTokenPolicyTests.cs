using Microsoft.Teams.AI.Utilities;
using Newtonsoft.Json;

namespace Microsoft.Teams.AI.Tests.UtilitiesTests
{
    public class AttachmentTokenPolicyTests
    {
        public static IEnumerable<object?[]> CredentialCases()
        {
            string json = File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "attachment-token-policy.json"));
            CredentialFixture fixture = JsonConvert.DeserializeObject<CredentialFixture>(json)!;
            return fixture.Cases.Select(item => new object?[] { item.Name, item.ServiceUrl, item.Url, item.ExpectedOrigin });
        }

        [Theory]
        [MemberData(nameof(CredentialCases))]
        public void MatchesSharedCredentialCases(string name, string? serviceUrl, string url, string? expectedOrigin)
        {
            Assert.True(expectedOrigin == AttachmentTokenPolicy.GetTrustedMediaOrigin(url, serviceUrl), name);
        }

        private sealed class CredentialFixture
        {
            public List<CredentialCase> Cases { get; set; } = new();
        }

        private sealed class CredentialCase
        {
            public string Name { get; set; } = "";
            public string? ServiceUrl { get; set; }
            public string Url { get; set; } = "";
            public string? ExpectedOrigin { get; set; }
        }
    }
}