import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const CWS_SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

const explicitToken = process.env.CWS_ACCESS_TOKEN?.trim();
const serviceAccountJson = process.env.CWS_SERVICE_ACCOUNT_JSON?.trim();
const publisherId = process.env.CWS_PUBLISHER_ID?.trim();
const extensionId = process.env.CWS_EXTENSION_ID?.trim();
const zipPath = resolve(
  process.env.CWS_ZIP_PATH?.trim() ||
    resolve(import.meta.dirname, '..', 'release', 'google-tasks-tags.zip'),
);
const publishType = process.env.CWS_PUBLISH_TYPE?.trim() || 'DEFAULT_PUBLISH';
const skipPublish = process.env.CWS_UPLOAD_ONLY === 'true';

function requireEnv(name, value) {
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
}

function base64Url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

async function fetchJson(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text };
  }

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} on ${url}: ${JSON.stringify(parsed)}`);
  }
  return parsed;
}

/**
 * Exchanges a Google Cloud Service Account JSON key for an OAuth2 access token
 * using standard RS256 JWT assertion (requires no extra IAM roles).
 */
async function getAccessTokenFromServiceAccount(rawJson) {
  const creds = JSON.parse(rawJson);
  if (!creds.client_email || !creds.private_key) {
    throw new Error('CWS_SERVICE_ACCOUNT_JSON must contain client_email and private_key.');
  }

  const tokenUri = creds.token_uri || DEFAULT_TOKEN_URI;
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(
    JSON.stringify({
      iss: creds.client_email,
      scope: CWS_SCOPE,
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );

  const signingInput = `${header}.${payload}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(creds.private_key));
  const assertion = `${signingInput}.${signature}`;

  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  });

  const tokenResp = await fetchJson(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  if (!tokenResp.access_token) {
    throw new Error(`OAuth token exchange failed: ${JSON.stringify(tokenResp)}`);
  }
  return tokenResp.access_token;
}

async function resolveAccessToken() {
  if (explicitToken) {
    return explicitToken;
  }
  requireEnv('CWS_SERVICE_ACCOUNT_JSON', serviceAccountJson);
  return getAccessTokenFromServiceAccount(serviceAccountJson);
}

async function waitForUploadCompletion(baseItemUrl, headers) {
  const maxAttempts = 30;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    await new Promise((r) => setTimeout(r, 5000));
    const status = await fetchJson(`${baseItemUrl}:fetchStatus`, {
      method: 'GET',
      headers,
    });
    const state = status.lastAsyncUploadState;
    console.log(`[poll ${attempt}/${maxAttempts}] upload state: ${state ?? 'unknown'}`);
    if (state === 'SUCCEEDED') {
      return;
    }
    if (state && state !== 'IN_PROGRESS' && state !== 'UPLOAD_IN_PROGRESS') {
      throw new Error(`Upload did not succeed: ${JSON.stringify(status)}`);
    }
  }
  throw new Error('Timed out waiting for Chrome Web Store upload processing.');
}

async function main() {
  requireEnv('CWS_PUBLISHER_ID', publisherId);
  requireEnv('CWS_EXTENSION_ID', extensionId);

  const accessToken = await resolveAccessToken();
  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
  };

  const basePath = `publishers/${encodeURIComponent(publisherId)}/items/${encodeURIComponent(extensionId)}`;
  const uploadUrl = `https://chromewebstore.googleapis.com/upload/v2/${basePath}:upload`;
  const baseItemUrl = `https://chromewebstore.googleapis.com/v2/${basePath}`;

  const zipBytes = readFileSync(zipPath);
  console.log(
    `Uploading ${zipPath} (${(zipBytes.length / 1024).toFixed(1)} KB) to Chrome Web Store API v2...`,
  );

  const uploadResult = await fetchJson(uploadUrl, {
    method: 'POST',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/zip',
    },
    body: zipBytes,
  });

  console.log('Upload response:', JSON.stringify(uploadResult));

  if (
    uploadResult.uploadState === 'IN_PROGRESS' ||
    uploadResult.uploadState === 'UPLOAD_IN_PROGRESS'
  ) {
    await waitForUploadCompletion(baseItemUrl, authHeaders);
  } else if (uploadResult.uploadState && uploadResult.uploadState !== 'SUCCEEDED') {
    throw new Error(`Unexpected uploadState: ${JSON.stringify(uploadResult)}`);
  }

  if (skipPublish) {
    console.log('CWS_UPLOAD_ONLY=true — skipping publish step.');
    return;
  }

  console.log(`Submitting item for publishing (publishType=${publishType})...`);
  const publishResult = await fetchJson(`${baseItemUrl}:publish`, {
    method: 'POST',
    headers: {
      ...authHeaders,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ publishType }),
  });

  console.log('Publish response:', JSON.stringify(publishResult));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
