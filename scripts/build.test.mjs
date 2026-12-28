import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

// Run the actual scripts in a fixture with no access to the developer's local config or dist.
let root;
beforeEach(() => {
  const tmp = resolve(import.meta.dirname, '../tmp');
  mkdirSync(tmp, { recursive: true });
  root = mkdtempSync(resolve(tmp, 'build-test-'));
  for (const dir of ['scripts', 'assets/icons', 'src/background', 'src/content', 'src/popup', 'src/ui']) {
    mkdirSync(resolve(root, dir), { recursive: true });
  }
  for (const file of ['build.mjs', 'package.mjs']) {
    copyFileSync(resolve(import.meta.dirname, file), resolve(root, 'scripts', file));
  }
  for (const file of [
    'src/ui/content.css', 'src/content/main.ts', 'src/background/service-worker.ts',
    'src/popup/popup.ts', 'src/popup/popup.html', 'src/popup/popup.css',
    ...[16, 48, 128].map(size => `assets/icons/icon-${size}.png`),
  ]) writeFileSync(resolve(root, file), '');
  writeFileSync(resolve(root, 'manifest.json'), JSON.stringify({
    version: '1.0.0', oauth2: { client_id: 'YOUR_GOOGLE_OAUTH_CLIENT_ID' },
  }));
  writeFileSync(resolve(root, '.env.local'), [
    'GTT_OAUTH_CLIENT_ID=local.apps.googleusercontent.com', 'GTT_EXTENSION_KEY=localKey',
    'GTT_VERSION=9.9.9', 'GTT_ZIP_NAME=unexpected.zip',
  ].join('\n'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(script, args = [], overrides = {}) {
  execFileSync(process.execPath, [resolve(root, 'scripts', script), ...args], {
    cwd: root, stdio: 'pipe',
    env: { ...process.env, GTT_OAUTH_CLIENT_ID: '', GTT_EXTENSION_KEY: '', GTT_VERSION: '', GTT_ZIP_NAME: '', ...overrides },
  });
}

function archivedManifest(name) {
  const file = resolve(root, 'release', name);
  const windows = process.platform === 'win32';
  return JSON.parse(execFileSync(windows ? 'tar.exe' : 'unzip', [
    windows ? '-xOf' : '-p', file, 'manifest.json',
  ], { encoding: 'utf8' }));
}

it('enables deletion diagnostics only in an explicitly requested local build', () => {
  writeFileSync(resolve(root, 'src/background/service-worker.ts'),
    'if (__DELETE_DIAGNOSTICS__) console.log("diagnostics-on");');
  for (const [args, enabled] of [
    [[], false], [['--delete-diagnostics'], true], [['--web-store', '--delete-diagnostics'], false],
  ]) {
    run('build.mjs', ['--prod', ...args]);
    expect(readFileSync(resolve(root, 'dist/background.js'), 'utf8').includes('diagnostics-on')).toBe(enabled);
  }
});

it('uses only the local client ID and public key for unpacked and fixed-ID builds', () => {
  run('build.mjs');
  const local = JSON.parse(readFileSync(resolve(root, 'dist/manifest.json'), 'utf8'));
  expect(local).toEqual({ version: '1.0.0', oauth2: { client_id: 'local.apps.googleusercontent.com' }, key: 'localKey' });
  run('package.mjs', ['--with-key']);
  expect(archivedManifest('tasktags-extension.zip')).toEqual(local);
});

it('keeps the OAuth client ID and extension key in dist when minifying the local build', () => {
  run('build.mjs', ['--prod']);
  const manifest = JSON.parse(readFileSync(resolve(root, 'dist/manifest.json'), 'utf8'));
  expect(manifest.oauth2.client_id).toBe('local.apps.googleusercontent.com');
  expect(manifest.key).toBe('localKey');
});

it('uses the release client ID without a key for the store and leaves unpacked files untouched', () => {
  mkdirSync(resolve(root, 'dist'));
  const file = resolve(root, 'dist/manifest.json');
  writeFileSync(file, 'local build');
  run('package.mjs', [], { GTT_OAUTH_CLIENT_ID: 'ci.apps.googleusercontent.com', GTT_VERSION: 'v2.0.0' });
  expect(archivedManifest('google-tasks-tags.zip')).toEqual({
    version: '2.0.0', oauth2: { client_id: 'ci.apps.googleusercontent.com' },
  });
  expect(readFileSync(file, 'utf8')).toBe('local build');
});
