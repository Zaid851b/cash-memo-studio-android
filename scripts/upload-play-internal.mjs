#!/usr/bin/env node
/**
 * Zero-dependency Google Play Developer API v3 Internal Testing Draft Uploader.
 * Authenticates exclusively via Google Workload Identity Federation (GitHub Actions OIDC).
 * Strictly targets io.github.zaid851b.cashmemostudio on track "internal" with status "draft".
 * Never uses service-account JSON private keys and never touches production tracks.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const ALLOWED_PACKAGE_NAME = 'io.github.zaid851b.cashmemostudio';
export const ALLOWED_TRACK = 'internal';
export const ALLOWED_TRACKS = ['internal', 'alpha'];
export const ALLOWED_RELEASE_STATUS = 'draft';
export const ALLOWED_RELEASE_STATUSES = ['draft', 'completed'];
export const ALLOWED_SERVICE_ACCOUNT = 'cash-memo-play-uploader@cashmemostudio.iam.gserviceaccount.com';
export const WIF_POOL_ID = 'cash-memo-github';
export const WIF_PROVIDER_ID = 'github-actions';
const PLAY_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

export function buildWifProviderResource(projectNumber) {
  const pn = String(projectNumber || '').trim();
  if (!/^[0-9]{6,20}$/.test(pn)) {
    throw new Error('Invalid or missing GCP_PROJECT_NUMBER (expected numeric project number).');
  }
  return `projects/${pn}/locations/global/workloadIdentityPools/${WIF_POOL_ID}/providers/${WIF_PROVIDER_ID}`;
}

export function buildWifAudience(projectNumber) {
  return `https://iam.googleapis.com/${buildWifProviderResource(projectNumber)}`;
}

export function buildStsAudience(projectNumber) {
  return `//iam.googleapis.com/${buildWifProviderResource(projectNumber)}`;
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

export async function exchangeOidcForPlayToken({
  oidcToken,
  projectNumber,
  serviceAccountEmail = ALLOWED_SERVICE_ACCOUNT,
  fetchImpl = fetch
}) {
  const jwt = String(oidcToken || '').trim();
  if (!jwt || jwt.split('.').length !== 3) {
    throw new Error('Missing or invalid GitHub Actions OIDC token.');
  }
  if (serviceAccountEmail !== ALLOWED_SERVICE_ACCOUNT) {
    throw new Error(`Unauthorized service account: ${serviceAccountEmail}`);
  }
  const audience = buildStsAudience(projectNumber);

  // 1. Exchange GitHub OIDC JWT for federated Google STS token
  const stsRes = await fetchImpl('https://sts.googleapis.com/v1/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grantType: 'urn:ietf:params:oauth:grant-type:token-exchange',
      audience,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      requestedTokenType: 'urn:ietf:params:oauth:token-type:access_token',
      subjectToken: jwt,
      subjectTokenType: 'urn:ietf:params:oauth:token-type:jwt'
    })
  });
  const stsData = await stsRes.json().catch(() => ({}));
  if (!stsRes.ok || !stsData.access_token) {
    throw new Error(`Google STS token exchange failed (HTTP ${stsRes.status}): ${stsData.error_description || stsData.error || 'unknown'}`);
  }

  // 2. Impersonate service account via IAM Credentials API for androidpublisher scope
  const saEnc = encodeURIComponent(ALLOWED_SERVICE_ACCOUNT);
  const iamRes = await fetchImpl(
    `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${saEnc}:generateAccessToken`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stsData.access_token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ scope: [PLAY_SCOPE], lifetime: '600s' })
    }
  );
  const iamData = await iamRes.json().catch(() => ({}));
  if (!iamRes.ok || !iamData.accessToken) {
    throw new Error(`IAM generateAccessToken failed (HTTP ${iamRes.status}): ${(iamData.error && iamData.error.message) || 'unknown'}`);
  }
  return iamData.accessToken;
}

export function validateTrackAndStatus(track = ALLOWED_TRACK, releaseStatus = ALLOWED_RELEASE_STATUS) {
  if (!ALLOWED_TRACKS.includes(track)) {
    throw new Error(`Unauthorized track: '${track}'. Only 'internal' or 'alpha' is permitted.`);
  }
  if (!ALLOWED_RELEASE_STATUSES.includes(releaseStatus)) {
    throw new Error(`Invalid releaseStatus: '${releaseStatus}'. Permitted values are 'draft' or 'completed'.`);
  }
  return { track, releaseStatus };
}

export async function uploadToInternalDraft({
  oidcToken,
  projectNumber,
  aabPath,
  expectedSha256,
  actualPackage,
  actualVersionCode,
  actualVersionName,
  expectedVersionCode,
  expectedVersionName,
  track = ALLOWED_TRACK,
  releaseStatus = ALLOWED_RELEASE_STATUS,
  fetchImpl = fetch
}) {
  validateTrackAndStatus(track, releaseStatus);
  const { sha256, bytes, data } = verifyAabMetadata({
    aabPath,
    expectedSha256,
    actualPackage,
    actualVersionCode,
    actualVersionName,
    expectedVersionCode,
    expectedVersionName
  });

  const token = await exchangeOidcForPlayToken({
    oidcToken,
    projectNumber,
    serviceAccountEmail: ALLOWED_SERVICE_ACCOUNT,
    fetchImpl
  });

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

    // 3. Assign exclusively to permitted testing track ('internal' or 'alpha') with status ('draft' or 'completed')
    const trackBody = {
      track,
      releases: [
        {
          versionCodes: [String(uploadData.versionCode)],
          status: releaseStatus
        }
      ]
    };
    const trackRes = await fetchImpl(`${apiBase}/edits/${editEnc}/tracks/${encodeURIComponent(track)}`, {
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
      authMode: 'workload_identity_federation',
      serviceAccount: ALLOWED_SERVICE_ACCOUNT,
      packageName: ALLOWED_PACKAGE_NAME,
      track,
      releaseStatus,
      versionCode: String(uploadData.versionCode),
      versionName: String(expectedVersionName),
      aabSha256: sha256,
      aabBytes: bytes,
      editId,
      committedEditId: commitData.id || editId
    };
  } catch (err) {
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
  const oidcToken = process.env.ACTIONS_OIDC_JWT || '';
  const projectNumber = process.env.GCP_PROJECT_NUMBER || '';
  if (!oidcToken || !projectNumber) {
    console.error('ERROR: ACTIONS_OIDC_JWT or GCP_PROJECT_NUMBER is missing.');
    process.exit(1);
  }
  uploadToInternalDraft({
    oidcToken,
    projectNumber,
    aabPath: args['aab-path'],
    expectedSha256: args['expected-sha256'],
    actualPackage: args['actual-package'],
    actualVersionCode: args['actual-version-code'],
    actualVersionName: args['actual-version-name'],
    expectedVersionCode: args['expected-version-code'],
    expectedVersionName: args['expected-version-name'],
    track: args['track'] || ALLOWED_TRACK,
    releaseStatus: args['release-status'] || ALLOWED_RELEASE_STATUS
  }).then((res) => {
    console.log(JSON.stringify(res, null, 2));
  }).catch((err) => {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  });
}
