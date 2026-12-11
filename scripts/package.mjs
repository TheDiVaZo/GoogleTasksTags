import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

const rootDir = resolve(import.meta.dirname, '..');
const distDir = resolve(rootDir, 'dist');
const releaseDir = resolve(rootDir, 'release');
const zipPath = resolve(releaseDir, 'google-tasks-tags.zip');

execFileSync(process.execPath, [resolve(import.meta.dirname, 'build.mjs'), '--prod'], {
  stdio: 'inherit',
  env: process.env,
});

mkdirSync(releaseDir, { recursive: true });
rmSync(zipPath, { force: true });

const topLevelEntries = readdirSync(distDir).sort();
if (topLevelEntries.length === 0) {
  throw new Error(`Build directory is empty: ${distDir}`);
}

if (process.platform === 'win32') {
  execFileSync('tar.exe', ['-a', '-cf', zipPath, '-C', distDir, ...topLevelEntries], {
    stdio: 'inherit',
  });
} else {
  execFileSync('zip', ['-r', '-q', zipPath, ...topLevelEntries], {
    cwd: distDir,
    stdio: 'inherit',
  });
}

const manifest = JSON.parse(readFileSync(resolve(distDir, 'manifest.json'), 'utf8'));
const zipSizeKb = (statSync(zipPath).size / 1024).toFixed(1);
console.log(`Packaged ${zipPath} (v${manifest.version}, ${zipSizeKb} KB)`);
