import { strict as assert } from 'assert';
import { readFileSync } from 'fs';
import { resolve } from 'path';

import { getTrustedMediaOrigin } from './AttachmentTokenPolicy';

interface CredentialCase {
    name: string;
    serviceUrl: string | null;
    url: string;
    expectedOrigin: string | null;
}

interface CredentialFixture {
    schemaVersion: number;
    cases: CredentialCase[];
}

describe('AttachmentTokenPolicy', () => {
    const fixture: CredentialFixture = JSON.parse(
        readFileSync(resolve(__dirname, '../../../../../tests/fixtures/attachment-token-policy.json'), 'utf8')
    );
    for (const testCase of fixture.cases) {
        it(testCase.name, () => {
            assert.equal(
                getTrustedMediaOrigin(testCase.url, testCase.serviceUrl ?? undefined),
                testCase.expectedOrigin ?? undefined
            );
        });
    }
});
