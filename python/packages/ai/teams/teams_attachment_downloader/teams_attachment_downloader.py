"""
Copyright (c) Microsoft Corporation. All rights reserved.
Licensed under the MIT License.
"""

from __future__ import annotations

import re
from typing import Awaitable, Callable, List, Optional
from urllib.parse import urljoin, urlsplit

import aiohttp
from botbuilder.core import TurnContext
from botbuilder.schema import Attachment
from botframework.connector.auth import AuthenticationConstants, GovernmentConstants

from ..input_file import InputFile, InputFileDownloader
from ._token_policy import get_trusted_media_origin
from .teams_attachment_downloader_options import TeamsAttachmentDownloaderOptions


class TeamsAttachmentDownloader(InputFileDownloader):
    """
    Downloads attachments from Teams using the bot's access token.
    """

    _options: TeamsAttachmentDownloaderOptions

    def __init__(self, options: TeamsAttachmentDownloaderOptions):
        """
        Creates a new instance of the 'TeamsAttachmentDownloader' class

        Args:
            options (TeamsAttachmentDownloaderOptions): The options for configuring the class.
        """
        self._options = options

    async def download_files(self, context: TurnContext) -> List[InputFile]:
        """
        Download any files relative to the current user's input.

        Args:
            context (TurnContext): Context for the current turn of conversation.

        Returns:
            List[InputFile]: The list of input files
        """

        # Filter out HTML attachments
        valid_attachments = []
        attachments = context.activity.attachments

        if attachments is None or len(attachments) == 0:
            return []

        for attachment in attachments:
            if not attachment.content_type.startswith("text/html"):
                valid_attachments.append(attachment)

        if len(valid_attachments) == 0:
            return []

        access_token: Optional[str] = None

        async def get_access_token() -> str:
            nonlocal access_token
            if access_token is None:
                if (
                    await self._options.adapter.credentials_factory.is_authentication_disabled()
                    is False
                ):
                    access_token = await self._get_access_token()
                    if not access_token or not access_token.strip():
                        raise ValueError("Attachment authentication returned an empty bot token.")
                else:
                    access_token = ""
            return access_token

        files: List[InputFile] = []
        for attachment in valid_attachments:
            file = await self._download_file(
                attachment, context.activity.service_url, get_access_token
            )
            if file is not None:
                files.append(file)

        return files

    async def _download_file(
        self,
        attachment: Attachment,
        service_url: Optional[str],
        get_access_token: Callable[[], Awaitable[str]],
    ) -> Optional[InputFile]:
        valid_http = attachment.content_url is not None and attachment.content_url.startswith(
            "https://"
        )
        valid_local_host = attachment.content_url is not None and attachment.content_url.startswith(
            "http://localhost"
        )

        if valid_http or valid_local_host:
            download_url = attachment.content_url
            if attachment.content and isinstance(attachment.content, dict):
                download_url = attachment.content.get("downloadUrl", attachment.content_url)
            origin = (
                None
                if attachment.content_type == "application/vnd.microsoft.teams.file.download.info"
                else get_trusted_media_origin(download_url, service_url)
            )
            access_token = await get_access_token() if origin else ""
            async with aiohttp.ClientSession() as session:
                redirects = 0
                while True:
                    headers = {"Authorization": f"Bearer {access_token}"} if access_token else {}
                    async with session.get(
                        download_url, headers=headers, allow_redirects=False
                    ) as response:
                        if 300 <= response.status < 400:
                            if response.status not in (301, 302, 303, 307, 308) or redirects >= 5:
                                raise ValueError(
                                    "Attachment download received an unsupported redirect or"
                                    " exceeded five redirects."
                                )
                            locations = response.headers.getall("Location", [])
                            if (
                                len(locations) != 1
                                or not locations[0]
                                or "\\" in locations[0]
                                or any(
                                    character.isspace()
                                    or ord(character) < 32
                                    or ord(character) == 127
                                    for character in locations[0]
                                )
                            ):
                                raise ValueError("Invalid attachment redirect location.")
                            location = locations[0]
                            try:
                                next_url = urljoin(download_url, location)
                                parsed = urlsplit(next_url)
                                _ = parsed.port
                                if parsed.scheme not in ("http", "https") or not parsed.hostname:
                                    raise ValueError("Invalid attachment redirect location.")
                            except ValueError:
                                raise ValueError("Invalid attachment redirect location.") from None
                            # Inspect raw absolute authorities before URL parsers normalize aliases.
                            credential_url = (
                                location
                                if re.match(r"[a-zA-Z][a-zA-Z0-9+.-]*:", location)
                                else (
                                    f"{urlsplit(download_url).scheme}:{location}"
                                    if location.startswith("//")
                                    else next_url
                                )
                            )
                            if get_trusted_media_origin(credential_url, service_url) != origin:
                                access_token = ""
                            download_url = next_url
                            redirects += 1
                            continue
                        content = await response.read()

                        content_type = attachment.content_type

                        if content_type == "image/*":
                            content_type = "image/png"

                        return InputFile(content, content_type, attachment.content_url)
        else:
            content = bytes(attachment.content) if attachment.content else bytes()
            return InputFile(content, attachment.content_type, attachment.content_url)

    async def _get_access_token(self) -> str:
        # Normalize the to_channel_from_bot_login_url_prefix (and use a default when undefined).
        # If non-public (specific tenant) login URL is to be used, make sure the full url
        # including tenant ID is provided to TeamsAdapter on setup.
        to_channel_from_bot_login_url_default = (
            AuthenticationConstants.TO_CHANNEL_FROM_BOT_LOGIN_URL_PREFIX
            + AuthenticationConstants.DEFAULT_CHANNEL_AUTH_TENANT
        )

        to_channel_from_bot_login_url = getattr(
            self._options.adapter.configuration, "TO_CHANNEL_FROM_BOT_LOGIN_URL", ""
        )

        if not to_channel_from_bot_login_url:
            to_channel_from_bot_login_url = to_channel_from_bot_login_url_default

        audience = getattr(
            self._options.adapter.configuration, "TO_CHANNEL_FROM_BOT_OAUTH_SCOPE", ""
        )

        # If there is no to_channel_from_bot_login_url set on the provided
        # ConfigurationBotFrameworkAuthenticationOptions, or it starts with
        # 'https://login.microsoftonline.com/', the bot is operating in
        # Public Azure. So we use the Public Azure audience
        # or the specified audience.
        if to_channel_from_bot_login_url.startswith(
            AuthenticationConstants.TO_CHANNEL_FROM_BOT_LOGIN_URL_PREFIX
        ):
            if not audience:
                audience = AuthenticationConstants.TO_CHANNEL_FROM_BOT_OAUTH_SCOPE
        elif to_channel_from_bot_login_url.startswith(
            GovernmentConstants.TO_CHANNEL_FROM_BOT_LOGIN_URL_PREFIX
        ):
            # Or if the bot is operating in US Government Azure, use that audience.
            if not audience:
                audience = GovernmentConstants.TO_CHANNEL_FROM_BOT_OAUTH_SCOPE

        app_creds = await self._options.adapter.credentials_factory.create_credentials(
            self._options.bot_app_id, audience, to_channel_from_bot_login_url, True
        )
        return app_creds.get_access_token()
