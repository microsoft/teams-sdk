"""
Copyright (c) Microsoft Corporation. All rights reserved.
Licensed under the MIT License.
"""

import json
from pathlib import Path
from typing import Optional, TypedDict

import pytest

from teams.teams_attachment_downloader._token_policy import get_trusted_media_origin


class CredentialCase(TypedDict):
    name: str
    serviceUrl: Optional[str]
    url: str
    expectedOrigin: Optional[str]


class CredentialFixture(TypedDict):
    schemaVersion: int
    cases: list[CredentialCase]


FIXTURE: CredentialFixture = json.loads(
    (Path(__file__).resolve().parents[4] / "tests/fixtures/attachment-token-policy.json").read_text(
        encoding="utf-8"
    )
)


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda case: case["name"])
def test_credential_eligibility(case: CredentialCase) -> None:
    assert get_trusted_media_origin(case["url"], case["serviceUrl"]) == case["expectedOrigin"]
