import { build, context } from 'esbuild';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

const rootDir = resolve(import.meta.dirname, '..');
const output = process.argv.find(arg => arg.startsWith('--outdir='))?.slice('--outdir='.length);
const distDir = resolve(rootDir, output || 'dist');
const iconsDir = resolve(distDir, 'icons');
const sourceIconsDir = resolve(rootDir, 'assets', 'icons');
const isWatch = process.argv.includes('--watch');
const isProd = process.argv.includes('--prod');
const webStore = process.argv.includes('--web-store');
const keepKey = process.argv.includes('--keep-key');

// Only read the two public manifest fields. Local settings must not affect
// release filenames, versions, or other environment variables in the build.
const envFile = resolve(rootDir, '.env.local');
const local = existsSync(envFile) ? parseEnv(readFileSync(envFile, 'utf8')) : {};
const clientId = process.env.GTT_OAUTH_CLIENT_ID?.trim() || local.GTT_OAUTH_CLIENT_ID?.trim();
const extensionKey = process.env.GTT_EXTENSION_KEY?.trim() || local.GTT_EXTENSION_KEY?.trim();

function copyStaticAssets() {
  mkdirSync(iconsDir, { recursive: true });

  const manifestRaw = readFileSync(resolve(rootDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);

  if (clientId) manifest.oauth2.client_id = clientId;
  if (!manifest.oauth2.client_id || manifest.oauth2.client_id.includes('YOUR_GOOGLE_OAUTH_CLIENT_ID')) {
    const warning = 'OAuth is not configured. Set GTT_OAUTH_CLIENT_ID in .env.local or the environment to enable Google Tasks.';
    if (keepKey) throw new Error(warning);
    console.warn(warning);
  }

  if (process.env.GTT_VERSION) {
    const normalizedVersion = process.env.GTT_VERSION.trim().replace(/^v/, '');
    if (!/^\d+(\.\d+){0,3}$/.test(normalizedVersion)) {
      throw new Error(
        `Invalid Chrome extension version "${normalizedVersion}". Expected up to 4 dot-separated integers (e.g. 1.0.1).`,
      );
    }
    manifest.version = normalizedVersion;
  }

  // Minified builds in dist still need the same ID as local development builds.
  // Only the Chrome Web Store package receives its key from the store.
  if (webStore) {
    delete manifest.key;
  } else if (extensionKey) {
    manifest.key = extensionKey.replace(/-----BEGIN PUBLIC KEY-----/g, '')
      .replace(/-----END PUBLIC KEY-----/g, '')
      .replace(/\s+/g, '');
  }

  if (keepKey && !manifest.key) {
    throw new Error('Set GTT_EXTENSION_KEY in .env.local or the environment to package with a fixed Extension ID.');
  }

  writeFileSync(resolve(distDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  copyFileSync(resolve(rootDir, 'src/popup/popup.html'), resolve(distDir, 'popup.html'));
  copyFileSync(resolve(rootDir, 'src/popup/popup.css'), resolve(distDir, 'popup.css'));

  for (const size of [16, 48, 128]) {
    copyFileSync(
      resolve(sourceIconsDir, `icon-${size}.png`),
      resolve(iconsDir, `icon-${size}.png`),
    );
  }
}

const commonOptions = {
  bundle: true,
  // Temporary local troubleshooting only. Neither packaging command enables it.
  define: {
    __DELETE_DIAGNOSTICS__: String(!webStore && process.argv.includes('--delete-diagnostics')),
  },
  sourcemap: !isProd,
  minify: isProd,
  target: 'chrome120',
  loader: {
    '.properties': 'text',
  },
  logLevel: 'info',
};

const configs = [
  {
    ...commonOptions,
    entryPoints: [resolve(rootDir, 'src/ui/content.css')],
    outfile: resolve(distDir, 'styles.css'),
  },
  {
    ...commonOptions,
    entryPoints: [resolve(rootDir, 'src/background/service-worker.ts')],
    outfile: resolve(distDir, 'background.js'),
    format: 'esm',
  },
  {
    ...commonOptions,
    entryPoints: [resolve(rootDir, 'src/content/main.ts')],
    outfile: resolve(distDir, 'content.js'),
    format: 'iife',
  },
  {
    ...commonOptions,
    entryPoints: [resolve(rootDir, 'src/popup/popup.ts')],
    outfile: resolve(distDir, 'popup.js'),
    format: 'iife',
  },
];

async function run() {
  // An explicit output directory is owned by the caller, which handles cleanup.
  if (isProd && !output) {
    rmSync(distDir, { recursive: true, force: true });
  }
  mkdirSync(distDir, { recursive: true });
  copyStaticAssets();

  if (isWatch) {
    const contexts = await Promise.all(configs.map((cfg) => context(cfg)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('Watching for changes...');
  } else {
    await Promise.all(configs.map((cfg) => build(cfg)));
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
