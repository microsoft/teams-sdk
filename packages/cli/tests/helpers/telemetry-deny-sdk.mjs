import * as nodeModule from 'node:module';
import { resolve } from './telemetry-sdk-loader.mjs';

if (nodeModule.registerHooks) {
  nodeModule.registerHooks({ resolve });
} else {
  nodeModule.register(new URL('./telemetry-sdk-loader.mjs', import.meta.url), import.meta.url);
}
