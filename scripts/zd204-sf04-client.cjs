// Shared S3-client factory for the live-check orchestrator and its forked worker.
// Real runs (the only ones that count as ZD-SF-04 acceptance evidence) always get
// the real S3Client against the real R2 bucket, exactly as before. Setting
// ZD204_FAKE_S3=1 (dry-run harness only, never set by run-sf04-check.ps1) swaps in
// the file-backed FakeS3Client from zd204-sf04-fake-s3.cjs so the setup/wiring can
// be exercised without real R2 credentials or network calls.
function createS3Client(env, repoRequire) {
  if (env.ZD204_FAKE_S3 === '1') {
    const { FakeS3Client } = require('./zd204-sf04-fake-s3.cjs');
    if (!env.ZD204_FAKE_S3_DIR) throw new Error('ZD204_FAKE_S3_DIR must be set when ZD204_FAKE_S3=1');
    return new FakeS3Client(env.ZD204_FAKE_S3_DIR);
  }
  const { S3Client } = repoRequire('@aws-sdk/client-s3');
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  return new S3Client({
    endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
    region: env.CLOUDFLARE_REGION || 'auto',
    credentials: {
      accessKeyId: env.CLOUDFLARE_ACCESS_KEY,
      secretAccessKey: env.CLOUDFLARE_SECRET_ACCESS_KEY,
    },
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
}

module.exports = { createS3Client };
