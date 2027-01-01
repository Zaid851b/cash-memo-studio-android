import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ALLOWED_PACKAGE_NAME,
  ALLOWED_TRACK,
  ALLOWED_RELEASE_STATUS,
  ALLOWED_RELEASE_STATUSES,
  ALLOWED_TRACKS,
  ALLOWED_SERVICE_ACCOUNT,
  validateTrackAndStatus,
  buildWifAudience,
  buildStsAudience,
  exchangeOidcForPlayToken,
  uploadToInternalDraft
} from './upload-play-internal.mjs';

function makeTempAab() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-aab-test-'));
  const file = path.join(dir, 'cash-memo-studio-38.2.62.aab');
  const content = Buffer.from('PK\x03\x04FAKE_AAB_CONTENT_380262');
  fs.writeFileSync(file, content);
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  return { dir, file, sha256 };
}

test('1. buildWifAudience, buildStsAudience & exchangeOidcForPlayToken enforce pool, provider, service account, and fail closed', async () => {
  assert.equal(
    buildWifAudience('123456789012'),
    'https://iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/cash-memo-github/providers/github-actions'
  );
  assert.equal(
    buildStsAudience('547837493123'),
    '//iam.googleapis.com/projects/547837493123/locations/global/workloadIdentityPools/cash-memo-github/providers/github-actions'
  );
  assert.throws(() => buildWifAudience('bad-project'), /Invalid or missing GCP_PROJECT_NUMBER/);
  assert.throws(() => buildStsAudience('bad-project'), /Invalid or missing GCP_PROJECT_NUMBER/);

  await assert.rejects(() => exchangeOidcForPlayToken({
    oidcToken: 'not-a-jwt',
    projectNumber: '123456789012',
    fetchImpl: async () => { throw new Error('should not call'); }
  }), /Missing or invalid GitHub Actions OIDC token/);

  await assert.rejects(() => exchangeOidcForPlayToken({
    oidcToken: 'hdr.pay.sig',
    projectNumber: '123456789012',
    serviceAccountEmail: 'other@example.iam.gserviceaccount.com',
    fetchImpl: async () => { throw new Error('should not call'); }
  }), /Unauthorized service account/);
});

test('2. uploadToInternalDraft rejects package, version, or SHA-256 mismatch before any OIDC/Play call', async () => {
  const { dir, file, sha256 } = makeTempAab();
  let called = false;
  const mockFetch = async () => { called = true; throw new Error('Should not be called'); };

  try {
    await assert.rejects(() => uploadToInternalDraft({
      oidcToken: 'hdr.pay.sig',
      projectNumber: '123456789012',
      aabPath: file,
      expectedSha256: sha256,
      actualPackage: 'io.github.zaid851b.cashmemostudio.staging',
      actualVersionCode: '380262',
      actualVersionName: '38.2.62',
      expectedVersionCode: '380262',
      expectedVersionName: '38.2.62',
      fetchImpl: mockFetch
    }), /Package mismatch/);

    await assert.rejects(() => uploadToInternalDraft({
      oidcToken: 'hdr.pay.sig',
      projectNumber: '123456789012',
      aabPath: file,
      expectedSha256: '0'.repeat(64),
      actualPackage: ALLOWED_PACKAGE_NAME,
      actualVersionCode: '380262',
      actualVersionName: '38.2.62',
      expectedVersionCode: '380262',
      expectedVersionName: '38.2.62',
      fetchImpl: mockFetch
    }), /SHA-256 mismatch/);

    assert.equal(called, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('3. uploadToInternalDraft exchanges OIDC via WIF, targets strictly internal+draft, and commits edit', async () => {
  const { dir, file, sha256 } = makeTempAab();
  const calls = [];

  const mockFetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method });
    if (url === 'https://sts.googleapis.com/v1/token') {
      const b = JSON.parse(opts.body);
      assert.equal(
        b.audience,
        '//iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/cash-memo-github/providers/github-actions'
      );
      assert.equal(b.subjectToken, 'hdr.pay.sig');
      return new Response(JSON.stringify({ access_token: 'sts-tok-1' }), { status: 200 });
    }
    if (url.includes(`serviceAccounts/${encodeURIComponent(ALLOWED_SERVICE_ACCOUNT)}:generateAccessToken`)) {
      const b = JSON.parse(opts.body);
      assert.deepEqual(b.scope, ['https://www.googleapis.com/auth/androidpublisher']);
      return new Response(JSON.stringify({ accessToken: 'play-tok-1' }), { status: 200 });
    }
    if (url.endsWith('/edits')) {
      return new Response(JSON.stringify({ id: 'edit-wif-1' }), { status: 200 });
    }
    if (url.includes('/bundles?uploadType=media')) {
      return new Response(JSON.stringify({ versionCode: 380262 }), { status: 200 });
    }
    if (url.endsWith('/tracks/internal')) {
      const parsed = JSON.parse(opts.body);
      assert.equal(parsed.track, ALLOWED_TRACK);
      assert.equal(parsed.releases[0].status, ALLOWED_RELEASE_STATUS);
      assert.deepEqual(parsed.releases[0].versionCodes, ['380262']);
      return new Response(JSON.stringify({ track: 'internal' }), { status: 200 });
    }
    if (url.endsWith('/edits/edit-wif-1:commit')) {
      return new Response(JSON.stringify({ id: 'edit-wif-1' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const res = await uploadToInternalDraft({
      oidcToken: 'hdr.pay.sig',
      projectNumber: '123456789012',
      aabPath: file,
      expectedSha256: sha256,
      actualPackage: ALLOWED_PACKAGE_NAME,
      actualVersionCode: '380262',
      actualVersionName: '38.2.62',
      expectedVersionCode: '380262',
      expectedVersionName: '38.2.62',
      fetchImpl: mockFetch
    });
    assert.equal(res.ok, true);
    assert.equal(res.authMode, 'workload_identity_federation');
    assert.equal(res.serviceAccount, ALLOWED_SERVICE_ACCOUNT);
    assert.equal(res.track, 'internal');
    assert.equal(res.releaseStatus, 'draft');
    assert.equal(calls.length, 6);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('4. uploadToInternalDraft cleans up uncommitted edit if bundle upload fails', async () => {
  const { dir, file, sha256 } = makeTempAab();
  let deletedEdit = false;

  const mockFetch = async (url, opts = {}) => {
    if (url === 'https://sts.googleapis.com/v1/token') {
      return new Response(JSON.stringify({ access_token: 'sts-tok' }), { status: 200 });
    }
    if (url.includes(':generateAccessToken')) {
      return new Response(JSON.stringify({ accessToken: 'play-tok' }), { status: 200 });
    }
    if (url.endsWith('/edits') && opts.method === 'POST') {
      return new Response(JSON.stringify({ id: 'edit-fail-wif' }), { status: 200 });
    }
    if (url.includes('/bundles?uploadType=media')) {
      return new Response(JSON.stringify({ error: { message: 'Only releases with status draft may be created on draft app' } }), { status: 400 });
    }
    if (url.endsWith('/edits/edit-fail-wif') && opts.method === 'DELETE') {
      deletedEdit = true;
      return new Response(null, { status: 204 });
    }
    return new Response('{}', { status: 500 });
  };

  try {
    await assert.rejects(() => uploadToInternalDraft({
      oidcToken: 'hdr.pay.sig',
      projectNumber: '123456789012',
      aabPath: file,
      expectedSha256: sha256,
      actualPackage: ALLOWED_PACKAGE_NAME,
      actualVersionCode: '380262',
      actualVersionName: '38.2.62',
      expectedVersionCode: '380262',
      expectedVersionName: '38.2.62',
      fetchImpl: mockFetch
    }), /bundles\.upload failed/);
    assert.equal(deletedEdit, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5. uploadToInternalDraft supports internal-staging AAB & completed status while rejecting other tracks/statuses', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-aab-staging-test-'));
  const file = path.join(dir, 'cash-memo-studio-38.2.63-internal-staging.aab');
  const content = Buffer.from('PK\x03\x04FAKE_STAGING_AAB_380263');
  fs.writeFileSync(file, content);
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');

  let calledOnRejected = false;
  const rejectMockFetch = async () => { calledOnRejected = true; throw new Error('Should not be called'); };

  try {
    await assert.rejects(() => uploadToInternalDraft({
      oidcToken: 'hdr.pay.sig',
      projectNumber: '123456789012',
      aabPath: file,
      expectedSha256: sha256,
      actualPackage: ALLOWED_PACKAGE_NAME,
      actualVersionCode: '380263',
      actualVersionName: '38.2.63',
      expectedVersionCode: '380263',
      expectedVersionName: '38.2.63',
      track: 'production',
      releaseStatus: 'completed',
      fetchImpl: rejectMockFetch
    }), /Unauthorized track/);

    await assert.rejects(() => uploadToInternalDraft({
      oidcToken: 'hdr.pay.sig',
      projectNumber: '123456789012',
      aabPath: file,
      expectedSha256: sha256,
      actualPackage: ALLOWED_PACKAGE_NAME,
      actualVersionCode: '380263',
      actualVersionName: '38.2.63',
      expectedVersionCode: '380263',
      expectedVersionName: '38.2.63',
      track: 'internal',
      releaseStatus: 'inProgress',
      fetchImpl: rejectMockFetch
    }), /Invalid releaseStatus/);

    assert.equal(calledOnRejected, false);
    assert.deepEqual(ALLOWED_RELEASE_STATUSES, ['draft', 'completed']);
    assert.deepEqual(validateTrackAndStatus('internal', 'draft'), { track: 'internal', releaseStatus: 'draft' });
    assert.deepEqual(validateTrackAndStatus('internal', 'completed'), { track: 'internal', releaseStatus: 'completed' });

    const completedFetch = async (url, opts = {}) => {
      if (url === 'https://sts.googleapis.com/v1/token') {
        return new Response(JSON.stringify({ access_token: 'sts-tok-2' }), { status: 200 });
      }
      if (url.includes(':generateAccessToken')) {
        return new Response(JSON.stringify({ accessToken: 'play-tok-2' }), { status: 200 });
      }
      if (url.endsWith('/edits') && opts.method === 'POST') {
        return new Response(JSON.stringify({ id: 'edit-completed-1' }), { status: 200 });
      }
      if (url.includes('/bundles?uploadType=media')) {
        return new Response(JSON.stringify({ versionCode: 380263 }), { status: 200 });
      }
      if (url.endsWith('/tracks/internal')) {
        const parsed = JSON.parse(opts.body);
        assert.equal(parsed.track, 'internal');
        assert.equal(parsed.releases[0].status, 'completed');
        assert.deepEqual(parsed.releases[0].versionCodes, ['380263']);
        return new Response(JSON.stringify({ track: 'internal' }), { status: 200 });
      }
      if (url.endsWith('/edits/edit-completed-1:commit')) {
        return new Response(JSON.stringify({ id: 'edit-completed-1' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const res = await uploadToInternalDraft({
      oidcToken: 'hdr.pay.sig',
      projectNumber: '123456789012',
      aabPath: file,
      expectedSha256: sha256,
      actualPackage: ALLOWED_PACKAGE_NAME,
      actualVersionCode: '380263',
      actualVersionName: '38.2.63',
      expectedVersionCode: '380263',
      expectedVersionName: '38.2.63',
      track: 'internal',
      releaseStatus: 'completed',
      fetchImpl: completedFetch
    });
    assert.equal(res.ok, true);
    assert.equal(res.track, 'internal');
    assert.equal(res.releaseStatus, 'completed');
    assert.equal(res.versionCode, '380263');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('6. uploadToInternalDraft supports alpha (Closed Testing) track while rejecting production and beta', async () => {
  const { dir, file, sha256 } = makeTempAab();
  try {
    assert.deepEqual(ALLOWED_TRACKS, ['internal', 'alpha']);
    await assert.rejects(() => uploadToInternalDraft({
      oidcToken: 'hdr.pay.sig',
      projectNumber: '123456789012',
      aabPath: file,
      expectedSha256: sha256,
      actualPackage: ALLOWED_PACKAGE_NAME,
      actualVersionCode: '380264',
      actualVersionName: '38.2.64',
      expectedVersionCode: '380264',
      expectedVersionName: '38.2.64',
      track: 'beta',
      releaseStatus: 'draft',
      fetchImpl: async () => { throw new Error('Should not be called'); }
    }), /Unauthorized track/);

    const alphaFetch = async (url, opts = {}) => {
      if (url === 'https://sts.googleapis.com/v1/token') {
        return new Response(JSON.stringify({ access_token: 'sts-tok-3' }), { status: 200 });
      }
      if (url.includes(':generateAccessToken')) {
        return new Response(JSON.stringify({ accessToken: 'play-tok-3' }), { status: 200 });
      }
      if (url.endsWith('/edits') && opts.method === 'POST') {
        return new Response(JSON.stringify({ id: 'edit-alpha-1' }), { status: 200 });
      }
      if (url.includes('/bundles?uploadType=media')) {
        return new Response(JSON.stringify({ versionCode: 380264 }), { status: 200 });
      }
      if (url.endsWith('/tracks/alpha')) {
        const parsed = JSON.parse(opts.body);
        assert.equal(parsed.track, 'alpha');
        assert.equal(parsed.releases[0].status, 'draft');
        assert.deepEqual(parsed.releases[0].versionCodes, ['380264']);
        return new Response(JSON.stringify({ track: 'alpha' }), { status: 200 });
      }
      if (url.endsWith('/edits/edit-alpha-1:commit')) {
        return new Response(JSON.stringify({ id: 'edit-alpha-1' }), { status: 200 });
      }
      return new Response('{}', { status: 404 });
    };

    const res = await uploadToInternalDraft({
      oidcToken: 'hdr.pay.sig',
      projectNumber: '123456789012',
      aabPath: file,
      expectedSha256: sha256,
      actualPackage: ALLOWED_PACKAGE_NAME,
      actualVersionCode: '380264',
      actualVersionName: '38.2.64',
      expectedVersionCode: '380264',
      expectedVersionName: '38.2.64',
      track: 'alpha',
      releaseStatus: 'draft',
      fetchImpl: alphaFetch
    });
    assert.equal(res.ok, true);
    assert.equal(res.track, 'alpha');
    assert.equal(res.releaseStatus, 'draft');
    assert.equal(res.versionCode, '380264');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
