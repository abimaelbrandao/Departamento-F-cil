import { build } from 'esbuild';

await build({
  entryPoints: ['src/server/vercelHandler.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: 'api/index.cjs',
  footer: {
    js: 'if (module.exports && typeof module.exports.default === "function") { module.exports = Object.assign(module.exports.default, module.exports); }',
  },
});
