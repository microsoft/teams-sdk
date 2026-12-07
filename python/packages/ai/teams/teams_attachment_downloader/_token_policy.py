"""
Copyright (c) Microsoft Corporation. All rights reserved.
Licensed under the MIT License.
"""

import re
from typing import Optional, Tuple


_TENANT = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
_SERVICE_TENANT = re.compile(rf"/({_TENANT})/\Z")
_MEDIA_ROUTE = re.compile(rf"(?:({_TENANT})/)?v3/attachments/[^/]+/views/[^/]+")


def _parse(url: object) -> Optional[Tuple[str, str]]:
    if (
        not isinstance(url, str)
        or "\\" in url
        or any(
            character.isspace() or ord(character) < 32 or ord(character) == 127 for character in url
        )
    ):
        return None
    match = re.fullmatch(
        r"https://([a-z0-9.-]+)(?::443)?(/[^?#]*)?(?:\?[^#]*)?", url, re.ASCII | re.IGNORECASE
    )
    if not match:
        return None
    path = match[2] or "/"
    if re.search(r"%(?:2e|2f|5c)", path, re.IGNORECASE) or any(
        segment in (".", "..") for segment in path.split("/")
    ):
        return None
    return f"https://{match[1].lower()}", path


def get_trusted_media_origin(url: str, service_url: Optional[str]) -> Optional[str]:
    """Returns the origin when `url` is an attachment view under the activity's service URL.

    The route may sit under the service URL with or without its tenant ID; a different tenant ID
    never qualifies.
    """
    media = _parse(url)
    service = _parse(service_url)
    if not media or not service or media[0] != service[0]:
        return None
    service_path = service[1] if service[1].endswith("/") else service[1] + "/"
    tenant_match = _SERVICE_TENANT.search(service_path)
    tenant = tenant_match[1] if tenant_match else None
    base = service_path[: -(len(tenant) + 1)] if tenant else service_path
    route = _MEDIA_ROUTE.fullmatch(media[1][len(base) :]) if media[1].startswith(base) else None
    if not route or (tenant and route[1] and route[1].lower() != tenant.lower()):
        return None
    return media[0]
