// Worker process for zd204-sf04-live-check.cjs. Each phase runs as its own OS process
// (spawned by the orchestrator) so phase 2 is a genuine process restart, not just a new
// object inside one process. Communicates over IPC; exits immediately after the phase it
// was asked to run so the orchestrator can fork a fresh process for the next phase.
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');
const Module = require('node:module');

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

// Builds the same R2UploadRequest shape as CloudflareStorage.prepareUploadRequest
// (libraries/nestjs-libraries/src/upload/cloudflare.storage.ts): id/digest come from
// mediaUploadIdentity, name is the R2 object key, and path is the public upload URL
// (CLOUDFLARE_BUCKET_URL + '/' + name) -- a field MediaRepository.saveR2UploadRequest
// writes unconditionally (media.repository.ts:29), so it must always be present.
function buildUploadRequest({ mediaUploadIdentity, orgId, keySeed, namePrefix, uploadUrl, body }) {
  const { id, digest } = mediaUploadIdentity(orgId, keySeed, body);
  const name = `${namePrefix}upload-${id}.png`;
  return { id, digest, name, path: `${uploadUrl}/${name}` };
}
module.exports = { buildUploadRequest };

async function main() {
  const phase = process.env.ZD204_PHASE;
  const { S3Client, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command } = repoRequire('@aws-sdk/client-s3');
  const { PrismaService, PrismaRepository } = loadTs(path.join(library, 'database/prisma/prisma.service.ts'));
  const { MediaRepository } = loadTs(path.join(library, 'database/prisma/media/media.repository.ts'));
  const { mediaUploadIdentity, writeR2Upload, UploadRequestConflict } = loadTs(path.join(library, 'upload/r2.upload.request.ts'));

  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const bucket = process.env.CLOUDFLARE_BUCKETNAME;
  const endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
  const client = new S3Client({
    endpoint,
    region: process.env.CLOUDFLARE_REGION || 'auto',
    credentials: {
      accessKeyId: process.env.CLOUDFLARE_ACCESS_KEY,
      secretAccessKey: process.env.CLOUDFLARE_SECRET_ACCESS_KEY,
    },
    maxAttempts: 1,
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });

  const orgId = process.env.ZD204_ORG_ID;
  const keySeed = process.env.ZD204_KEY_SEED;
  const namePrefix = process.env.ZD204_NAME_PREFIX;
  const uploadUrl = process.env.CLOUDFLARE_BUCKET_URL;
  const bytes = Buffer.from('synthetic zd204 sf04 live restart test bytes');
  const build = (body = bytes) => {
    const req = buildUploadRequest({ mediaUploadIdentity, orgId, keySeed, namePrefix, uploadUrl, body });
    return { ...req, store: () => writeR2Upload(client, bucket, req.name, body, 'image/png', req.digest) };
  };

  const db = new PrismaService();
  const repo = new MediaRepository(new PrismaRepository(db), db);

  try {
    if (phase === 'interrupt') {
      const req = build();
      client.middlewareStack.add((next, ctx) => async (args) => {
        if (args.input.Key === req.name && ctx.commandName === 'PutObjectCommand') {
          await next(args); // real PUT lands on R2 (genuine storage acknowledgement)
          process.send({ ok: true, id: req.id, name: req.name, note: 'storage acked; killing process before DB commit' });
          process.exit(17); // literal process death between storage ack and the DB commit
        }
        return next(args);
      }, { step: 'initialize', name: 'killAtCommit' });
      await repo.saveR2UploadRequest(orgId, req); // never resolves; process exits above
      return;
    }

    if (phase === 'recover') {
      const req = build();
      const [recovered, parallelReplay] = await Promise.all([
        repo.saveR2UploadRequest(orgId, req),
        repo.saveR2UploadRequest(orgId, req),
      ]);
      const conflictOk = await repo.saveR2UploadRequest(orgId, build(Buffer.from('different bytes'))).then(
        () => false,
        (e) => e instanceof UploadRequestConflict
      );
      const mediaCount = await db.media.count({ where: { id: req.id } });
      const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: req.name }));
      const objectBytes = Buffer.from(await object.Body.transformToByteArray());
      process.send({
        ok: true,
        recoveredId: recovered.id,
        replayMatchesRecovered: JSON.stringify(parallelReplay) === JSON.stringify(recovered),
        conflictRejected: conflictOk,
        mediaCount,
        objectBytesMatch: objectBytes.equals(bytes),
        name: req.name,
        id: req.id,
      });
      process.exit(0);
    }

    if (phase === 'cleanup') {
      const req = build();
      let objectGone = false;
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: req.name }));
      } catch (e) {
        objectGone = (e.$metadata && e.$metadata.httpStatusCode === 404) || e.name === 'NotFound';
        if (!objectGone) throw e; // never swallow an unexpected cleanup error
      }
      process.send({ ok: true, objectAlreadyGoneBeforeDelete: objectGone, id: req.id, name: req.name });
      process.exit(0);
    }

    throw new Error(`unknown ZD204_PHASE: ${phase}`);
  } catch (error) {
    process.send({ ok: false, error: String(error && error.stack || error) });
    process.exit(1);
  } finally {
    await db.$disconnect().catch(() => {});
    client.destroy();
  }
}

if (require.main === module) main();
