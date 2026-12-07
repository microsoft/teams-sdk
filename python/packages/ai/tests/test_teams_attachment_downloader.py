"""
Copyright (c) Microsoft Corporation. All rights reserved.
Licensed under the MIT License.
"""

import asyncio
import json
from dataclasses import dataclass
from typing import Optional
from unittest import IsolatedAsyncioTestCase, mock

import pytest
from aiohttp import ClientSession, web
from botbuilder.schema import Attachment
from botframework.connector.auth import (
    Authentication,
    CallerIdConstants,
    GovernmentConstants,
    MicrosoftAppCredentials,
    PasswordServiceClientCredentialFactory,
)
from multidict import CIMultiDict

from teams.input_file import InputFile
from teams.teams_adapter import TeamsAdapter
from teams.teams_attachment_downloader import (
    TeamsAttachmentDownloader,
    TeamsAttachmentDownloaderOptions,
)


class MockBFAppCredentials(MicrosoftAppCredentials):
    def __init__(self):
        super().__init__(app_id="botAppId", password="botAppPassword")

    def get_access_token(self, force_refresh: bool = False) -> str:
        return "authToken"


class MockCredentialsFactory(PasswordServiceClientCredentialFactory):
    def __init__(self):
        super().__init__(app_id="botAppId", password="botAppPassword")

    async def create_credentials(
        self,
        app_id: str,
        oauth_scope: str,
        login_endpoint: str,
        validate_authority: bool,
    ) -> Authentication:
        return MockBFAppCredentials()


@dataclass
class MockConfiguration:
    # pylint: disable=invalid-name
    # Need to replicate constants in configuration object
    TO_CHANNEL_FROM_BOT_LOGIN_URL: Optional[str] = ""
    TO_CHANNEL_FROM_BOT_OAUTH_SCOPE: Optional[str] = ""
    CALLER_ID: Optional[str] = ""


class MockedResponse:
    def __init__(self, status: int = 200, locations: Optional[list[str]] = None) -> None:
        self.status = status
        self.headers = CIMultiDict(("Location", value) for value in locations or [])

    async def read(self) -> bytes:
        return bytes("file.png", "utf-8")


MEDIA = "https://smba.trafficmanager.net/v3/attachments/id/views/original"
CUSTOM = "https://files.example/file"
DOCUMENT = "application/vnd.microsoft.teams.file.download.info"


@dataclass
class DownloadCapture:
    downloader: TeamsAttachmentDownloader
    configuration: MockConfiguration
    create_credentials: mock.AsyncMock
    token: mock.MagicMock
    disabled: mock.AsyncMock
    get: mock.MagicMock
    responses: list[MockedResponse]
    contexts: list[mock.MagicMock]
    requests: list[tuple[str, Optional[str], bool]]

    async def download(
        self,
        *attachments: Attachment,
        service_url: Optional[str] = "https://smba.trafficmanager.net/",
    ) -> list[InputFile]:
        context = mock.MagicMock()
        context.activity.attachments = attachments
        context.activity.service_url = service_url
        return await self.downloader.download_files(context)


@pytest.fixture
def capture(monkeypatch: pytest.MonkeyPatch) -> DownloadCapture:
    credentials = MockBFAppCredentials()
    token = mock.MagicMock(return_value="fake-token")
    monkeypatch.setattr(credentials, "get_access_token", token)
    factory = MockCredentialsFactory()
    create_credentials = mock.AsyncMock(return_value=credentials)
    disabled = mock.AsyncMock(return_value=False)
    monkeypatch.setattr(factory, "create_credentials", create_credentials)
    monkeypatch.setattr(factory, "is_authentication_disabled", disabled)
    configuration = MockConfiguration()
    downloader = TeamsAttachmentDownloader(
        TeamsAttachmentDownloaderOptions(
            bot_app_id="botAppId",
            adapter=TeamsAdapter(configuration, credentials_factory=factory),
        )
    )
    responses: list[MockedResponse] = []
    contexts: list[mock.MagicMock] = []
    requests: list[tuple[str, Optional[str], bool]] = []

    def get(url: str, headers: dict[str, str], allow_redirects: bool = True) -> mock.MagicMock:
        requests.append((url, headers.get("Authorization"), allow_redirects))
        context = mock.MagicMock()
        context.__aenter__.return_value = responses.pop(0) if responses else MockedResponse()
        contexts.append(context)
        return context

    get_mock = mock.MagicMock(side_effect=get)
    monkeypatch.setattr("aiohttp.ClientSession.get", get_mock)
    return DownloadCapture(
        downloader,
        configuration,
        create_credentials,
        token,
        disabled,
        get_mock,
        responses,
        contexts,
        requests,
    )


def remote(
    url: str, content_type: str = "image/png", download_url: Optional[str] = None
) -> Attachment:
    return Attachment(
        content_url=url,
        content_type=content_type,
        content={"downloadUrl": download_url} if download_url else None,
    )


@pytest.mark.asyncio
async def test_actual_override_controls_token(capture: DownloadCapture) -> None:
    await capture.download(remote(CUSTOM, download_url=MEDIA), remote(MEDIA, download_url=CUSTOM))
    assert capture.requests == [(MEDIA, "Bearer fake-token", False), (CUSTOM, None, False)]
    assert capture.create_credentials.await_count == 1


@pytest.mark.asyncio
async def test_token_follows_activity_service_url(capture: DownloadCapture) -> None:
    tenant_service = "https://smba.trafficmanager.net/amer/72f988bf-86f1-41af-91ab-2d7cd011db47/"
    tenant_media = tenant_service + "v3/attachments/id/views/original"
    await capture.download(
        remote(MEDIA),
        remote(tenant_media),
        service_url=tenant_service,
    )
    await capture.download(remote(MEDIA), service_url=None)
    assert [authorization for _, authorization, _ in capture.requests] == [
        None,
        "Bearer fake-token",
        None,
    ]


@pytest.mark.asyncio
async def test_document_never_uses_token(capture: DownloadCapture) -> None:
    await capture.download(remote(CUSTOM, DOCUMENT, MEDIA), remote(MEDIA, DOCUMENT))
    assert capture.requests == [(MEDIA, None, False), (MEDIA, None, False)]
    assert capture.create_credentials.await_count == 0


@pytest.mark.asyncio
async def test_mixed_batch_and_next_turn_are_isolated(capture: DownloadCapture) -> None:
    files = await capture.download(
        remote(MEDIA, DOCUMENT),
        remote(MEDIA),
        remote(CUSTOM),
        remote("http://localhost/f"),
        Attachment(content_type="image/png", content=b"embedded"),
        remote(MEDIA),
    )
    await capture.download(remote(CUSTOM))
    assert [request[1] for request in capture.requests] == [
        None,
        "Bearer fake-token",
        None,
        None,
        "Bearer fake-token",
        None,
    ]
    assert [file.content_url for file in files] == [
        MEDIA,
        MEDIA,
        CUSTOM,
        "http://localhost/f",
        None,
        MEDIA,
    ]
    assert capture.create_credentials.await_count == 1
    await capture.download(remote(MEDIA))
    assert capture.create_credentials.await_count == 2


@pytest.mark.asyncio
async def test_embedded_does_not_acquire_token(capture: DownloadCapture) -> None:
    files = await capture.download(Attachment(content_type="image/png", content=b"embedded"))
    assert files == [InputFile(b"embedded", "image/png", None)]
    assert capture.create_credentials.await_count == 0
    assert not capture.requests


@pytest.mark.asyncio
async def test_disabled_auth_stays_anonymous(capture: DownloadCapture) -> None:
    capture.disabled.return_value = True
    await capture.download(remote(MEDIA))
    assert capture.requests == [(MEDIA, None, False)]
    assert capture.create_credentials.await_count == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
async def test_supported_redirects(capture: DownloadCapture, status: int) -> None:
    capture.responses.append(MockedResponse(status, ["/v3/attachments/next/views/original"]))
    await capture.download(remote(MEDIA))
    assert capture.requests == [
        (MEDIA, "Bearer fake-token", False),
        (MEDIA.replace("/id/", "/next/"), "Bearer fake-token", False),
    ]
    assert all(context.__aexit__.await_count == 1 for context in capture.contexts)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "location",
    [
        CUSTOM,
        "/other",
        MEDIA.replace("trafficmanager.net", "infra.gov.teams.microsoft.us"),
        MEDIA.replace(".net/", ".net:444/"),
        MEDIA.replace("https:", "http:"),
        MEDIA.replace("smba", "%73mba"),
        MEDIA + "#fragment",
    ],
)
async def test_redirect_loses_token(capture: DownloadCapture, location: str) -> None:
    capture.responses.append(MockedResponse(302, [location]))
    await capture.download(remote(MEDIA))
    assert [request[1] for request in capture.requests] == ["Bearer fake-token", None]


@pytest.mark.asyncio
async def test_never_restores_redirect_token(capture: DownloadCapture) -> None:
    capture.responses.extend([MockedResponse(302, [CUSTOM]), MockedResponse(302, [MEDIA])])
    await capture.download(remote(MEDIA))
    assert [request[1] for request in capture.requests] == ["Bearer fake-token", None, None]


@pytest.mark.asyncio
async def test_anonymous_cannot_gain_token(capture: DownloadCapture) -> None:
    capture.responses.append(MockedResponse(302, [MEDIA]))
    await capture.download(remote(CUSTOM))
    assert [request[1] for request in capture.requests] == [None, None]
    assert capture.create_credentials.await_count == 0


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "locations"),
    [
        (300, ["/next"]),
        (304, ["/next"]),
        (305, ["/next"]),
        (306, ["/next"]),
        (302, []),
        (302, [""]),
        (302, ["/one", "/two"]),
        (302, ["http://["]),
        (302, ["file:///tmp/file"]),
        (302, ["/bad\nlocation"]),
    ],
)
async def test_ambiguous_redirect_is_rejected(
    capture: DownloadCapture, status: int, locations: list[str]
) -> None:
    capture.responses.append(MockedResponse(status, locations))
    with pytest.raises(ValueError, match="redirect") as error:
        await capture.download(remote(MEDIA + "?signed=secret-value"))
    assert "secret-value" not in str(error.value)
    assert "fake-token" not in str(error.value)
    assert len(capture.requests) == 1
    assert capture.contexts[0].__aexit__.await_count == 1


@pytest.mark.asyncio
async def test_redirect_cap(capture: DownloadCapture) -> None:
    capture.responses.extend(MockedResponse(302, [MEDIA]) for _ in range(6))
    with pytest.raises(ValueError, match="redirect"):
        await capture.download(remote(MEDIA))
    assert len(capture.requests) == 6
    assert all(context.__aexit__.await_count == 1 for context in capture.contexts)


@pytest.mark.asyncio
async def test_blank_enabled_auth_token_fails_before_request(capture: DownloadCapture) -> None:
    capture.token.return_value = " "
    with pytest.raises(ValueError, match="token"):
        await capture.download(remote(MEDIA))
    assert not capture.requests


@pytest.mark.asyncio
async def test_credential_failure_propagates(capture: DownloadCapture) -> None:
    capture.create_credentials.side_effect = RuntimeError("credential failure")
    with pytest.raises(RuntimeError, match="credential failure"):
        await capture.download(remote(MEDIA))
    assert not capture.requests


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("login", "scope", "expected_scope"),
    [
        ("", "", "https://api.botframework.com"),
        (
            GovernmentConstants.TO_CHANNEL_FROM_BOT_LOGIN_URL,
            "",
            GovernmentConstants.TO_CHANNEL_FROM_BOT_OAUTH_SCOPE,
        ),
        (GovernmentConstants.TO_CHANNEL_FROM_BOT_LOGIN_URL, "custom-audience", "custom-audience"),
    ],
)
async def test_authentication_arguments(
    capture: DownloadCapture, login: str, scope: str, expected_scope: str
) -> None:
    capture.configuration.TO_CHANNEL_FROM_BOT_LOGIN_URL = login
    capture.configuration.TO_CHANNEL_FROM_BOT_OAUTH_SCOPE = scope
    await capture.download(remote(MEDIA))
    capture.create_credentials.assert_awaited_once_with(
        "botAppId",
        expected_scope,
        login or "https://login.microsoftonline.com/botframework.com",
        True,
    )


@pytest.mark.asyncio
async def test_cancellation_closes_response_and_session(
    capture: DownloadCapture, monkeypatch: pytest.MonkeyPatch
) -> None:
    response = MockedResponse()
    monkeypatch.setattr(response, "read", mock.AsyncMock(side_effect=asyncio.CancelledError))
    capture.responses.append(response)
    sessions: list[ClientSession] = []
    original_enter = ClientSession.__aenter__

    async def enter(session: ClientSession) -> ClientSession:
        sessions.append(session)
        return await original_enter(session)

    monkeypatch.setattr(ClientSession, "__aenter__", enter)
    with pytest.raises(asyncio.CancelledError):
        await capture.download(remote(MEDIA))
    assert capture.contexts[0].__aexit__.await_count == 1
    assert len(sessions) == 1 and sessions[0].closed


@pytest.mark.asyncio
async def test_real_aiohttp_anonymous_redirects() -> None:
    seen: list[Optional[str]] = []

    async def handle(request: web.Request) -> web.Response:
        seen.append(request.headers.get("Authorization"))
        if request.path == "/duplicate":
            return web.Response(status=302, headers=[("Location", "/end"), ("Location", "/other")])
        if request.path == "/start":
            return web.Response(status=302, headers={"Location": "/end"})
        return web.Response(status=500, body=b"file.png")

    app = web.Application()
    app.router.add_get("/{path}", handle)
    runner = web.AppRunner(app)
    await runner.setup()
    try:
        await web.TCPSite(runner, "127.0.0.1", 0).start()
        root = f"http://127.0.0.1:{runner.addresses[0][1]}"
        factory = MockCredentialsFactory()
        with mock.patch.object(
            factory,
            "create_credentials",
            new_callable=mock.AsyncMock,
            side_effect=AssertionError("Anonymous downloads must not acquire credentials"),
        ) as creds:
            downloader = TeamsAttachmentDownloader(
                TeamsAttachmentDownloaderOptions(
                    bot_app_id="botAppId", adapter=TeamsAdapter({}, credentials_factory=factory)
                )
            )
            context = mock.MagicMock()
            context.activity.attachments = [remote(CUSTOM, "image/*", root + "/start")]
            assert await downloader.download_files(context) == [
                InputFile(b"file.png", "image/png", CUSTOM)
            ]
            context.activity.attachments = [remote(CUSTOM, download_url=root + "/duplicate")]
            with pytest.raises(ValueError, match="redirect"):
                await downloader.download_files(context)
            assert seen == [None, None, None]
            assert creds.await_count == 0
    finally:
        await runner.cleanup()


class TestTeamsAttachmentDownloader(IsolatedAsyncioTestCase):
    def create_mock_context(
        self, channel_id="channel1", bot_id="bot1", conversation_id="conversation1", user_id="user1"
    ):
        context = mock.MagicMock()
        context.activity.channel_id = channel_id
        context.activity.recipient.id = bot_id
        context.activity.conversation.id = conversation_id
        context.activity.from_property.id = user_id
        context.activity.service_url = "https://smba.trafficmanager.net/"
        return context

    async def test_empty_attachments(self):
        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = []
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(bot_app_id="botAppId", adapter=TeamsAdapter({}))
        )

        input_files = await downloader.download_files(context)

        self.assertEqual(input_files, [])

    async def test_no_attachments(self):
        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(bot_app_id="botAppId", adapter=TeamsAdapter({}))
        )

        input_files = await downloader.download_files(context)

        self.assertEqual(input_files, [])

    async def test_html_attachment(self):
        attachment = Attachment(
            content_url="https://example.com/file.png", content_type="text/html", name="file.png"
        )

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(bot_app_id="botAppId", adapter=TeamsAdapter({}))
        )

        input_files = await downloader.download_files(context)

        self.assertEqual(input_files, [])

    @mock.patch("aiohttp.ClientSession.get")
    async def test_should_download_file(self, mock_get):
        response_obj = MockedResponse()
        mock_get.return_value.__aenter__.return_value = response_obj
        mocked_content = await response_obj.read()
        attachment = Attachment(
            content_url="https://example.com/file.png", content_type="image/png", name="file.png"
        )

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(bot_app_id="botAppId", adapter=TeamsAdapter({}))
        )

        input_files = await downloader.download_files(context)

        assert mock_get.call_count == 1
        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=mocked_content,
                    content_type="image/png",
                    content_url="https://example.com/file.png",
                )
            ],
        )

    @mock.patch("aiohttp.ClientSession.get")
    async def test_should_download_file_with_download_url(self, mock_get):
        response_obj = MockedResponse()
        mock_get.return_value.__aenter__.return_value = response_obj
        mocked_content = await response_obj.read()
        attachment = Attachment(
            content_url="https://example.com/file.png",
            content_type="image/png",
            name="file.png",
            content={"downloadUrl": "https://example.com/special_download_url_file.png"},
        )

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(bot_app_id="botAppId", adapter=TeamsAdapter({}))
        )

        input_files = await downloader.download_files(context)

        assert mock_get.call_count == 1
        assert mock_get.call_args[0][0] == "https://example.com/special_download_url_file.png"
        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=mocked_content,
                    content_type="image/png",
                    content_url="https://example.com/file.png",
                )
            ],
        )

    @mock.patch("aiohttp.ClientSession.get")
    async def test_should_download_local_file(self, mock_get):
        response_obj = MockedResponse()
        mock_get.return_value.__aenter__.return_value = response_obj
        mocked_content = await response_obj.read()
        attachment = Attachment(
            content_url="http://localhost:3978/file.png", content_type="image/png", name="file.png"
        )

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(bot_app_id="botAppId", adapter=TeamsAdapter({}))
        )

        input_files = await downloader.download_files(context)

        assert mock_get.call_count == 1
        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=mocked_content,
                    content_type="image/png",
                    content_url="http://localhost:3978/file.png",
                )
            ],
        )

    async def test_buffered_attachment(self):
        attachment = Attachment(
            content=json.dumps("file.png").encode("utf-8"),
            content_type="image/png",
            name="file.png",
        )

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(bot_app_id="botAppId", adapter=TeamsAdapter({}))
        )

        input_files = await downloader.download_files(context)

        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=json.dumps("file.png").encode("utf-8"),
                    content_type="image/png",
                    content_url=None,
                )
            ],
        )

    async def test_invalid_http_attachment(self):
        attachment = Attachment(
            content_url="http://example.com/file.png", content_type="image/png", name="file.png"
        )

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(bot_app_id="botAppId", adapter=TeamsAdapter({}))
        )

        input_files = await downloader.download_files(context)

        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=bytes(),
                    content_type="image/png",
                    content_url="http://example.com/file.png",
                )
            ],
        )

    @mock.patch("aiohttp.ClientSession.get")
    async def test_should_update_mime_content_type(self, mock_get):
        response_obj = MockedResponse()
        mock_get.return_value.__aenter__.return_value = response_obj
        mocked_content = await response_obj.read()
        attachment = Attachment(
            content_url="https://example.com/file.png", content_type="image/*", name="file.png"
        )

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(bot_app_id="botAppId", adapter=TeamsAdapter({}))
        )

        input_files = await downloader.download_files(context)

        assert mock_get.call_count == 1
        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=mocked_content,
                    content_type="image/png",
                    content_url="https://example.com/file.png",
                )
            ],
        )

    @mock.patch("aiohttp.ClientSession.get")
    async def test_should_download_file_with_enabled_auth(self, mock_get):
        response_obj = MockedResponse()
        mock_get.return_value.__aenter__.return_value = response_obj
        mocked_content = await response_obj.read()
        attachment = Attachment(content_url=MEDIA, content_type="image/png", name="file.png")

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(
                bot_app_id="botAppId",
                adapter=TeamsAdapter({}, credentials_factory=MockCredentialsFactory()),
            )
        )

        input_files = await downloader.download_files(context)

        assert mock_get.call_count == 1
        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=mocked_content,
                    content_type="image/png",
                    content_url=MEDIA,
                )
            ],
        )

    @mock.patch("aiohttp.ClientSession.get")
    async def test_should_download_file_with_enabled_auth_with_audience(self, mock_get):
        response_obj = MockedResponse()
        mock_get.return_value.__aenter__.return_value = response_obj
        mocked_content = await response_obj.read()
        attachment = Attachment(content_url=MEDIA, content_type="image/png", name="file.png")

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        config = MockConfiguration(
            TO_CHANNEL_FROM_BOT_OAUTH_SCOPE=GovernmentConstants.TO_CHANNEL_FROM_BOT_OAUTH_SCOPE
        )
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(
                bot_app_id="botAppId",
                adapter=TeamsAdapter(
                    config,
                    credentials_factory=MockCredentialsFactory(),
                ),
            )
        )

        input_files = await downloader.download_files(context)

        assert mock_get.call_count == 1
        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=mocked_content,
                    content_type="image/png",
                    content_url=MEDIA,
                )
            ],
        )

    @mock.patch("aiohttp.ClientSession.get")
    async def test_should_download_file_with_enabled_auth_gov(self, mock_get):
        response_obj = MockedResponse()
        mock_get.return_value.__aenter__.return_value = response_obj
        mocked_content = await response_obj.read()
        attachment = Attachment(content_url=MEDIA, content_type="image/png", name="file.png")

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(
                bot_app_id="botAppId",
                adapter=TeamsAdapter(
                    MockConfiguration(
                        GovernmentConstants.TO_CHANNEL_FROM_BOT_LOGIN_URL,
                        GovernmentConstants.TO_CHANNEL_FROM_BOT_OAUTH_SCOPE,
                        CallerIdConstants.us_gov_channel,
                    ),
                    credentials_factory=MockCredentialsFactory(),
                ),
            )
        )

        input_files = await downloader.download_files(context)

        assert mock_get.call_count == 1
        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=mocked_content,
                    content_type="image/png",
                    content_url=MEDIA,
                )
            ],
        )

    @mock.patch("aiohttp.ClientSession.get")
    async def test_should_download_file_with_enabled_auth_no_audience(self, mock_get):
        response_obj = MockedResponse()
        mock_get.return_value.__aenter__.return_value = response_obj
        mocked_content = await response_obj.read()
        attachment = Attachment(content_url=MEDIA, content_type="image/png", name="file.png")

        context = self.create_mock_context()
        context.activity.type = "message"
        context.activity.text = "Here is the attachment"
        context.activity.attachments = [attachment]
        config = MockConfiguration(
            TO_CHANNEL_FROM_BOT_LOGIN_URL=GovernmentConstants.TO_CHANNEL_FROM_BOT_LOGIN_URL,
            CALLER_ID=CallerIdConstants.us_gov_channel,
        )
        downloader = TeamsAttachmentDownloader(
            TeamsAttachmentDownloaderOptions(
                bot_app_id="botAppId",
                adapter=TeamsAdapter(
                    config,
                    credentials_factory=MockCredentialsFactory(),
                ),
            )
        )

        input_files = await downloader.download_files(context)

        assert mock_get.call_count == 1
        self.assertEqual(
            input_files,
            [
                InputFile(
                    content=mocked_content,
                    content_type="image/png",
                    content_url=MEDIA,
                )
            ],
        )
