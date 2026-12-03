import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { RouteConfig } from '@docusaurus/types';
import documentationRedirects from './index';
import {
    assertNoRouteCollisions,
    validateManifest,
    type DocumentationRedirectEntry,
} from './manifest';

const baseUrl = '/teams-sdk/';
const entry: DocumentationRedirectEntry = {
    route: '/typescript/old-article',
    destination: 'https://learn.microsoft.com/microsoftteams/platform/example?view=teams#section',
    sourcePath: 'docs/main/typescript/old-article.mdx',
};

async function fixture(t: TestContext): Promise<string> {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'documentation-redirects-'));
    t.after(async (): Promise<void> => rm(directory, { recursive: true, force: true }));
    return directory;
}

function createPlugin(siteDir: string): ReturnType<typeof documentationRedirects> {
    return documentationRedirects({
        siteDir,
        baseUrl,
        siteConfig: { staticDirectories: ['static'], onDuplicateRoutes: 'warn' },
    });
}

test('empty manifest adds no routes or data and leaves duplicate policy unchanged', async (t): Promise<void> => {
    const siteDir = await fixture(t);
    await writeFile(path.join(siteDir, 'redirects.json'), '{"redirects":[]}');
    const siteConfig = { staticDirectories: ['static'], onDuplicateRoutes: 'warn' as const };
    const plugin = documentationRedirects({ siteDir, baseUrl, siteConfig });
    const content = await plugin.loadContent?.();
    assert.deepEqual(content, { redirects: [] });
    assert.equal(siteConfig.onDuplicateRoutes, 'warn');
    assert.ok(content);
    await plugin.contentLoaded?.({
        content,
        actions: {
            addRoute: (): never => assert.fail('unexpected route'),
            createData: async (): Promise<never> => assert.fail('unexpected data'),
            setGlobalData: (): never => assert.fail('unexpected global data'),
        },
    });
});

test('missing and malformed manifests fail explicitly', async (t): Promise<void> => {
    const siteDir = await fixture(t);
    const plugin = createPlugin(siteDir);
    await assert.rejects(async () => plugin.loadContent?.(), /ENOENT/);
    await writeFile(path.join(siteDir, 'redirects.json'), '{');
    await assert.rejects(async () => plugin.loadContent?.(), SyntaxError);
});

test('route registration prefixes base URL once and preserves exact destinations', async (t): Promise<void> => {
    const siteDir = await fixture(t);
    const redirects = [
        entry,
        { ...entry, route: '/python/category/' },
        { ...entry, route: '/csharp' },
        { ...entry, route: '/cli/command', destination: 'https://learn.microsoft.com/microsoftteams/platform/TODO-REDIRECT' },
    ];
    await writeFile(path.join(siteDir, 'redirects.json'), JSON.stringify({ redirects }));
    const siteConfig = { staticDirectories: ['static'], onDuplicateRoutes: 'warn' as const };
    const plugin = documentationRedirects({ siteDir, baseUrl, siteConfig });
    const content = await plugin.loadContent?.();
    assert.ok(content);
    assert.equal(siteConfig.onDuplicateRoutes, 'throw');
    const routes: RouteConfig[] = [];
    const data: string[] = [];
    await plugin.contentLoaded?.({
        content,
        actions: {
            addRoute: (route): void => { routes.push(route); },
            createData: async (name, value): Promise<string> => {
                assert.equal(typeof value, 'string');
                data.push(String(value));
                return name;
            },
            setGlobalData: (): never => assert.fail('unexpected global data'),
        },
    });
    assert.deepEqual(routes.map(route => route.path), redirects.map(redirect => `${baseUrl.slice(0, -1)}${redirect.route}`));
    assert.ok(routes.every(route => route.exact && route.modules?.redirect));
    assert.deepEqual(data.map(value => JSON.parse(value)), redirects.map(({ destination }) => ({ destination })));
    await writeFile(path.join(siteDir, 'redirects.json'), '{"redirects":[]}');
    await plugin.loadContent?.();
    assert.equal(siteConfig.onDuplicateRoutes, 'warn');
});

for (const input of [
    null, [], {}, { redirects: null }, { redirects: {} }, { redirects: [], typo: true },
    { redirects: [{}] }, { redirects: [{ ...entry, sourcePath: '' }] },
    { redirects: [{ ...entry, destination: undefined }] },
    { redirects: [{ ...entry, typo: 'ignored?' }] },
]) {
    test(`reject malformed manifest ${JSON.stringify(input)}`, (): void => {
        assert.throws(() => validateManifest(input, baseUrl), /redirects\.json/);
    });
}

for (const route of [
    '/', 'relative', '//other.example', '/a/../b', '/a/./b', '/a//b', '/a\\b',
    '/%2e%2e/b', '/a%2fb', '/a?query', '/a#fragment', '/white space',
    '/welcome', '/WELCOME/', '/blog', '/blog/post', '/llms_docs/article.txt',
    '/img/custom.png', '/assets/file.js', '/scripts/file.js', '/search', '/404.html',
    '/teams-sdk', '/teams-sdk/typescript/article',
]) {
    test(`reject invalid or preserved route ${route}`, (): void => {
        assert.throws(() => validateManifest({ redirects: [{ ...entry, route }] }, baseUrl), /route|base URL/);
    });
}

for (const destination of [
    '/relative', 'javascript:alert(1)', 'http://learn.microsoft.com/microsoftteams/platform/example',
    'https://learn.microsoft.com.example.com/microsoftteams/platform/example',
    'https://learn.microsoft.com@evil.example/microsoftteams/platform/example',
    'https://user@learn.microsoft.com/microsoftteams/platform/example',
    'https://learn.microsoft.com:444/microsoftteams/platform/example',
    'https://learn.microsoft.com/microsoftteams/platform-other/example',
    'https://learn.microsoft.com/microsoftteams/platform/../../other',
    'https://learn.microsoft.com/other', ` ${entry.destination}`, `${entry.destination}\n`,
    'https:\\\\learn.microsoft.com\\microsoftteams\\platform\\example',
]) {
    test(`reject invalid target ${JSON.stringify(destination)}`, (): void => {
        assert.throws(() => validateManifest({ redirects: [{ ...entry, destination }] }, baseUrl));
    });
}

test('slash and case variants are duplicates, but many-to-one targets are valid', (): void => {
    for (const route of [`${entry.route}/`, entry.route.toUpperCase()]) {
        assert.throws(() => validateManifest({ redirects: [entry, { ...entry, route }] }, baseUrl), /duplicate/);
    }
    assert.equal(validateManifest({ redirects: [entry, { ...entry, route: '/python/old-article' }] }, '/').redirects.length, 2);
});

test('static HTML aliases, custom assets, and file ancestors cannot be overwritten', async (t): Promise<void> => {
    const siteDir = await fixture(t);
    await mkdir(path.join(siteDir, 'static', 'custom'), { recursive: true });
    await writeFile(path.join(siteDir, 'static', 'custom', 'index.html'), 'preserve');
    await writeFile(path.join(siteDir, 'static', 'another.html'), 'preserve');
    await writeFile(path.join(siteDir, 'static', 'file'), 'preserve');
    for (const route of ['/custom', '/another', '/file/child']) {
        await writeFile(path.join(siteDir, 'redirects.json'), JSON.stringify({ redirects: [{ ...entry, route }] }));
        await assert.rejects(async () => createPlugin(siteDir).loadContent?.(), /collides with static asset/);
    }
});

test('nested existing route providers cannot hide slash/case collisions', (): void => {
    const component = '/redirect-component';
    const redirectRoute: RouteConfig = { path: '/teams-sdk/typescript/old-article', component };
    assert.doesNotThrow(() => assertNoRouteCollisions([entry], baseUrl, [redirectRoute], component));
    assert.throws(() => assertNoRouteCollisions([entry], baseUrl, [
        redirectRoute,
        { path: '/teams-sdk/', component: '/layout', routes: [
            { path: '/teams-sdk/TYPESCRIPT/old-article/', component: '/existing-page' },
        ] },
    ], component), /collides with existing route/);
});

test('development content loading rejects normalized docs and page collisions', async (t): Promise<void> => {
    const siteDir = await fixture(t);
    await writeFile(path.join(siteDir, 'redirects.json'), JSON.stringify({ redirects: [entry] }));
    const plugin = createPlugin(siteDir);
    await plugin.loadContent?.();
    for (const name of ['docusaurus-plugin-content-docs', 'docusaurus-plugin-content-pages']) {
        assert.throws(() => plugin.allContentLoaded?.({
            allContent: { [name]: { default: [{ permalink: '/teams-sdk/typescript/OLD-ARTICLE/' }] } },
            actions: {
                addRoute: (): never => assert.fail('unexpected route'),
                createData: async (): Promise<never> => assert.fail('unexpected data'),
                setGlobalData: (): never => assert.fail('unexpected global data'),
            },
        }), /collides with existing route/);
    }
});
