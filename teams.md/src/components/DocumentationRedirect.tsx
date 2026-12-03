import Head from '@docusaurus/Head';
import { useEffect, type ReactElement } from 'react';

export default function DocumentationRedirect({ to }: { to: string }): ReactElement {
    useEffect((): void => {
        window.location.replace(to);
    }, [to]);

    return (
        <>
            <Head>
                <title>Documentation moved</title>>
                <meta httpEquiv="refresh" content={`0;url=${to}`} />
                <link rel="canonical" href={to} />
            </Head>
            <main>
                <p>Documentation moved to <a href={to}>{to}</a>.</p>
            </main>
        </>
    );
}
