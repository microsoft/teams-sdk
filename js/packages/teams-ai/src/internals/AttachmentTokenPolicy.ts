/**
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License.
 */

const TENANT = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const SERVICE_TENANT = new RegExp(`/(${TENANT})/$`);
const MEDIA_ROUTE = new RegExp(`^(?:(${TENANT})/)?v3/attachments/[^/]+/views/[^/]+$`);

/**
 * Splits a strict HTTPS URL into its canonical origin and path.
 * @param {string | undefined} url URL to parse.
 * @returns {[string, string] | undefined} Origin and path, or undefined when ambiguous.
 */
function parse(url: string | undefined): [string, string] | undefined {
    if (typeof url !== 'string' || /[\s\\\p{Cc}]/u.test(url)) {
        return undefined;
    }
    const match = /^https:\/\/([a-z0-9.-]+)(?::443)?(\/[^?#]*)?(?:\?[^#]*)?$/i.exec(url);
    if (!match) {
        return undefined;
    }
    const path = match[2] ?? '/';
    if (/%(?:2e|2f|5c)/i.test(path) || path.split('/').some((segment) => segment === '.' || segment === '..')) {
        return undefined;
    }
    return [`https://${match[1].toLowerCase()}`, path];
}

/**
 * Returns the origin only for attachment views under the activity's authenticated service URL.
 * The route may sit under the service URL with or without its tenant ID; a different tenant ID never qualifies.
 * @param {string} url Original attachment or redirect URL.
 * @param {string | undefined} serviceUrl The incoming activity's service URL.
 * @returns {string | undefined} Canonical origin when bot credentials are allowed.
 */
export function getTrustedMediaOrigin(url: string, serviceUrl: string | undefined): string | undefined {
    const media = parse(url);
    const service = parse(serviceUrl);
    if (!media || !service || media[0] !== service[0]) {
        return undefined;
    }
    const servicePath = service[1].endsWith('/') ? service[1] : `${service[1]}/`;
    const tenant = SERVICE_TENANT.exec(servicePath)?.[1];
    const base = tenant ? servicePath.slice(0, -(tenant.length + 1)) : servicePath;
    const route = media[1].startsWith(base) ? MEDIA_ROUTE.exec(media[1].slice(base.length)) : null;
    if (!route || (tenant && route[1] && route[1].toLowerCase() !== tenant.toLowerCase())) {
        return undefined;
    }
    return media[0];
}
