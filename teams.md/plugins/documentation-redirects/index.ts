import type { LoadContext, Plugin } from '@docusaurus/types';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
    assertNoRouteCollisions,
    redirectRoutePath,
    routeKey,
    validateManifest,
    type DocumentationRedirectData,
    type DocumentationRedirectManifest,
} from './manifest';

type RedirectContext = Pick<LoadContext, 'siteDir' | 'baseUrl'> & {
    siteConfig: Pick<LoadContext['siteConfig'], 'staticDirectories' | 'onDuplicateRoutes'>;
};

async function staticFiles(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true });
    const files = await Promise.all(entries.map(async (entry): Promise<string[]> => {
        const entryPath = path.join(directory, entry.name);
        return entry.isDirectory() ? staticFiles(entryPath) : [entryPath];
    }));
    return files.flat();
}

function contentPermalinks(content: unknown): string[] {
    if (!content || typeof content !== 'object') {
        return [];
    }
    if (Array.isArray(content)) {
        return content.flatMap(contentPermalinks);
    }
    return [
        ...('permalink' in content && typeof content.permalink === 'string' ? [content.permalink] : []),
        ...Object.values(content).flatMap(contentPermalinks),
    ];
}

export default function documentationRedirects(context: RedirectContext): Plugin<DocumentationRedirectManifest> {
    const manifestPath = path.join(context.siteDir, 'redirects.json');
    const component = path.resolve(__dirname, '../../src/components/DocumentationRedirect.tsx');
    const duplicateRoutesPolicy = context.siteConfig.onDuplicateRoutes;
    let activeManifest: DocumentationRedirectManifest = { redirects: [] };

    return {
        name: 'documentation-redirects',
        getPathsToWatch: (): string[] => [manifestPath],
        async loadContent(): Promise<DocumentationRedirectManifest> {
            const input: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
            const manifest = validateManifest(input, context.baseUrl);
            activeManifest = manifest;
            // Docusaurus otherwise only warns about competing route providers, including in development.
            context.siteConfig.onDuplicateRoutes = manifest.redirects.length ? 'throw' : duplicateRoutesPolicy;
            if (manifest.redirects.length) {
                for (const staticDirectory of context.siteConfig.staticDirectories) {
                    const directory = path.resolve(context.siteDir, staticDirectory);
                    if (!existsSync(directory)) {
                        continue;
                    }
                    for (const file of await staticFiles(directory)) {
                        const asset = routeKey(`/${path.relative(directory, file).split(path.sep).join('/')}`);
                        const assetRoute = asset.replace(/\/index\.html$/, '').replace(/\.html$/, '');
                        for (const entry of manifest.redirects) {
                            const route = routeKey(entry.route);
                            if (route === asset || route === assetRoute || route.startsWith(`${asset}/`)) {
                                throw new Error(`Documentation redirect ${entry.route} collides with static asset ${file}.`);
                            }
                        }
                    }
                }
            }
            return manifest;
        },
        async contentLoaded({ content, actions }): Promise<void> {
            for (const [index, entry] of content.redirects.entries()) {
                const data: DocumentationRedirectData = { destination: entry.destination };
                const dataPath = await actions.createData(`redirect-${index}.json`, JSON.stringify(data));
                actions.addRoute({
                    path: redirectRoutePath(context.baseUrl, entry.route),
                    component,
                    exact: true,
                    modules: { redirect: dataPath },
                });
            }
        },
        allContentLoaded({ allContent }): void {
            if (!activeManifest.redirects.length) {
                return;
            }
            const existing = ['docusaurus-plugin-content-docs', 'docusaurus-plugin-content-pages']
                .flatMap(name => contentPermalinks(allContent[name]))
                .map(permalink => ({ path: permalink, component: 'existing content provider' }));
            assertNoRouteCollisions(activeManifest.redirects, context.baseUrl, existing, component);
        },
        postBuild({ content, routes }): void {
            assertNoRouteCollisions(content.redirects, context.baseUrl, routes, component);
        },
    };
}
