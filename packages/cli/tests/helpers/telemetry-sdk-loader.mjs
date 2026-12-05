/** @type {import('node:module').ResolveHook} */
export const resolve = (specifier, context, nextResolve) => {
  if (
    specifier === '@microsoft/1ds-post-js' ||
    specifier === '@microsoft/applicationinsights-core-js' ||
    specifier === '@microsoft/1ds-core-js'
  ) {
    throw new Error('Telemetry SDK imported by an inactive command.');
  }
  return nextResolve(specifier, context);
};
