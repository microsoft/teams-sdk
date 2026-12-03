import type { RouteConfig } from '@docusaurus/types';

export interface DocumentationRedirectEntry {
    route: string;
    destination: string;
    sourcePath: string;
}

export interface DocumentationRedirectManifest {
    redirects: DocumentationRedirectEntry[];
}

export interface DocumentationRedirectData {
    destination: string;
}

export function routeKey(route: string): string {
    return route.replace(/\/$/, '').toLowerCase();
}

export function redirectRoutePath(baseUrl: string, route: string): string {
    return `${baseUrl.replace(/\/$/, '')}${route}`;
}

export function validateManifest(input: unknown, baseUrl: string): DocumentationRedirectManifest {
    if (!input || typeof input !== 'object' || !('redirects' in input) ||
        !Array.isArray(input.redirects) || Object.keys(input).some(key => key !== 'redirects')) {
        throw new Error('redirects.json must contain only a "redirects" array.');
    }

    const seen = new Set<string>();
    const redirects: DocumentationRedirectEntry[] = input.redirects.map((entry: unknown, index: number): DocumentationRedirectEntry => {
        const label = `redirects.json entry ${index + 1}`;
        if (!entry || typeof entry !== 'object' ||
            !('route' in entry) || typeof entry.route !== 'string' ||
            !('destination' in entry) || typeof entry.destination !== 'string' ||
            !('sourcePath' in entry) || typeof entry.sourcePath !== 'string' || !entry.sourcePath.trim() ||
            Object.keys(entry).some(key => !['route', 'destination', 'sourcePath'].includes(key))) {
            throw new Error(`${label}: expected route, destination, and sourcePath strings.`);
        }

        const { route, destination, sourcePath } = entry;
        if (!/^\/[a-zA-Z0-9._~-]+(?:\/[a-zA-Z0-9._~-]+)*\/?$/.test(route) ||
            route.split('/').some(segment => segment === '.' || segment === '..')) {
            throw new Error(`${label}: route must be an unencoded site-root-relative path without queries, fragments, or traversal.`);
        }

        const key = routeKey(route);
        const reserved = [
            '/welcome', '/blog', '/llms_docs', '/assets', '/img', '/scripts',
            '/search', '/404', '/404.html', '/sitemap.xml', '/robots.txt',
        ];
        const baseKey = routeKey(baseUrl);
        if (reserved.some(prefix => key === prefix || key.startsWith(`${prefix}/`)) ||
            (baseKey && (key === baseKey || key.startsWith(`${baseKey}/`)))) {
            throw new Error(`${label}: ${route} collides with a preserved route/asset or includes the base URL.`);
        }
        if (seen.has(key)) {
            throw new Error(`${label}: duplicate redirect route ${route}.`);
        }
        seen.add(key);

        const target = new URL(destination);
        if (destination !== destination.trim() || /[\u0000-\u0020\\]/.test(destination) ||
            target.origin !== 'https://learn.microsoft.com' || target.username || target.password ||
            !(target.pathname === '/microsoftteams/platform' || target.pathname.startsWith('/microsoftteams/platform/'))) {
            throw new Error(`${label}: destination must be an absolute https://learn.microsoft.com/microsoftteams/platform URL.`);
        }

        return {
            route,
            destination,
            sourcePath,
        };
    });
    return { redirects };
}

export function assertNoRouteCollisions(
    redirects: DocumentationRedirectEntry[],
    baseUrl: string,
    routes: readonly RouteConfig[],
    component: string,
): void {
    const redirectPaths = new Set(redirects.map(entry => routeKey(redirectRoutePath(baseUrl, entry.route))));
    function check(route: RouteConfig): void {
        if (route.routes) {
            route.routes.forEach(check);
        } else if (route.component !== component && redirectPaths.has(routeKey(route.path))) {
            throw new Error(`Documentation redirect collides with existing route ${route.path}. Remove its previous route provider first.`);
        }
    }
    routes.forEach(check);
}
