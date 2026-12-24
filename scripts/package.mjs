import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const releaseDir = resolve(rootDir, 'release');
const withKey = process.argv.includes('--with-key');
const zipName =
  process.env.GTT_ZIP_NAME?.trim() ||
  (withKey ? 'tasktags-extension.zip' : 'google-tasks-tags.zip');
const zipPath = resolve(releaseDir, zipName);

// Chrome may be running the unpacked extension from dist. A Web Store build
// intentionally has no key and must never replace that local manifest.
mkdirSync(releaseDir, { recursive: true });
const stage = mkdtempSync(resolve(releaseDir, '.build-'));
try {
  const buildArgs = [resolve(import.meta.dirname, 'build.mjs'), '--prod', `--outdir=${stage}`];
  buildArgs.push(withKey ? '--keep-key' : '--web-store');
  execFileSync(process.execPath, buildArgs, { stdio: 'inherit' });

  const manifest = JSON.parse(readFileSync(resolve(stage, 'manifest.json'), 'utf8'));
  const entries = readdirSync(stage).sort();
  rmSync(zipPath, { force: true });
  if (process.platform === 'win32') {
    execFileSync('tar.exe', ['-a', '-cf', zipPath, '-C', stage, ...entries], { stdio: 'inherit' });
  } else {
    execFileSync('zip', ['-r', '-q', zipPath, ...entries], { cwd: stage, stdio: 'inherit' });
  }
  const zipSizeKb = (statSync(zipPath).size / 1024).toFixed(1);
  console.log(`Packaged ${zipPath} (v${manifest.version}, ${zipSizeKb} KB)`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
