import { createRequire } from 'node:module';

export const PLUGIN_VERSION = createRequire(import.meta.url)('../package.json').version;
