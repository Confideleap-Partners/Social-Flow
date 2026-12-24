// ZD-SF-04 items #2/#7 live verification, corrected per owner review:
//  - Uses an ISOLATED test database (ZD204_TEST_DATABASE_URL), never the deployed app's
//    DATABASE_URL. Refuses to run if the two are equal.
//  - All R2 writes are restricted to the __programme204-tests__/sf04/ prefix.
//  - Maps the app's existing Cloudflare env vars (CLOUDFLARE_ACCOUNT_ID/ACCESS_KEY/
//    SECRET_ACCESS_KEY/REGION/BUCKETNAME) internally; never logs their values. The R2
//    endpoint is derived from CLOUDFLARE_ACCOUNT_ID exactly as cloudflare.storage.ts does.
//  - Covers an actual interrupted upload + OS PROCESS RESTART: phase 1 is a child process
//    that performs a real PUT to R2 and is killed (process.exit) immediately after the
//    storage acknowledgement but before the DB commit; phase 2 is a FRESH child process
//    that recovers/replays/rejects-conflict, simulating the real app restarting.
//  - Cleanup is verified explicitly (HEAD must 404 after DELETE) and never swallowed;
//    any cleanup failure is a hard failure of the run, printed in full.
//  - Does not touch, restart, or otherwise modify the running SocialFlow application.
const assert = require('node:assert/strict');
const path = require('node:path');
const { fork } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const PREFIX = '__programme204-tests__/sf04/';

function redactedEnv() {
  const required = [
    'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_ACCESS_KEY', 'CLOUDFLARE_SECRET_ACCESS_KEY',
    'CLOUDFLARE_REGION', 'CLOUDFLARE_BUCKETNAME', 'CLOUDFLARE_BUCKET_URL',
  ];
  for (const key of required) assert.ok(process.env[key], `${key} must already be set in this environment`);
  assert.ok(process.env.ZD204_TEST_DATABASE_URL, 'ZD204_TEST_DATABASE_URL (isolated test DB) must be set');
  assert.notEqual(
    process.env.ZD204_TEST_DATABASE_URL, process.env.DATABASE_URL,
    'ZD204_TEST_DATABASE_URL must NOT equal the deployed application DATABASE_URL'
  );
  return {
    ...process.env,
    DATABASE_URL: process.env.ZD204_TEST_DATABASE_URL, // isolated test DB only, for the child
  };
}

function runPhase(phase, extra) {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, 'zd204-sf04-live-worker.cjs'), [], {
      env: { ...redactedEnv(), ZD204_PHASE: phase, ...extra },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    let message = null;
    child.on('message', (m) => { message = m; });
    child.on('exit', (code) => {
      if (phase === 'interrupt') {
        // Expected: the worker kills itself (exit 17) right after the real storage ack,
        // before it would have committed to the DB — this IS the simulated crash.
        if (code === 17 && message && message.ok) return resolve(message);
        return reject(new Error(`interrupt phase exited ${code}, message=${JSON.stringify(message)}`));
      }
      if (code === 0 && message && message.ok) return resolve(message);
      reject(new Error(`${phase} phase exited ${code}, message=${JSON.stringify(message)}`));
    });
    child.on('error', reject);
  });
}

async function main() {
  const orgId = `zd204-sf04-live-${randomUUID()}`;
  const keySeed = randomUUID();
  const namePrefix = `${PREFIX}${randomUUID()}/`;
  const common = { ZD204_ORG_ID: orgId, ZD204_KEY_SEED: keySeed, ZD204_NAME_PREFIX: namePrefix };

  console.log('[1/3] interrupt: real PUT to R2, then kill process before DB commit...');
  const interrupted = await runPhase('interrupt', common);
  assert.ok(interrupted.name.startsWith(PREFIX), `object key escaped the authorized prefix: ${interrupted.name}`);

  console.log('[2/3] recover: fresh process (simulated restart) replays/recovers...');
  const recovered = await runPhase('recover', common);
  assert.equal(recovered.recoveredId, interrupted.id, 'recovery must resolve to the same logical upload (item #7)');
  assert.ok(recovered.replayMatchesRecovered, 'concurrent duplicate requests must collapse to one effect (item #2)');
  assert.ok(recovered.conflictRejected, 'same key + different payload must be rejected, not silently accepted');
  assert.equal(recovered.mediaCount, 1, 'exactly one media row must exist after recovery, no duplicate/orphan');
  assert.ok(recovered.objectBytesMatch, 'the recovered object bytes must match what was actually written');

  console.log('[3/3] cleanup: deleting the test object/rows and verifying removal...');
  const cleanup = await runPhase('cleanup', common);

  // Explicit, unswallowed cleanup verification, performed in THIS process against the
  // isolated test DB and the real bucket, independent of what the child claimed.
  const { S3Client, DeleteObjectCommand, HeadObjectCommand } = require('@aws-sdk/client-s3');
  const endpoint = `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const s3 = new S3Client({
    endpoint,
    region: process.env.CLOUDFLARE_REGION || 'auto',
    credentials: {
      accessKeyId: process.env.CLOUDFLARE_ACCESS_KEY,
      secretAccessKey: process.env.CLOUDFLARE_SECRET_ACCESS_KEY,
    },
    maxAttempts: 1,
  });
  await s3.send(new DeleteObjectCommand({ Bucket: process.env.CLOUDFLARE_BUCKETNAME, Key: cleanup.name }));
  let headFailedAs404 = false;
  try {
    await s3.send(new HeadObjectCommand({ Bucket: process.env.CLOUDFLARE_BUCKETNAME, Key: cleanup.name }));
  } catch (e) {
    headFailedAs404 = (e.$metadata && e.$metadata.httpStatusCode === 404) || e.name === 'NotFound';
    if (!headFailedAs404) throw e; // do not swallow: an unexpected error fails the run
  }
  assert.ok(headFailedAs404, `cleanup did not actually remove ${cleanup.name} from R2 — HEAD still succeeded`);
  s3.destroy();

  // Delete the isolated-DB rows this run created, in the isolated DB only, and verify.
  const { PrismaClient } = require(path.join(__dirname, '../node_modules/@prisma/client'));
  const db = new PrismaClient({ datasources: { db: { url: process.env.ZD204_TEST_DATABASE_URL } } });
  await db.media.deleteMany({ where: { id: cleanup.id } });
  const remaining = await db.media.count({ where: { id: cleanup.id } });
  await db.organization.deleteMany({ where: { id: orgId } });
  const orgRemaining = await db.organization.count({ where: { id: orgId } });
  await db.$disconnect();
  assert.equal(remaining, 0, 'cleanup did not remove the test media row from the isolated test DB');
  assert.equal(orgRemaining, 0, 'cleanup did not remove the test organization row from the isolated test DB');

  console.log('PASS: ZD-SF-04 items #2 and #7 verified against the live R2 bucket (isolated test DB, prefixed keys, process-restart recovery). Cleanup confirmed.');
}

main().catch((error) => {
  console.error('FAIL:', error && error.stack || error);
  process.exitCode = 1;
});
