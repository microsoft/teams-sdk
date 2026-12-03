import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { load } from 'cheerio';
import type { DocumentationRedirectEntry } from './manifest';

const siteDir = path.resolve(import.meta.dirname, '../..');
const cli = require.resolve('@docusaurus/core/bin/docusaurus.mjs');
const pluginPath = path.join(import.meta.dirname, 'index.ts');
const destination = 'https://learn.microsoft.com/microsoftteams/platform/example?view=teams&preserve=yes#section';
const redirects: DocumentationRedirectEntry[] = [
    { route: '/typescript/old', destination, sourcePath: 'docs/main/typescript/old.mdx' },
    { route: '/python/category/', destination, sourcePath: 'docs/main/python/category/index.md' },
    { route: '/csharp', destination, sourcePath: 'src/pages/csharp.tsx' },
    {
        route: '/cli/old',
        destination: 'https://learn.microsoft.com/microsoftteams/platform/TODO-REDIRECT',
        sourcePath: 'docs/cli/old.md',
    },
];

interface BuildResult {
    code: number | null;
    output: string;
}

async function build(directory: string): Promise<BuildResult> {
    return new Promise((resolve, reject): void => {
        const child = spawn(process.execPath, [cli, 'build', directory, '--no-minify'], {
            cwd: siteDir,
            env: { ...process.env, CI: 'true', NO_UPDATE_NOTIFIER: 'true', DOCUSAURUS_TELEMETRY_DISABLED: 'true' },
            stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        child.stdout.setEncoding('utf8').on('data', (data: string): void => { output += data; });
        child.stderr.setEncoding('utf8').on('data', (data: string): void => { output += data; });
        child.on('error', reject);
        child.on('close', (code): void => resolve({ code, output }));
    });
}

test('isolated Docusaurus build emits redirect HTML, excludes discovery, and rejects competing pages', { timeout: 240_000 }, async (t): Promise<void> => {
    const parent = path.join(siteDir, 'scripts/generated');
    await mkdir(parent, { recursive: true });
    const directory = await mkdtemp(path.join(parent, 'documentation-redirects-'));
    t.after(async (): Promise<void> => rm(directory, { recursive: true, force: true }));
    await mkdir(path.join(directory, 'src/pages'), { recursive: true });
    await mkdir(path.join(directory, 'blog'), { recursive: true });
    await writeFile(path.join(directory, 'redirects.json'), JSON.stringify({ redirects }));
    await writeFile(path.join(directory, 'docusaurus.config.js'), `
module.exports = {
    title: 'Redirect fixture',
    url: 'https://microsoft.github.io',
    baseUrl: '/teams-sdk/',
    onBrokenLinks: 'throw',
    plugins: [${JSON.stringify(pluginPath)}],
    presets: [['classic', { docs: false, blog: { onInlineAuthors: 'ignore', onUntruncatedBlogPosts: 'ignore' } }]],
    themes: [['@easyops-cn/docusaurus-search-local', { hashed: false, indexDocs: false, indexBlog: true, indexPages: true }]],
};
`);
    await writeFile(path.join(directory, 'src/pages/welcome.tsx'),
        `import React from 'react'; import Link from '@docusaurus/Link';
export default function Welcome() { return <main><h1>Preserved welcome</h1><p>Surviving page text</p>
<Link to="/typescript/old">Legacy documentation</Link></main>; }`);
    await cp(path.join(directory, 'src/pages/welcome.tsx'), path.join(directory, 'src/pages/index.tsx'));
    await writeFile(path.join(directory, 'blog/2026-01-01-preserved.md'),
        '---\ntitle: Preserved blog\nslug: preserved\n---\n\nSurviving blog text.\n');

    const result = await build(directory);
    assert.equal(result.code, 0, result.output);
    const output = path.join(directory, 'build');
    for (const entry of redirects) {
        const html = await readFile(path.join(output, entry.route.replace(/^\//, ''), 'index.html'), 'utf8');
        const $ = load(html);
        assert.equal($('meta[name="robots"]').attr('content'), 'noindex');
        assert.equal($('meta[http-equiv="refresh"]').attr('content'), `0;url=${entry.destination}`);
        assert.equal($('link[rel="canonical"]').attr('href'), entry.destination);
        assert.equal($('main a').attr('href'), entry.destination);
        assert.equal($('main a').text(), entry.destination);
    }

    const sitemap = await readFile(path.join(output, 'sitemap.xml'), 'utf8');
    const searchFiles = (await readdir(output)).filter(name => /^search-index.*\.json$/.test(name));
    assert.ok(searchFiles.length > 0, 'local search index must exist');
    const search = (await Promise.all(searchFiles.map(name => readFile(path.join(output, name), 'utf8')))).join('\n');
    assert.match(sitemap, /\/teams-sdk\/welcome/);
    assert.match(sitemap, /\/teams-sdk\/blog\/preserved/);
    assert.match(search, /Surviving page text/);
    assert.match(search, /Surviving blog text/);
    for (const entry of redirects) {
        assert.ok(!sitemap.includes(`/teams-sdk${entry.route}`), `redirect in sitemap: ${entry.route}`);
        assert.ok(!search.includes(`/teams-sdk${entry.route.replace(/\/$/, '')}`), `redirect in search: ${entry.route}`);
    }

    await mkdir(path.join(directory, 'src/pages/typescript'), { recursive: true });
    await cp(path.join(directory, 'src/pages/welcome.tsx'), path.join(directory, 'src/pages/typescript/old.tsx'));
    const collision = await build(directory);
    assert.notEqual(collision.code, 0, 'competing page must fail the build');
    assert.match(collision.output, /Duplicate routes found|collides with existing route/);
});
