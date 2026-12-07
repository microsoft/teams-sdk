/**
 * @module teams-ai
 */
/**
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License.
 */

import axios from 'axios';
import type { AxiosInstance, AxiosResponse } from 'axios';
import { Attachment, TurnContext } from 'botbuilder';
import { AppCredentials, AuthenticationConstants, GovernmentConstants } from 'botframework-connector';

import { InputFile, InputFileDownloader } from './InputFileDownloader';
import { TeamsAdapter } from './TeamsAdapter';
import { TurnState } from './TurnState';
import { getTrustedMediaOrigin } from './internals/AttachmentTokenPolicy';

/**
 * Options for the `TeamsAttachmentDownloader` class.
 */
export interface TeamsAttachmentDownloaderOptions {
    /**
     * The Microsoft App ID of the bot.
     */
    botAppId: string;

    /**
     * ServiceClientCredentialsFactory
     */
    adapter: TeamsAdapter;
}

export interface AuthenticatorResult {
    /**
     * The value of the access token resulting from an authentication process.
     */
    accessToken: string;
    /**
     *  The date and time of expiration relative to Coordinated Universal Time (UTC).
     */
    expiresOn: Date;
}
/**
 * Downloads attachments from Teams using the bots access token.
 */
export class TeamsAttachmentDownloader<TState extends TurnState = TurnState> implements InputFileDownloader<TState> {
    private readonly _options: TeamsAttachmentDownloaderOptions;
    private _httpClient: AxiosInstance;

    /**
     * Creates a new instance of the `TeamsAttachmentDownloader` class.
     * @param {TeamsAttachmentDownloader} options - Options for the `TeamsAttachmentDownloader` class.
     */
    public constructor(options: TeamsAttachmentDownloaderOptions) {
        this._options = options;
        this._httpClient = axios.create();
    }

    /**
     * Download any files relative to the current user's input.
     * @template TState - Type of the state object passed to the `TurnContext.turnState` method.
     * @param {TurnContext} context Context for the current turn of conversation.
     * @param {TState} state Application state for the current turn of conversation.
     * @returns {Promise<InputFile[]>} Promise that resolves to an array of downloaded input files.
     */
    public async downloadFiles(context: TurnContext, state: TState): Promise<InputFile[]> {
        // Filter out HTML attachments
        const attachments = context.activity.attachments?.filter((a) => !a.contentType.startsWith('text/html'));
        if (!attachments || attachments.length === 0) {
            return Promise.resolve([]);
        }

        let accessToken: string | undefined;
        const getAccessToken = async (): Promise<string> => {
            if (accessToken === undefined) {
                if ((await this._options.adapter.credentialsFactory?.isAuthenticationDisabled()) === true) {
                    accessToken = '';
                } else {
                    accessToken = await this.getAccessToken();
                    if (!accessToken.trim()) {
                        throw new Error('Attachment download requires a nonempty bot access token.');
                    }
                }
            }
            return accessToken;
        };
        const files: InputFile[] = [];
        for (const attachment of attachments) {
            const file = await this.downloadFile(attachment, context.activity.serviceUrl, getAccessToken);
            if (file) {
                files.push(file);
            }
        }

        return files;
    }

    /**
     * @private
     * @param {Attachment} attachment - Attachment to download.
     * @param {string | undefined} serviceUrl - The incoming activity's service URL.
     * @param {Function} getAccessToken - Lazily retrieves the bot access token.
     * @returns {Promise<InputFile>} - Promise that resolves to the downloaded input file.
     */
    private async downloadFile(
        attachment: Attachment,
        serviceUrl: string | undefined,
        getAccessToken: () => Promise<string>
    ): Promise<InputFile | undefined> {
        if (
            (attachment.contentUrl && attachment.contentUrl.startsWith('https://')) ||
            (attachment.contentUrl && attachment.contentUrl.startsWith('http://localhost'))
        ) {
            let url = attachment.contentUrl;
            const origin =
                attachment.contentType === 'application/vnd.microsoft.teams.file.download.info'
                    ? undefined
                    : getTrustedMediaOrigin(url, serviceUrl);
            let accessToken = origin ? await getAccessToken() : '';
            let response: AxiosResponse<Buffer>;
            for (let redirects = 0; ; redirects++) {
                response = await this._httpClient.get<Buffer>(url, {
                    headers: { Authorization: accessToken ? `Bearer ${accessToken}` : false },
                    responseType: 'arraybuffer',
                    maxRedirects: 0,
                    validateStatus: (status: number) => status >= 200 && status < 400
                });
                if (response.status < 300 || response.status >= 400) {
                    break;
                }
                if (![301, 302, 303, 307, 308].includes(response.status) || redirects >= 5) {
                    throw new Error('Attachment download received an unsupported redirect or exceeded five redirects.');
                }
                const location = getRedirectLocation(response);
                let next: URL;
                try {
                    next = new URL(location, url);
                } catch (error) {
                    if (error instanceof TypeError) {
                        throw new Error('Attachment download received an invalid redirect.');
                    }
                    throw error;
                }
                if (next.protocol !== 'https:' && next.protocol !== 'http:') {
                    throw new Error('Attachment download received an invalid redirect.');
                }
                // Check raw absolute authorities before URL normalization can turn aliases into trusted hosts.
                const credentialUrl = /^[a-z][a-z\d+.-]*:/i.test(location)
                    ? location
                    : location.startsWith('//')
                      ? `${new URL(url).protocol}${location}`
                      : next.href;
                if (getTrustedMediaOrigin(credentialUrl, serviceUrl) !== origin) {
                    accessToken = '';
                }
                url = next.href;
            }

            // Convert to a buffer
            const content = Buffer.from(response.data);

            // Fixup content type
            let contentType = attachment.contentType;
            if (contentType === 'image/*') {
                contentType = 'image/png';
            }

            // Return file
            return {
                content,
                contentType,
                contentUrl: attachment.contentUrl
            };
        } else {
            return {
                content: Buffer.from(attachment.content),
                contentType: attachment.contentType,
                contentUrl: attachment.contentUrl
            };
        }
    }

    /**
     * @private
     * @returns {Promise<string>} - Promise that resolves to the access token.
     */
    private async getAccessToken(): Promise<string> {
        // Normalize the ToChannelFromBotLoginUrlPrefix (and use a default value when it is undefined).
        // If non-public (specific tenant) login URL is to be used, make sure the full url including tenant ID is provided to TeamsAdapter on setup.
        const toChannelFromBotLoginUrl = (
            this._options.adapter.botFrameworkAuthConfig?.ToChannelFromBotLoginUrl ||
            AuthenticationConstants.ToChannelFromBotLoginUrlPrefix + AuthenticationConstants.DefaultChannelAuthTenant
        ).toLowerCase();

        let audience = this._options.adapter.botFrameworkAuthConfig?.ToChannelFromBotOAuthScope;

        // If there is no toChannelFromBotLoginUrl set on the provided ConfigurationBotFrameworkAuthenticationOptions, or it starts with 'https://login.microsoftonline.com/', the bot is operating in Public Azure.
        // So we use the Public Azure audience or the specified audience.
        if (toChannelFromBotLoginUrl.startsWith(AuthenticationConstants.ToChannelFromBotLoginUrlPrefix)) {
            audience = audience ?? AuthenticationConstants.ToChannelFromBotOAuthScope;
        } else if (toChannelFromBotLoginUrl.startsWith(GovernmentConstants.ToChannelFromBotLoginUrlPrefix)) {
            // Or if the bot is operating in US Government Azure, use that audience.
            audience = audience ?? GovernmentConstants.ToChannelFromBotOAuthScope;
        }

        const appCreds = (await this._options.adapter.credentialsFactory.createCredentials(
            this._options.botAppId,
            audience,
            toChannelFromBotLoginUrl,
            true
        )) as AppCredentials;

        return appCreds.getToken();
    }
}

/**
 * Reads a single redirect Location without hiding duplicate Node response headers.
 * @param {AxiosResponse} response Redirect response.
 * @returns {string} The unambiguous Location value.
 */
function getRedirectLocation(response: AxiosResponse<Buffer>): string {
    const request: unknown = response.request;
    if (typeof request === 'object' && request !== null && 'res' in request) {
        const res: unknown = request.res;
        if (typeof res === 'object' && res !== null && 'rawHeaders' in res && Array.isArray(res.rawHeaders)) {
            const rawHeaders: unknown[] = res.rawHeaders;
            const count = rawHeaders.filter(
                (value, index) => index % 2 === 0 && typeof value === 'string' && value.toLowerCase() === 'location'
            ).length;
            if (count > 1) {
                throw new Error('Attachment download received an invalid redirect.');
            }
        }
    }
    const location: unknown = response.headers.location;
    if (typeof location !== 'string' || !location || /[\s\\\p{Cc}]/u.test(location)) {
        throw new Error('Attachment download received an invalid redirect.');
    }
    return location;
}
