import { build } from 'esbuild';
import fs from 'fs';
import path from 'path';

const rootDir = process.cwd();
const distDir = path.join(rootDir, 'dist');
const vercelOutputDir = path.join(rootDir, '.vercel', 'output');
const staticDir = path.join(vercelOutputDir, 'static');
const funcDir = path.join(vercelOutputDir, 'functions', 'api', 'index.func');

if (!fs.existsSync(distDir)) {
  throw new Error('Diretório "dist" não encontrado. Execute "vite build" antes de gerar o pacote da Vercel.');
}

// Limpa e recria .vercel/output seguindo a Build Output API v3
fs.rmSync(vercelOutputDir, { recursive: true, force: true });
fs.mkdirSync(staticDir, { recursive: true });
fs.mkdirSync(funcDir, { recursive: true });

// 1. Copia assets estáticos do Vite SPA para .vercel/output/static
fs.cpSync(distDir, staticDir, { recursive: true });

// 2. Empacota o handler Express + Gemini + Firebase como CommonJS autocontido
await build({
  entryPoints: ['src/server/vercelHandler.ts'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: path.join(funcDir, 'index.cjs'),
  footer: {
    js: 'if (module.exports && typeof module.exports.default === "function") { module.exports = Object.assign(module.exports.default, module.exports); }',
  },
});

// 3. Copia firebase-applet-config.json caso exista (há fallback em código também)
const firebaseConfigSrc = path.join(rootDir, 'firebase-applet-config.json');
if (fs.existsSync(firebaseConfigSrc)) {
  fs.copyFileSync(firebaseConfigSrc, path.join(funcDir, 'firebase-applet-config.json'));
}

// 4. Metadados do pacote CommonJS isolado
fs.writeFileSync(
  path.join(funcDir, 'package.json'),
  JSON.stringify(
    {
      private: true,
      type: 'commonjs',
      main: 'index.cjs',
    },
    null,
    2
  )
);

// 5. Configuração da Serverless Function na Vercel (.vc-config.json)
fs.writeFileSync(
  path.join(funcDir, '.vc-config.json'),
  JSON.stringify(
    {
      runtime: 'nodejs22.x',
      handler: 'index.cjs',
      launcherType: 'Nodejs',
      shouldAddHelpers: true,
      maxDuration: 60,
    },
    null,
    2
  )
);

// 6. Rotas globais da Build Output API v3
fs.writeFileSync(
  path.join(vercelOutputDir, 'config.json'),
  JSON.stringify(
    {
      version: 3,
      routes: [
        {
          src: '^/api/?$',
          dest: '/api/index',
        },
        {
          src: '^/api/(.*)$',
          dest: '/api/index?__path=$1',
        },
        {
          handle: 'filesystem',
        },
        {
          src: '/(.*)',
          dest: '/index.html',
        },
      ],
    },
    null,
    2
  )
);

console.log('Build Output API v3 gerada em .vercel/output com sucesso.');
