import { build, context } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const rootDir = resolve(import.meta.dirname, '..');
const distDir = resolve(rootDir, 'dist');
const iconsDir = resolve(distDir, 'icons');
const isWatch = process.argv.includes('--watch');
const isProd = process.argv.includes('--prod');

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Generates a crisp Google-Tasks-style rounded-square blue tag icon as a valid PNG.
 */
function createTagIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.44;
  const corner = size * 0.22;

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter type: None
    for (let x = 0; x < size; x += 1) {
      const px = rowStart + 1 + x * 4;

      const dx = Math.abs(x + 0.5 - cx) - (radius - corner);
      const dy = Math.abs(y + 0.5 - cy) - (radius - corner);
      const dist =
        Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - corner;

      if (dist > 0.5) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const alpha = dist < -0.5 ? 255 : Math.round((0.5 - dist) * 255);
      const nx = (x + 0.5 - cx) / radius;
      const ny = (y + 0.5 - cy) / radius;

      const u = (nx + ny) * 0.7071;
      const v = (-nx + ny) * 0.7071;
      const inTagBody = u >= -0.45 && u <= 0.48 && Math.abs(v) <= 0.32 && u + Math.abs(v) <= 0.62;
      const holeDist = Math.hypot(nx + 0.22, ny + 0.22);
      const inHole = holeDist <= 0.11;

      if (inTagBody && !inHole) {
        raw[px] = 255;
        raw[px + 1] = 255;
        raw[px + 2] = 255;
        raw[px + 3] = alpha;
      } else {
        raw[px] = 26;
        raw[px + 1] = 115;
        raw[px + 2] = 232;
        raw[px + 3] = alpha;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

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

  if (!isProd && process.env.GTT_EXTENSION_KEY) {
    manifest.key = process.env.GTT_EXTENSION_KEY.replace(/-----BEGIN PUBLIC KEY-----/g, '')
      .replace(/-----END PUBLIC KEY-----/g, '')
      .replace(/\s+/g, '');
  }

  // Chrome Web Store injects its own signing key; strip any local development key in production builds
  if (isProd && 'key' in manifest) {
    delete manifest.key;
  }

  writeFileSync(resolve(distDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  copyFileSync(resolve(rootDir, 'src/ui/styles.css'), resolve(distDir, 'styles.css'));

  for (const size of [16, 48, 128]) {
    writeFileSync(resolve(iconsDir, `icon-${size}.png`), createTagIconPng(size));
  }
}

const commonOptions = {
  bundle: true,
  sourcemap: !isProd,
  minify: isProd,
  target: 'chrome120',
  logLevel: 'info',
};

const configs = [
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
