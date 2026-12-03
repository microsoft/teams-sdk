# Website

This website is built using [Docusaurus](https://docusaurus.io/), a modern static website generator.

### Installation

```
$ npm install
```

### Local Development

```
$ npm run start
```

This command starts a local development server and opens up a browser window. Most changes are reflected live without having to restart the server.

### Build

```
$ npm run build
```

This command generates static content into the `build` directory and can be served using any static contents hosting service.

### Generate LLM.txt files

```
$ npm run generate:llms
```

This command generates `LLM.txt` files used for SEO purposes.

### Generate docs

```
$ npm run generate:docs
```

This command generates documentation files for the website using the custom LanguageInclude system. To see how to use LanguageInclude, check out the [Language Include documentation](./LANGUAGE-INCLUDE.md).

### Watch docs generation

```
$ npm run generate:docs:watch
```

Watches for changes and regenerates documentation files automatically.

### TypeScript type checking

```
$ npm run typecheck
```

Runs TypeScript type checking on the codebase.

### Import DevBlogs entries

Run these commands from the repository root:

```bash
npm -w teams-md run sync:blog:dry
npm -w teams-md run sync:blog
npm -w teams-md run test:blog
```

Import is manual, not scheduled in GitHub Actions. Review generated blog entries
and URL-map changes before submitting a pull request. Existing posts are not
rewritten; dry-run writes nothing. Invalid metadata, external URLs or duplicate
routes stop regeneration without replacing the prior URL map.
The importer supports YAML frontmatter only. Explicit JSON frontmatter is
rejected rather than silently omitted; JSON support is deferred to a separate issue.

### Prebuild

```
$ npm run prebuild
```

Runs docs generation before building the site.

### Documentation redirects

[`redirects.json`](./redirects.json) is the sole input to the local documentation
redirect plugin. Its production manifest is intentionally empty: no routes,
navigation, search results, or sitemap entries change until entries are added.
Do not add example or placeholder routes to the production manifest.

Each entry has this shape (example only):

```json
{
  "redirects": [
    {
      "route": "/typescript/old-article",
      "destination": "https://learn.microsoft.com/microsoftteams/platform/example#section",
      "sourcePath": "docs/main/typescript/old-article.mdx"
    }
  ]
}
```

Routes are relative to the site root: omit `/teams-sdk`. Use one entry per public
URL; trailing-slash and case variants cannot have separate entries. Destinations
must use HTTPS on `learn.microsoft.com` under `/microsoftteams/platform`.
`sourcePath` is required audit metadata.
Destination queries/fragments are kept exactly; incoming fragments are not copied.
Unresolved mappings may use the literal destination
`https://learn.microsoft.com/microsoftteams/platform/TODO-REDIRECT`.
These targets intentionally do not resolve and must be reported during review.

Adding an entry activates it. Keep incremental mappings on an unmerged branch
until the same deployment removes the corresponding article/alias route provider.
Builds fail on conflicting routes or static assets; root, welcome, blog, LLM
assets, and framework/static namespaces cannot be redirected.
Redirects are static HTML/client navigations, not HTTP 301/308 responses.
Their page-level `noindex` excludes them from the installed sitemap and local
search plugins without changing global discovery settings.

```bash
npm -w teams-md run test:redirects
```

Tests use nonempty manifests only in temporary isolated fixture sites, exercise
the production plugin/component, and never edit the production manifest.
Keep existing documentation and LLM generation enabled until the separate
content-retirement change; do not delete sources as part of infrastructure work.

### Scaffold folders/files

```
$ npm run scaffold -- <path>
```

Scaffolds template/include folders and files. See `src/scripts/scaffold.js` for details.
