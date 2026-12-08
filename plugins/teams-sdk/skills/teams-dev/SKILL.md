---
name: teams-dev
description: Use this skill whenever the user mentions Microsoft Teams in a development context — whether they're building, integrating, configuring, debugging, porting a Slack bot to Teams, or just asking questions. Covers bots, message extensions, embedded web apps, Adaptive Cards, dialogs, SSO, infrastructure, the Teams Developer CLI/SDK, Slack Bolt migration, and general Teams platform queries. If the word "Teams" appears, err on the side of invoking this skill.
teams_cli_version: 3.*
---

# Teams Bot Development & Infrastructure

This skill helps you create and manage Microsoft Teams bots using the Teams Developer CLI. Covers both bot application development (creating bot code) and infrastructure management (bot registration, SSO, credentials).

**IMPORTANT:** Use information and guidance provided within this skill and its reference guides. For current Teams platform and SDK documentation, follow the Microsoft Learn workflow below. Other external public sources must be explicitly linked from this skill or its guides; do not perform arbitrary web searches.

## Microsoft Learn Documentation

The plugin bundles the Microsoft Learn MCP server (`https://learn.microsoft.com/api/mcp`); no separate Microsoft Docs skill or plugin is required.

1. Search with the Learn MCP server's `microsoft_docs_search` tool. Include the feature, the target language, and "Teams SDK" or "Microsoft Teams platform". Prefer results under `learn.microsoft.com/microsoftteams/platform`; use other Learn documentation for dependencies such as Microsoft Graph, identity, and Azure.
2. Before writing code, fetch the most relevant article in full with `microsoft_docs_fetch`. Search results are short excerpts and leave out details such as null checks and setup. Learn pages show C#, TypeScript, and Python side by side; use only the code for the target language.
3. If search does not find the answer, fetch the [Teams platform and SDK documentation index](https://learn.microsoft.com/microsoftteams/platform/llms.txt) as plain text and pick articles from it. The index is large (about 100 KB), so use it only as a fallback. Remove the `accept=text/markdown` query parameter from index links before passing them to `microsoft_docs_fetch`.
4. Use examples for the target language and installed SDK version. Do not substitute legacy Bot Framework or Teams AI Library APIs for current Teams SDK APIs. Verify against installed package types/source when an API is unclear.
5. If a guide has no suitable article, search with Learn MCP, then check the index. If no equivalent is confirmed, tell the user rather than inventing a URL or API.

**If Learn MCP is unavailable or a fetch fails:** Explain the limitation. Fetch the index directly and retrieve relevant Learn articles over HTTP with `accept=text/markdown` in the query string (preserving other query parameters). If you cannot retrieve the needed guidance, report what could not be verified. Do not silently fall back to remembered SDK APIs.

## Workflow Routing

Based on the user's request, route to the appropriate guide or handle directly:

### Complex Workflows (Use References)

**Creating bot application code:**

- Read and follow the **[Bot Application Development guide](references/guide-create-bot-app.md)**
- This covers: Scaffolding a new bot project with `teams project new` (TypeScript/C#/Python, templates, connecting to infrastructure)

**Integrating Teams into an existing server:**

- Read and follow the **[Integrate Existing Server guide](references/guide-integrate-existing-server.md)**
- This covers: Adding Teams bot functionality to an existing server using built-in adapters (ExpressAdapter for TypeScript, FastAPIAdapter for Python) or a custom adapter for any framework

**Setting up bot infrastructure (Teams-managed bot & credentials):**

- Read and follow the **[Bot Infrastructure Setup guide](references/guide-create-bot-infra.md)**
- This covers: Prerequisites → Create Teams-managed bot → Save credentials → Verify

**Setting up SSO authentication:**

- Read and follow the **[SSO Setup guide](references/guide-setup-sso.md)**
- This covers: Bot migration → AAD app configuration → OAuth connection → Manifest update → Verification
- Prerequisites: Existing bot (teamsAppId, botId), az CLI authenticated

**Troubleshooting errors:**

- Read the **[Troubleshooting guide](references/troubleshooting.md)**
- Covers: Sideloading issues, auth errors, SSO problems, migration issues

**Porting a Slack Bolt bot to the Teams SDK:**

- Read and follow the **[Slack Bolt Migration guide](references/guide-migrate-slack-bolt.md)**
- This covers: App construction, message/command handlers, Block Kit → Adaptive Cards, user authentication (Graph/external services), and what needs manual judgment vs. mechanical porting
- This is a direct code-editing task you perform yourself (read source, apply mappings, present a diff) — not a CLI command

### Simple Operations (Handle Directly)

For simple queries and updates, handle directly using the commands below:

**List all apps:**

```bash
teams app list
```

**View app details:**

```bash
teams app get <teamsAppId> --json
```

**Check authentication status:**

```bash
teams status
```

If the output reports that the CLI is not the latest version (`updateAvailable: true` with `--json`), suggest running `teams self-update`.

**Update CLI to latest version:**

```bash
teams self-update
```

---

## Common Operations

### Update Bot Endpoint

**Use case:** Endpoint URL changed (new ngrok/devtunnels session)

**Command:**

```bash
teams app update <teamsAppId> --endpoint "https://new-endpoint-url/api/messages"
```

**When to use:**

- Ngrok URL changed (new session)
- Devtunnels URL changed
- Switching between different local development tunnels

> **Note:** If the endpoint domain changed (not just the path), the CLI automatically updates `validDomains` in the manifest. This requires the user to reinstall the app in Teams for the change to take effect.

### Update Teams Developer CLI

**Use case:** Update the Teams Developer CLI to the latest version (recommended to stay current with new features and bug fixes)

**Command:**

```bash
teams self-update
```

**When to use:**

- Periodically update to get latest features
- After bug reports or known issues
- When new CLI features are announced

**Expected:** CLI downloads and installs the latest version

### View App Details

**Command:**

```bash
teams app get <teamsAppId> --json
```

**Use case:** Check current bot configuration, verify settings

### List All Apps

**Command:**

```bash
teams app list
```

**Use case:** See all Teams apps you've created

## Resources

**Teams platform and SDK documentation:** Search and fetch Microsoft Learn articles with Learn MCP, as described in [Microsoft Learn Documentation](#microsoft-learn-documentation).

**Development Tunnels:** See the [Bot Infrastructure Setup guide](references/guide-create-bot-infra.md) for devtunnel setup instructions.
