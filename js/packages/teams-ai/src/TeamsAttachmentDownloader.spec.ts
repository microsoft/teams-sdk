import { strict as assert } from 'assert';
import axios from 'axios';
import type { AxiosInstance, AxiosResponse, InternalAxiosRequestConfig } from 'axios';
import { Activity, Attachment, CallerIdConstants } from 'botbuilder';
import {
    AppCredentials,
    AuthenticatorResult,
    GovernmentConstants,
    MicrosoftAppCredentials,
    PasswordServiceClientCredentialFactory
} from 'botframework-connector';
import sinon, { createSandbox } from 'sinon';
import { createServer } from 'http';

import { Application } from './Application';
import type { InputFile } from './InputFileDownloader';
import { TeamsAdapter } from './TeamsAdapter';
import { TeamsAttachmentDownloader } from './TeamsAttachmentDownloader';
import { createTestTurnContextAndState } from './internals/testing/TestUtilities';

describe('TeamsAttachmentDownloader', () => {
    const mockAxios = axios;

    let sinonSandbox: sinon.SinonSandbox;
    let createStub: sinon.SinonStub;
    let adapter: TeamsAdapter;
    let app: Application;
    let downloader: TeamsAttachmentDownloader;

    beforeEach(() => {
        sinonSandbox = createSandbox();
        createStub = sinonSandbox.stub(axios, 'create').returns(mockAxios);
        adapter = new TeamsAdapter({}, undefined, undefined, {});

        downloader = new TeamsAttachmentDownloader({
            botAppId: 'botAppId',
            adapter: adapter
        });

        app = new Application({
            adapter: adapter,
            fileDownloaders: [downloader]
        });
    });

    afterEach(() => {
        sinonSandbox.restore();
    });

    it('should be defined', () => {
        assert.doesNotThrow(() => app.adapter);
        console.log(createStub);
    });

    it('should download file', async () => {
        const postStub = sinonSandbox
            .stub(mockAxios, 'get')
            .returns(Promise.resolve({ data: Buffer.from('file.png'), status: 200, headers: {} }));
        const attachment: Attachment = {
            contentUrl: 'https://example.com/file.png',
            contentType: 'image/png',
            name: 'file.png'
        };
        const activity = {
            type: 'message',
            text: 'Here is the attachment',
            attachments: [attachment]
        } as Partial<Activity>;
        const [context, state] = await createTestTurnContextAndState(adapter, activity);

        const result = await downloader.downloadFiles(context, state);

        assert.equal(postStub.calledOnce, true);

        assert.deepEqual(result, [
            {
                content: Buffer.from('file.png', 'binary'),
                contentType: 'image/png',
                contentUrl: 'https://example.com/file.png'
            }
        ]);
        assert.equal(createStub.called, true);
    });

    it('should receive local file', async () => {
        const postStub = sinonSandbox
            .stub(mockAxios, 'get')
            .returns(Promise.resolve({ data: Buffer.from('file.png'), status: 200, headers: {} }));
        const attachment: Attachment = {
            contentUrl: 'http://localhost:3978/file.png',
            contentType: 'image/png',
            name: 'file.png'
        };
        const activity = {
            type: 'message',
            text: 'Here is the attachment',
            attachments: [attachment]
        } as Partial<Activity>;
        const [context, state] = await createTestTurnContextAndState(adapter, activity);

        const result = await downloader.downloadFiles(context, state);

        assert.equal(postStub.calledOnce, true);

        assert.deepEqual(result, [
            {
                content: Buffer.from('file.png', 'binary'),
                contentType: 'image/png',
                contentUrl: 'http://localhost:3978/file.png'
            }
        ]);
        assert.equal(createStub.called, true);
    });

    it('should receive local file and convert image/* to image/png contentType', async () => {
        const postStub = sinonSandbox
            .stub(mockAxios, 'get')
            .returns(Promise.resolve({ data: Buffer.from('file.png'), status: 200, headers: {} }));
        const attachment: Attachment = {
            contentUrl: 'http://localhost:3978/file.png',
            contentType: 'image/*',
            name: 'file.png'
        };
        const activity = {
            type: 'message',
            text: 'Here is the attachment',
            attachments: [attachment]
        } as Partial<Activity>;
        const [context, state] = await createTestTurnContextAndState(adapter, activity);

        const result = await downloader.downloadFiles(context, state);

        assert.equal(postStub.calledOnce, true);

        assert.deepEqual(result, [
            {
                content: Buffer.from('file.png', 'binary'),
                contentType: 'image/png',
                contentUrl: 'http://localhost:3978/file.png'
            }
        ]);
        assert.equal(createStub.called, true);
    });

    it('should handle buffered attachment', async () => {
        const attachment: Attachment = {
            content: Buffer.from('file.png', 'binary'),
            contentType: 'image/png',
            name: 'file.png'
        };
        const activity = {
            type: 'message',
            text: 'Here is the attachment',
            attachments: [attachment]
        } as Partial<Activity>;
        const [context, state] = await createTestTurnContextAndState(adapter, activity);

        const result = await downloader.downloadFiles(context, state);

        assert.deepEqual(result, [
            {
                content: Buffer.from('file.png', 'binary'),
                contentType: 'image/png',
                contentUrl: undefined
            }
        ]);
    });

    it('should handle no attachments', async () => {
        const activity = {
            type: 'message',
            text: 'Here is the attachment',
            attachments: []
        } as Partial<Activity>;
        const [context, state] = await createTestTurnContextAndState(adapter, activity);

        const result = await downloader.downloadFiles(context, state);

        assert.deepEqual(result, []);
    });

    class MockBFAppCredentials extends AppCredentials {
        constructor() {
            super('botAppId', 'botAppPassword');
        }
        getToken(_forceRefresh?: boolean): Promise<string> {
            return Promise.resolve('authToken');
        }

        protected refreshToken(): Promise<AuthenticatorResult> {
            throw new Error('Method not implemented.');
        }
    }
    class MockCredentialsFactory extends PasswordServiceClientCredentialFactory {
        constructor() {
            super('botAppId', 'botAppPassword');
        }
        createCredentials(): Promise<AppCredentials> {
            return Promise.resolve(new MockBFAppCredentials());
        }
    }

    it('should get auth token when auth is enabled', async () => {
        const postStub = sinonSandbox
            .stub(mockAxios, 'get')
            .returns(Promise.resolve({ data: Buffer.from('file.png'), status: 200, headers: {} }));
        const attachment: Attachment = {
            contentUrl: 'https://smba.trafficmanager.net/v3/attachments/id/views/original',
            contentType: 'image/png',
            name: 'file.png'
        };
        const activity = {
            type: 'message',
            serviceUrl: 'https://smba.trafficmanager.net/',
            text: 'Here is the attachment',
            attachments: [attachment]
        } as Partial<Activity>;

        adapter = new TeamsAdapter({}, new MockCredentialsFactory(), undefined, {});

        downloader = new TeamsAttachmentDownloader({
            botAppId: 'botAppId',
            adapter: adapter
        });

        const [context, state] = await createTestTurnContextAndState(adapter, activity);

        const result = await downloader.downloadFiles(context, state);

        assert.equal(postStub.calledOnce, true);

        assert.deepEqual(result, [
            {
                content: Buffer.from('file.png', 'binary'),
                contentType: 'image/png',
                contentUrl: 'https://smba.trafficmanager.net/v3/attachments/id/views/original'
            }
        ]);
        assert.equal(createStub.called, true);
    });

    it('should get auth token when auth is enabled for gov', async () => {
        const postStub = sinonSandbox
            .stub(mockAxios, 'get')
            .returns(Promise.resolve({ data: Buffer.from('file.png'), status: 200, headers: {} }));
        const attachment: Attachment = {
            contentUrl: 'https://smba.infra.gov.teams.microsoft.us/v3/attachments/id/views/original',
            contentType: 'image/png',
            name: 'file.png'
        };
        const activity = {
            type: 'message',
            serviceUrl: 'https://smba.infra.gov.teams.microsoft.us/',
            text: 'Here is the attachment',
            attachments: [attachment]
        } as Partial<Activity>;

        adapter = new TeamsAdapter(
            {
                ToChannelFromBotLoginUrl: GovernmentConstants.ToChannelFromBotLoginUrl,
                ToChannelFromBotOAuthScope: GovernmentConstants.ToChannelFromBotOAuthScope,
                CallerId: CallerIdConstants.USGovChannel
            },
            new MockCredentialsFactory(),
            undefined,
            {}
        );

        downloader = new TeamsAttachmentDownloader({
            botAppId: 'botAppId',
            adapter: adapter
        });

        const [context, state] = await createTestTurnContextAndState(adapter, activity);

        const result = await downloader.downloadFiles(context, state);

        assert.equal(postStub.calledOnce, true);

        assert.deepEqual(result, [
            {
                content: Buffer.from('file.png', 'binary'),
                contentType: 'image/png',
                contentUrl: 'https://smba.infra.gov.teams.microsoft.us/v3/attachments/id/views/original'
            }
        ]);
        assert.equal(createStub.called, true);
    });

    it('should get auth token when auth is enabled for gov with no audience', async () => {
        const postStub = sinonSandbox
            .stub(mockAxios, 'get')
            .returns(Promise.resolve({ data: Buffer.from('file.png'), status: 200, headers: {} }));
        const attachment: Attachment = {
            contentUrl: 'https://smba.infra.gov.teams.microsoft.us/v3/attachments/id/views/original',
            contentType: 'image/png',
            name: 'file.png'
        };
        const activity = {
            type: 'message',
            serviceUrl: 'https://smba.infra.gov.teams.microsoft.us/',
            text: 'Here is the attachment',
            attachments: [attachment]
        } as Partial<Activity>;

        adapter = new TeamsAdapter(
            {
                ToChannelFromBotLoginUrl: GovernmentConstants.ToChannelFromBotLoginUrl,
                CallerId: CallerIdConstants.USGovChannel
            },
            new MockCredentialsFactory(),
            undefined,
            {}
        );

        downloader = new TeamsAttachmentDownloader({
            botAppId: 'botAppId',
            adapter: adapter
        });

        const [context, state] = await createTestTurnContextAndState(adapter, activity);

        const result = await downloader.downloadFiles(context, state);

        assert.equal(postStub.calledOnce, true);

        assert.deepEqual(result, [
            {
                content: Buffer.from('file.png', 'binary'),
                contentType: 'image/png',
                contentUrl: 'https://smba.infra.gov.teams.microsoft.us/v3/attachments/id/views/original'
            }
        ]);
        assert.equal(createStub.called, true);
    });
});

describe('TeamsAttachmentDownloader token protection', () => {
    const media = 'https://smba.trafficmanager.net/v3/attachments/id/views/original';
    const custom = 'https://files.example/file';
    const document = 'application/vnd.microsoft.teams.file.download.info';
    let sandbox: sinon.SinonSandbox;
    let client: AxiosInstance;
    let downloader: TeamsAttachmentDownloader;
    let adapter: TeamsAdapter;
    let credentials: MicrosoftAppCredentials;
    let tokenCalls: sinon.SinonStub;
    let credentialCalls: sinon.SinonStub;
    let requests: { url: string; authorization: string | undefined; maxRedirects: number | undefined }[];
    let replies: { status: number; location?: string | string[]; rawHeaders?: string[] }[];
    let transport: AxiosInstance['defaults']['adapter'];

    beforeEach(() => {
        sandbox = createSandbox();
        client = axios.create({ proxy: false });
        transport = client.defaults.adapter;
        sandbox.stub(axios, 'create').returns(client);
        credentials = new MicrosoftAppCredentials('botAppId', 'password');
        tokenCalls = sandbox.stub(credentials, 'getToken').resolves('fake-token');
        const factory = new PasswordServiceClientCredentialFactory('botAppId', 'password');
        credentialCalls = sandbox.stub(factory, 'createCredentials').resolves(credentials);
        adapter = new TeamsAdapter({}, factory, undefined, {});
        downloader = new TeamsAttachmentDownloader({ botAppId: 'botAppId', adapter });
        requests = [];
        replies = [];
        client.defaults.adapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse<Buffer>> => {
            const authorization = config.headers.get('Authorization');
            requests.push({
                url: config.url!,
                authorization: typeof authorization === 'string' ? authorization : undefined,
                maxRedirects: config.maxRedirects
            });
            const reply = replies.shift() ?? { status: 200 };
            return {
                data: Buffer.from('file.png'),
                status: reply.status,
                statusText: '',
                headers: { location: reply.location },
                config,
                request: { res: { rawHeaders: reply.rawHeaders ?? [] } }
            };
        };
    });

    afterEach(() => sandbox.restore());

    /**
     * Exercises the downloader through a complete turn.
     * @param {Attachment[]} attachments Turn attachments.
     * @param {Partial<Activity>} overrides Activity fields to override.
     * @returns {Promise<InputFile[]>} Downloaded files.
     */
    async function download(attachments: Attachment[], overrides: Partial<Activity> = {}): Promise<InputFile[]> {
        const [context, state] = await createTestTurnContextAndState(adapter, {
            type: 'message',
            serviceUrl: 'https://smba.trafficmanager.net/',
            attachments,
            ...overrides
        });
        return downloader.downloadFiles(context, state);
    }

    /**
     * Creates remote attachment metadata for routing tests.
     * @param {string} url Download URL.
     * @param {string} contentType Attachment MIME type.
     * @returns {Attachment} Remote attachment.
     */
    function attachment(url: string, contentType = 'image/png'): Attachment {
        return { contentUrl: url, contentType };
    }

    it('onlyTrustedMediaGetsToken', async () => {
        client.defaults.headers.common.Authorization = 'inherited-credential';
        await download([attachment(custom), attachment(media), attachment('http://localhost/file')]);
        assert.deepEqual(
            requests.map((r) => r.authorization),
            [undefined, 'Bearer fake-token', undefined]
        );
        assert.equal(credentialCalls.callCount, 1);
        assert.ok(requests.every((r) => r.maxRedirects === 0));
    });

    it('tokenFollowsActivityServiceUrl', async () => {
        const tenantMedia =
            'https://smba.trafficmanager.net/amer/72f988bf-86f1-41af-91ab-2d7cd011db47/v3/attachments/id/views/original';
        await download([attachment(media), attachment(tenantMedia)], {
            serviceUrl: 'https://smba.trafficmanager.net/amer/72f988bf-86f1-41af-91ab-2d7cd011db47/'
        });
        await download([attachment(media)], { serviceUrl: undefined });
        assert.deepEqual(
            requests.map((r) => r.authorization),
            [undefined, 'Bearer fake-token', undefined]
        );
    });

    it('documentsStayAnonymous', async () => {
        await download([{ ...attachment(media, document), content: { downloadUrl: custom } }]);
        assert.equal(requests[0].authorization, undefined);
        assert.equal(requests[0].url, media);
        assert.equal(credentialCalls.callCount, 0);
    });

    it('keepsContentUrlSelection', async () => {
        await download([{ ...attachment(custom), content: { downloadUrl: media } }]);
        assert.equal(requests[0].url, custom);
        assert.equal(requests[0].authorization, undefined);
        assert.equal(credentialCalls.callCount, 0);
    });

    it('doesNotShareHeadersAcrossFilesOrTurns', async () => {
        const files = await download([
            attachment(media, document),
            attachment(media),
            attachment(custom),
            attachment('http://localhost/file'),
            { contentType: 'image/png', content: Buffer.from('embedded') },
            attachment(media)
        ]);
        await download([attachment(custom)]);
        assert.deepEqual(
            requests.map((r) => r.authorization),
            [undefined, 'Bearer fake-token', undefined, undefined, 'Bearer fake-token', undefined]
        );
        assert.deepEqual(
            files.map((file) => file.contentUrl),
            [media, media, custom, 'http://localhost/file', undefined, media]
        );
        assert.equal(credentialCalls.callCount, 1);
        await download([attachment(media)]);
        assert.equal(credentialCalls.callCount, 2);
    });

    for (const [location, expected] of [
        ['/v3/attachments/next/views/original', 'Bearer fake-token'],
        ['/other', undefined],
        ['https://smba.infra.gov.teams.microsoft.us/v3/attachments/id/views/original', undefined],
        ['https://smba.trafficmanager.net:444/v3/attachments/id/views/original', undefined],
        ['http://smba.trafficmanager.net/v3/attachments/id/views/original', undefined],
        ['https://%73mba.trafficmanager.net/v3/attachments/id/views/original', undefined],
        ['//%73mba.trafficmanager.net/v3/attachments/id/views/original', undefined],
        ['https://smba\u3002trafficmanager.net/v3/attachments/id/views/original', undefined],
        [`${media}#fragment`, undefined],
        [custom, undefined]
    ]) {
        it(`scopes redirect token for ${location}`, async () => {
            replies.push({ status: 302, location });
            await download([attachment(media)]);
            assert.deepEqual(
                requests.map((r) => r.authorization),
                ['Bearer fake-token', expected]
            );
        });
    }

    it('neverRestoresRedirectToken', async () => {
        replies.push({ status: 302, location: custom }, { status: 302, location: media });
        await download([attachment(media)]);
        assert.deepEqual(
            requests.map((r) => r.authorization),
            ['Bearer fake-token', undefined, undefined]
        );
    });

    it('anonymousRedirectCannotGainToken', async () => {
        replies.push({ status: 302, location: media });
        await download([attachment(custom)]);
        assert.deepEqual(
            requests.map((r) => r.authorization),
            [undefined, undefined]
        );
        assert.equal(credentialCalls.callCount, 0);
    });

    for (const status of [301, 302, 303, 307, 308]) {
        it(`follows redirect ${status}`, async () => {
            replies.push({ status, location: '/v3/attachments/next/views/original' });
            await download([attachment(media)]);
            assert.equal(requests.length, 2);
        });
    }

    for (const reply of [
        { status: 300, location: '/next' },
        { status: 304, location: '/next' },
        { status: 305, location: '/next' },
        { status: 306, location: '/next' },
        { status: 302 },
        { status: 302, location: '' },
        { status: 302, location: 'http://[' },
        { status: 302, location: 'file:///tmp/file' },
        { status: 302, location: ['/one', '/two'] },
        { status: 302, location: '/one', rawHeaders: ['Location', '/one', 'location', '/two'] }
    ]) {
        it(`rejects invalid redirect ${JSON.stringify(reply)}`, async () => {
            replies.push(reply);
            await assert.rejects(download([attachment(media + '?signed=secret-value')]), (error: Error) => {
                assert.ok(!error.message.includes('secret-value') && !error.message.includes('fake-token'));
                return true;
            });
            assert.equal(requests.length, 1);
        });
    }

    it('capsRedirectsAtFive', async () => {
        replies.push(...Array.from({ length: 6 }, () => ({ status: 302, location: media })));
        await assert.rejects(download([attachment(media)]), /redirect/i);
        assert.equal(requests.length, 6);
    });

    it('blankEnabledAuthTokenFailsBeforeRequest', async () => {
        tokenCalls.resolves(' ');
        await assert.rejects(download([attachment(media)]), /token/i);
        assert.equal(requests.length, 0);
    });

    it('propagates credential failures before requesting', async () => {
        credentialCalls.rejects(new Error('credential failure'));
        await assert.rejects(download([attachment(media)]), /credential failure/);
        assert.equal(requests.length, 0);
    });

    for (const { login, scope, expectedScope } of [
        { login: '', scope: '', expectedScope: 'https://api.botframework.com' },
        {
            login: GovernmentConstants.ToChannelFromBotLoginUrl,
            scope: '',
            expectedScope: GovernmentConstants.ToChannelFromBotOAuthScope
        },
        {
            login: GovernmentConstants.ToChannelFromBotLoginUrl,
            scope: 'custom-audience',
            expectedScope: 'custom-audience'
        }
    ]) {
        it(`preserves credential arguments for ${login || 'public'} ${scope}`, async () => {
            adapter = new TeamsAdapter(
                { ToChannelFromBotLoginUrl: login, ToChannelFromBotOAuthScope: scope || undefined },
                adapter.credentialsFactory,
                undefined,
                {}
            );
            downloader = new TeamsAttachmentDownloader({ botAppId: 'botAppId', adapter });
            await download([attachment(media)]);
            assert.deepEqual(credentialCalls.firstCall.args, [
                'botAppId',
                expectedScope,
                (login || 'https://login.microsoftonline.com/botframework.com').toLowerCase(),
                true
            ]);
        });
    }

    it('allows disabled-auth media anonymously', async () => {
        sandbox.stub(adapter.credentialsFactory, 'isAuthenticationDisabled').resolves(true);
        await download([attachment(media)]);
        assert.equal(requests[0].authorization, undefined);
        assert.equal(credentialCalls.callCount, 0);
    });

    it('does not acquire credentials for embedded content', async () => {
        await download([{ contentType: 'image/png', content: Buffer.from('embedded') }]);
        assert.equal(credentialCalls.callCount, 0);
        assert.equal(requests.length, 0);
    });

    it('usesManualAxiosRedirectsOnLoopback', async () => {
        client.defaults.adapter = transport;
        client.defaults.headers.common.Authorization = 'inherited-credential';
        const seen: (string | undefined)[] = [];
        const server = createServer((request, response) => {
            seen.push(request.headers.authorization);
            if (request.url === '/duplicate') {
                response.writeHead(302, { Location: ['/end', '/other'] }).end();
            } else if (request.url === '/start') {
                response.writeHead(302, { Location: '/end' }).end();
            } else if (request.url === '/error') {
                response.writeHead(503).end('failure');
            } else {
                response.end('file.png');
            }
        });
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(0, resolve);
        });
        try {
            const address = server.address();
            assert.ok(address && typeof address !== 'string');
            const root = `http://localhost:${address.port}`;
            const result = await download([attachment(`${root}/start`, 'image/*')]);
            assert.deepEqual(result, [
                {
                    content: Buffer.from('file.png'),
                    contentType: 'image/png',
                    contentUrl: `${root}/start`
                }
            ]);
            await assert.rejects(download([attachment(`${root}/duplicate`)]), /redirect/i);
            await assert.rejects(download([attachment(`${root}/error`)]), /503/);
            assert.deepEqual(seen, [undefined, undefined, undefined, undefined]);
            assert.equal(credentialCalls.callCount, 0);
        } finally {
            await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
        }
    });
});
