// ZD-SF-04 items #2/#7 live verification: exercises the deployed atomic/idempotent
// media upload recovery (r2.upload.request.ts / media.repository.ts) against the
// REAL authorized R2 bucket using a disposable org and a safety-prefixed test key.
// Deletes the object and DB rows it creates, on success or failure.
//
// Run from the repo root on the application server:
//   POSTIZ_LIVE_S3_ENDPOINT=<r2 endpoint used by this deployment> \
//   POSTIZ_LIVE_S3_BUCKET=<configured bucket name> \
//   node scripts/zd204-sf04-live-check.cjs
// (DATABASE_URL and the R2 credential env vars already used by the running app
// must be present in this shell/container; no new credentials are introduced.)
const assert = require('node:assert/strict');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const ts = require('typescript');
const fs = require('node:fs');
const Module = require('node:module');
const { S3Client, DeleteObjectCommand, ListObjectsV2Command, GetObjectCommand } = require('@aws-sdk/client-s3');

const library = path.resolve(__dirname, '../libraries/nestjs-libraries/src');
const repoRequire = Module.createRequire(path.resolve(__dirname, '../package.json'));
const loaded = new Map();
function loadTs(file) {
  if (loaded.has(file)) return loaded.get(file).exports;
  const transpiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, experimentalDecorators: true },
  });
  const runtime = new Module(file, module);
  loaded.set(file, runtime);
  runtime.require = (specifier) => {
    const prefix = '@gitroom/nestjs-libraries/';
    if (specifier.startsWith(prefix)) return loadTs(path.join(library, specifier.slice(prefix.length) + '.ts'));
    if (specifier.startsWith('./')) return loadTs(path.resolve(path.dirname(file), specifier + '.ts'));
    return repoRequire(specifier);
  };
  runtime._compile(transpiled.outputText, file);
  return runtime.exports;
}

const { PrismaService, PrismaRepository } = loadTs(path.join(library, 'database/prisma/prisma.service.ts'));
const { MediaRepository } = loadTs(path.join(library, 'database/prisma/media/media.repository.ts'));
const { mediaUploadIdentity, writeR2Upload, UploadRequestConflict } = loadTs(path.join(library, 'upload/r2.upload.request.ts'));

const endpoint = process.env.POSTIZ_LIVE_S3_ENDPOINT || process.env.CLOUDFLARE_BUCKET_URL;
const bucket = process.env.POSTIZ_LIVE_S3_BUCKET || process.env.CLOUDFLARE_BUCKETNAME;
assert.ok(endpoint, 'POSTIZ_LIVE_S3_ENDPOINT must be set');
assert.ok(bucket, 'POSTIZ_LIVE_S3_BUCKET must be set');
assert.ok(process.env.DATABASE_URL, 'DATABASE_URL must be set');
const keyPrefix = `zd204-sf04-live-test/${randomUUID()}/`;

const makeClient = () => new S3Client({ region: 'auto', endpoint, maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED' });

test('[LIVE R2] ambiguous storage acknowledgement recovers exactly one object/row after restart; conflict and cleanup hold', async (t) => {
  const db = new PrismaService();
  const firstS3 = makeClient();
  const org = await db.organization.create({ data: { name: `zd204-sf04-live-${randomUUID()}` } });
  const repo = new MediaRepository(new PrismaRepository(db), db);
  const bytes = Buffer.from('synthetic zd204 sf04 live test bytes');
  const name = (id) => `${keyPrefix}upload-${id}.png`;
  const request = (client, key, body = bytes) => {
    const { id, digest } = mediaUploadIdentity(org.id, key, body);
    return { id, digest, name: name(id), store: () => writeR2Upload(client, bucket, name(id), body, 'image/png', digest) };
  };
  const ambiguousKey = randomUUID();
  const ambiguous = request(firstS3, ambiguousKey);

  t.after(async () => {
    try { await firstS3.send(new DeleteObjectCommand({ Bucket: bucket, Key: ambiguous.name })); } catch {}
    try {
      await db.media.deleteMany({ where: { id: ambiguous.id } });
      await db.mediaUploadRequest?.deleteMany?.({ where: { id: ambiguous.id } }).catch(() => {});
      await db.organization.delete({ where: { id: org.id } });
    } catch {}
    await db.$disconnect();
    firstS3.destroy();
  });

  let acknowledgementLost = false;
  firstS3.middlewareStack.add((next, ctx) => async (args) => {
    if (args.input.Key === ambiguous.name) {
      if (ctx.commandName === 'PutObjectCommand') {
        assert.equal(args.input.IfNoneMatch, '*');
        await next(args);
        acknowledgementLost = true;
        throw new Error('storage acknowledgement lost');
      }
      if (ctx.commandName === 'HeadObjectCommand' && acknowledgementLost) throw new Error('storage briefly unavailable');
    }
    return next(args);
  }, { step: 'initialize', name: 'liveAckLoss' });

  const list = async (client, prefix) => (await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix }))).Contents?.map((i) => i.Key) ?? [];

  await assert.rejects(repo.saveR2UploadRequest(org.id, ambiguous), /storage acknowledgement lost/);
  assert.deepEqual(await list(firstS3, ambiguous.name), [ambiguous.name]);
  assert.equal(await db.media.count({ where: { id: ambiguous.id } }), 0);

  const storage = makeClient();
  const resumeAmbiguous = request(storage, ambiguousKey);
  const [recovered, parallelReplay] = await Promise.all([
    repo.saveR2UploadRequest(org.id, resumeAmbiguous),
    repo.saveR2UploadRequest(org.id, resumeAmbiguous),
  ]);
  assert.equal(recovered.id, ambiguous.id);
  assert.deepEqual(parallelReplay, recovered);
  await assert.rejects(
    repo.saveR2UploadRequest(org.id, request(storage, ambiguousKey, Buffer.from('different'))),
    UploadRequestConflict
  );
  assert.equal(await db.media.count({ where: { id: ambiguous.id } }), 1);
  assert.deepEqual(await list(storage, ambiguous.name), [ambiguous.name]);
  const object = await storage.send(new GetObjectCommand({ Bucket: bucket, Key: ambiguous.name }));
  assert.deepEqual(Buffer.from(await object.Body.transformToByteArray()), bytes);
  storage.destroy();
});
