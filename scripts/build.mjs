import { build, context } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const distDir = resolve(rootDir, 'dist');
const iconsDir = resolve(distDir, 'icons');
const sourceIconsDir = resolve(rootDir, 'assets', 'icons');
const isWatch = process.argv.includes('--watch');
const isProd = process.argv.includes('--prod');
const keepKey = process.argv.includes('--keep-key');

function copyStaticAssets() {
  mkdirSync(iconsDir, { recursive: true });

  const manifestRaw = readFileSync(resolve(rootDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestRaw);

  if (process.env.GTT_OAUTH_CLIENT_ID) {
    manifest.oauth2.client_id = process.env.GTT_OAUTH_CLIENT_ID.trim();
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

  if ((!isProd || keepKey) && process.env.GTT_EXTENSION_KEY) {
    manifest.key = process.env.GTT_EXTENSION_KEY.replace(/-----BEGIN PUBLIC KEY-----/g, '')
      .replace(/-----END PUBLIC KEY-----/g, '')
      .replace(/\s+/g, '');
  }

  // Chrome Web Store injects its own signing key; strip any key in CWS production builds
  if (isProd && !keepKey && 'key' in manifest) {
    delete manifest.key;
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
  if (isProd) {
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
