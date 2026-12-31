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
  parseServiceAccount,
  uploadToInternalDraft
} from './upload-play-internal.mjs';

function makeTestServiceAccount() {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  return JSON.stringify({
    client_email: 'cms-play-test@example.iam.gserviceaccount.com',
    private_key: pem,
    token_uri: 'https://oauth2.googleapis.com/token'
  });
}

function makeTempAab() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-aab-test-'));
  const file = path.join(dir, 'cash-memo-studio-38.2.62.aab');
  const content = Buffer.from('PK\x03\x04FAKE_AAB_CONTENT_380262');
  fs.writeFileSync(file, content);
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');
  return { dir, file, sha256 };
}

test('1. parseServiceAccount fails closed on missing or malformed credentials', () => {
  assert.throws(() => parseServiceAccount(''), /not valid JSON/);
  assert.throws(() => parseServiceAccount('{}'), /missing required client_email/);
  assert.throws(() => parseServiceAccount(JSON.stringify({ client_email: 'a@b.com', private_key: 'bad' })), /missing required/);
});

test('2. uploadToInternalDraft rejects package, version, or SHA-256 mismatch before any network call', async () => {
  const { dir, file, sha256 } = makeTempAab();
  const sa = makeTestServiceAccount();
  let called = false;
  const mockFetch = async () => { called = true; throw new Error('Should not be called'); };

  try {
    await assert.rejects(() => uploadToInternalDraft({
      serviceAccountJson: sa,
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
      serviceAccountJson: sa,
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

test('3. uploadToInternalDraft targets strictly internal track + draft status and commits edit', async () => {
  const { dir, file, sha256 } = makeTempAab();
  const sa = makeTestServiceAccount();
  const calls = [];

  const mockFetch = async (url, opts = {}) => {
    calls.push({ url, method: opts.method, body: opts.body });
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock-token-123' }), { status: 200 });
    }
    if (url.endsWith('/edits')) {
      return new Response(JSON.stringify({ id: 'edit-999' }), { status: 200 });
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
    if (url.endsWith('/edits/edit-999:commit')) {
      return new Response(JSON.stringify({ id: 'edit-999' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const res = await uploadToInternalDraft({
      serviceAccountJson: sa,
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
    assert.equal(res.track, 'internal');
    assert.equal(res.releaseStatus, 'draft');
    assert.equal(res.versionCode, '380262');
    assert.equal(calls.length, 5);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('4. uploadToInternalDraft cleans up uncommitted edit if upload fails', async () => {
  const { dir, file, sha256 } = makeTempAab();
  const sa = makeTestServiceAccount();
  let deletedEdit = false;

  const mockFetch = async (url, opts = {}) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      return new Response(JSON.stringify({ access_token: 'mock-token' }), { status: 200 });
    }
    if (url.endsWith('/edits') && opts.method === 'POST') {
      return new Response(JSON.stringify({ id: 'edit-fail-1' }), { status: 200 });
    }
    if (url.includes('/bundles?uploadType=media')) {
      return new Response(JSON.stringify({ error: { message: 'Only releases with status draft may be created on draft app' } }), { status: 400 });
    }
    if (url.endsWith('/edits/edit-fail-1') && opts.method === 'DELETE') {
      deletedEdit = true;
      return new Response(null, { status: 204 });
    }
    return new Response('{}', { status: 500 });
  };

  try {
    await assert.rejects(() => uploadToInternalDraft({
      serviceAccountJson: sa,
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
