import { build } from 'esbuild'

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  external: ['undici'],
})

await build({
  entryPoints: ['src/client.ts'],
  outfile: 'dist/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives', '@deepseek-ai/dsh-client-ui-primitives/client'],
  banner: {
    js: `window.__ModuleLoader__.load({ id: 'dsh-gmail', factory(require) { const module = { exports: {} }; const exports = module.exports;`,
  },
  footer: {
    js: `return module.exports; } });`,
  },
})
