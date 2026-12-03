import Head from '@docusaurus/Head';
import { useEffect, type ReactElement } from 'react';
import type { DocumentationRedirectData } from '../../plugins/documentation-redirects/manifest';

export interface DocumentationRedirectProps {
    redirect: DocumentationRedirectData;
}

export default function DocumentationRedirect({ redirect }: DocumentationRedirectProps): ReactElement {
    const { destination } = redirect;
    useEffect((): void => {
        window.location.replace(destination);
    }, [destination]);

    return (
        <>
            <Head>
                <title>Documentation moved</title>
                <meta name="robots" content="noindex" />
                <meta httpEquiv="refresh" content={`0;url=${destination}`} />
                <link rel="canonical" href={destination} />
            </Head>
            <main>
                <p>Documentation moved to <a href={destination}>{destination}</a>.</p>
            </main>
        </>
    );
}
