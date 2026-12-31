#!/usr/bin/env node
/**
 * Zero-dependency Google Play Developer API v3 Internal Testing Draft Uploader.
 * Strictly targets io.github.zaid851b.cashmemostudio on track "internal" with status "draft".
 * Never touches production tracks or rolls out releases.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ALLOWED_PACKAGE_NAME = 'io.github.zaid851b.cashmemostudio';
export const ALLOWED_TRACK = 'internal';
export const ALLOWED_RELEASE_STATUS = 'draft';
const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

function b64Url(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), 'utf8');
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function parseServiceAccount(rawJson) {
  let sa;
  try {
    sa = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
  } catch {
    throw new Error('PLAY_SERVICE_ACCOUNT_JSON is not valid JSON.');
  }
  if (
    !sa ||
    typeof sa !== 'object' ||
    typeof sa.client_email !== 'string' ||
    !sa.client_email.includes('@') ||
    typeof sa.private_key !== 'string' ||
    !sa.private_key.includes('BEGIN PRIVATE KEY')
  ) {
    throw new Error('PLAY_SERVICE_ACCOUNT_JSON is missing required client_email or private_key.');
  }
  return {
    client_email: sa.client_email.trim(),
    private_key: sa.private_key,
    token_uri: (typeof sa.token_uri === 'string' && sa.token_uri.startsWith('https://'))
      ? sa.token_uri
      : DEFAULT_TOKEN_URI
  };
}

export function computeFileSha256(filePath) {
  const data = fs.readFileSync(filePath);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  return { sha256, bytes: data.length, data };
}

export function verifyAabMetadata({
  aabPath,
  expectedSha256,
  actualPackage,
  actualVersionCode,
  actualVersionName,
  expectedVersionCode,
  expectedVersionName
}) {
  if (!aabPath || !fs.existsSync(aabPath)) {
    throw new Error(`AAB file not found: ${aabPath}`);
  }
  if (actualPackage !== ALLOWED_PACKAGE_NAME) {
    throw new Error(`Package mismatch: expected '${ALLOWED_PACKAGE_NAME}', got '${actualPackage}'.`);
  }
  if (String(actualVersionCode) !== String(expectedVersionCode)) {
    throw new Error(`versionCode mismatch: expected '${expectedVersionCode}', got '${actualVersionCode}'.`);
  }
  if (String(actualVersionName) !== String(expectedVersionName)) {
    throw new Error(`versionName mismatch: expected '${expectedVersionName}', got '${actualVersionName}'.`);
  }
  const { sha256, bytes, data } = computeFileSha256(aabPath);
  const normExpected = String(expectedSha256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normExpected)) {
    throw new Error('Invalid expected SHA-256 format.');
  }
  if (sha256 !== normExpected) {
    throw new Error(`AAB SHA-256 mismatch: expected ${normExpected}, got ${sha256}.`);
  }
  return { sha256, bytes, data };
}

function createSignedJwt(sa) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64Url(JSON.stringify({
    iss: sa.client_email,
    scope: PLAY_SCOPE,
    aud: sa.token_uri,
    iat: now,
    exp: now + 3600
  }));
  const signingInput = `${header}.${claim}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), sa.private_key);
  return `${signingInput}.${b64Url(sig)}`;
}

async function getAccessToken(sa, fetchImpl) {
  const assertion = createSignedJwt(sa);
  const res = await fetchImpl(sa.token_uri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(assertion)}`
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new Error(`Google OAuth token exchange failed (HTTP ${res.status}): ${body.error_description || body.error || 'unknown'}`);
  }
  return body.access_token;
}

export async function uploadToInternalDraft({
  serviceAccountJson,
  aabPath,
  expectedSha256,
  actualPackage,
  actualVersionCode,
  actualVersionName,
  expectedVersionCode,
  expectedVersionName,
  fetchImpl = fetch
}) {
  const sa = parseServiceAccount(serviceAccountJson);
  const { sha256, bytes, data } = verifyAabMetadata({
    aabPath,
    expectedSha256,
    actualPackage,
    actualVersionCode,
    actualVersionName,
    expectedVersionCode,
    expectedVersionName
  });

  const token = await getAccessToken(sa, fetchImpl);
  const pkgEnc = encodeURIComponent(ALLOWED_PACKAGE_NAME);
  const apiBase = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkgEnc}`;
  const uploadBase = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${pkgEnc}`;
  const authHeaders = { Authorization: `Bearer ${token}` };

  // 1. Create draft edit
  const editRes = await fetchImpl(`${apiBase}/edits`, {
    method: 'POST',
    headers: { ...authHeaders, 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  const editData = await editRes.json().catch(() => ({}));
  if (!editRes.ok || !editData.id) {
    throw new Error(`Play edits.insert failed (HTTP ${editRes.status}): ${(editData.error && editData.error.message) || JSON.stringify(editData)}`);
  }
  const editId = String(editData.id);
  const editEnc = encodeURIComponent(editId);

  try {
    // 2. Upload AAB bundle (3-minute timeout per Google recommendation)
    const uploadRes = await fetchImpl(`${uploadBase}/edits/${editEnc}/bundles?uploadType=media`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
      body: data,
      signal: AbortSignal.timeout(180000)
    });
    const uploadData = await uploadRes.json().catch(() => ({}));
    if (!uploadRes.ok || !uploadData.versionCode) {
      throw new Error(`Play edits.bundles.upload failed (HTTP ${uploadRes.status}): ${(uploadData.error && uploadData.error.message) || JSON.stringify(uploadData)}`);
    }
    if (String(uploadData.versionCode) !== String(expectedVersionCode)) {
      throw new Error(`Uploaded bundle versionCode mismatch: expected ${expectedVersionCode}, got ${uploadData.versionCode}`);
    }

    // 3. Assign exclusively to internal track with draft status
    const trackBody = {
      track: ALLOWED_TRACK,
      releases: [
        {
          versionCodes: [String(uploadData.versionCode)],
          status: ALLOWED_RELEASE_STATUS
        }
      ]
    };
    const trackRes = await fetchImpl(`${apiBase}/edits/${editEnc}/tracks/${ALLOWED_TRACK}`, {
      method: 'PUT',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify(trackBody)
    });
    const trackData = await trackRes.json().catch(() => ({}));
    if (!trackRes.ok) {
      throw new Error(`Play edits.tracks.update failed (HTTP ${trackRes.status}): ${(trackData.error && trackData.error.message) || JSON.stringify(trackData)}`);
    }

    // 4. Commit the edit (saves the draft release on the internal track without rolling out)
    const commitRes = await fetchImpl(`${apiBase}/edits/${editEnc}:commit`, {
      method: 'POST',
      headers: authHeaders
    });
    const commitData = await commitRes.json().catch(() => ({}));
    if (!commitRes.ok) {
      throw new Error(`Play edits.commit failed (HTTP ${commitRes.status}): ${(commitData.error && commitData.error.message) || JSON.stringify(commitData)}`);
    }

    return {
      ok: true,
      packageName: ALLOWED_PACKAGE_NAME,
      track: ALLOWED_TRACK,
      releaseStatus: ALLOWED_RELEASE_STATUS,
      versionCode: String(uploadData.versionCode),
      versionName: String(expectedVersionName),
      aabSha256: sha256,
      aabBytes: bytes,
      editId,
      committedEditId: commitData.id || editId
    };
  } catch (err) {
    // Best-effort cleanup of uncommitted edit
    try {
      await fetchImpl(`${apiBase}/edits/${editEnc}`, { method: 'DELETE', headers: authHeaders });
    } catch {}
    throw err;
  }
}

function parseCliArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k && k.startsWith('--') && v !== undefined) out[k.slice(2)] = v;
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseCliArgs(process.argv.slice(2));
  const saJson = process.env.PLAY_SERVICE_ACCOUNT_JSON || '';
  if (!saJson) {
    console.error('ERROR: PLAY_SERVICE_ACCOUNT_JSON environment variable is missing.');
    process.exit(1);
  }
  uploadToInternalDraft({
    serviceAccountJson: saJson,
    aabPath: args['aab-path'],
    expectedSha256: args['expected-sha256'],
    actualPackage: args['actual-package'],
    actualVersionCode: args['actual-version-code'],
    actualVersionName: args['actual-version-name'],
    expectedVersionCode: args['expected-version-code'],
    expectedVersionName: args['expected-version-name']
  }).then((res) => {
    console.log(JSON.stringify(res, null, 2));
  }).catch((err) => {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  });
}
