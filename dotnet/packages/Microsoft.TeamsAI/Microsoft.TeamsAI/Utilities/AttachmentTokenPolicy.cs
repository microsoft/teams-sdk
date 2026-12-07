using System.Text.RegularExpressions;

namespace Microsoft.Teams.AI.Utilities
{
    internal static class AttachmentTokenPolicy
    {
        private const string Tenant = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
        private static readonly Regex ServiceTenant = new("/(" + Tenant + ")/\\z");
        private static readonly Regex MediaRoute = new("\\A(?:(" + Tenant + ")/)?v3/attachments/[^/]+/views/[^/]+\\z");

        /// <summary>
        /// Returns the origin only for attachment views under the activity's authenticated service URL.
        /// The route may sit under the service URL with or without its tenant ID; a different tenant ID never qualifies.
        /// </summary>
        internal static string? GetTrustedMediaOrigin(string url, string? serviceUrl)
        {
            (string Origin, string Path)? media = Parse(url);
            (string Origin, string Path)? service = Parse(serviceUrl);
            if (media == null || service == null || media.Value.Origin != service.Value.Origin)
            {
                return null;
            }

            string servicePath = service.Value.Path.EndsWith("/") ? service.Value.Path : service.Value.Path + "/";
            Match tenant = ServiceTenant.Match(servicePath);
            string basePath = tenant.Success ? servicePath.Substring(0, servicePath.Length - tenant.Groups[1].Length - 1) : servicePath;
            Match route = media.Value.Path.StartsWith(basePath, StringComparison.Ordinal) ? MediaRoute.Match(media.Value.Path.Substring(basePath.Length)) : Match.Empty;
            if (!route.Success ||
                (tenant.Success && route.Groups[1].Success && !string.Equals(route.Groups[1].Value, tenant.Groups[1].Value, StringComparison.OrdinalIgnoreCase)))
            {
                return null;
            }

            return media.Value.Origin;
        }

        private static (string Origin, string Path)? Parse(string? url)
        {
            if (string.IsNullOrEmpty(url) || url!.Any(c => char.IsControl(c) || char.IsWhiteSpace(c)) || url.Contains("\\"))
            {
                return null;
            }

            // Explicit ASCII classes: IgnoreCase can fold non-ASCII letters such as the Kelvin sign into hostnames.
            Match match = Regex.Match(url, @"\A[Hh][Tt][Tt][Pp][Ss]://([A-Za-z0-9.-]+)(?::443)?(/[^?#]*)?(?:\?[^#]*)?\z");
            if (!match.Success)
            {
                return null;
            }

            string path = match.Groups[2].Success ? match.Groups[2].Value : "/";
            if (Regex.IsMatch(path, "%2[eEfF]|%5[cC]") || path.Split('/').Any(segment => segment == "." || segment == ".."))
            {
                return null;
            }

            return ("https://" + match.Groups[1].Value.ToLowerInvariant(), path);
        }
    }
}
