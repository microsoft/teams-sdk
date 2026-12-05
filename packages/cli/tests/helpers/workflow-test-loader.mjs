export function resolve(specifier, context, nextResolve) {
  if (specifier === '@azure/msal-node' || specifier === '@azure/msal-node-extensions') {
    return {
      url: new URL('./workflow-test-services.mjs', import.meta.url).href,
      shortCircuit: true,
    };
  }
  if (context.parentURL?.includes('/dist/')) {
    const target = new URL(specifier, context.parentURL).pathname;
    if (
      [
        '/telemetry/destinations.js',
        '/telemetry/resolver.js',
        '/telemetry/workflow-gate.js',
        '/utils/environment.js',
        '/utils/browser.js',
      ].some((suffix) => target.endsWith(suffix))
    ) {
      return {
        url: new URL('./workflow-test-services.mjs', import.meta.url).href,
        shortCircuit: true,
      };
    }
  }
  return nextResolve(specifier, context);
}
