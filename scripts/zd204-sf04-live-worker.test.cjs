// Regression test for the ZD-SF-04 interrupt-phase failure:
// PrismaClientValidationError "Argument path is missing" at media.repository.ts:29,
// raised from zd204-sf04-live-worker.cjs's build(). The test request object was
// missing `path`, which MediaRepository.saveR2UploadRequest always writes and which
// CloudflareStorage.prepareUploadRequest (the real caller) always supplies as
// `${CLOUDFLARE_BUCKET_URL}/${name}`. No R2 or database calls here.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildUploadRequest } = require('./zd204-sf04-live-worker.cjs');

function fakeMediaUploadIdentity(orgId, keySeed, body) {
  return { id: `${orgId}-${keySeed}-id`, digest: `${body.length}-digest` };
}

test('buildUploadRequest includes a non-empty path derived from CLOUDFLARE_BUCKET_URL', () => {
  const req = buildUploadRequest({
    mediaUploadIdentity: fakeMediaUploadIdentity,
    orgId: 'org-1',
    keySeed: 'seed-1',
    namePrefix: '__programme204-tests__/sf04/run-1/',
    uploadUrl: 'https://media.example.test',
    body: Buffer.from('hello'),
  });
  assert.equal(req.name, '__programme204-tests__/sf04/run-1/upload-org-1-seed-1-id.png');
  assert.equal(req.path, `https://media.example.test/${req.name}`);
  assert.ok(req.path && req.path.length > 0, 'path must not be missing (media.repository.ts:29 requires it)');
});

test('buildUploadRequest produces the exact R2UploadRequest fields MediaRepository.saveR2UploadRequest reads', () => {
  const req = buildUploadRequest({
    mediaUploadIdentity: fakeMediaUploadIdentity,
    orgId: 'org-2',
    keySeed: 'seed-2',
    namePrefix: '__programme204-tests__/sf04/run-2/',
    uploadUrl: 'https://media.example.test',
    body: Buffer.from('world'),
  });
  assert.deepEqual(Object.keys(req).sort(), ['digest', 'id', 'name', 'path']);
});
