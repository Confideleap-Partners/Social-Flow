import {
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';

export class UploadRequestConflict extends Error {}

export interface R2UploadRequest {
  id: string;
  digest: string;
  name: string;
  path: string;
  store(): Promise<void>;
}

export function mediaUploadIdentity(orgId: string, key: string, bytes: Buffer) {
  const identity = createHash('sha256')
    .update(JSON.stringify([orgId, key]))
    .digest('hex');
  const id = [
    identity.slice(0, 8),
    identity.slice(8, 12),
    `8${identity.slice(13, 16)}`,
    `a${identity.slice(17, 20)}`,
    identity.slice(20, 32),
  ].join('-');
  const digest = createHash('sha256').update(bytes).digest('hex');
  return { id, digest };
}

async function matchesR2Upload(
  client: S3Client,
  bucket: string,
  key: string,
  body: Buffer,
  contentType: string,
  digest: string
): Promise<boolean> {
  const existing = await client
    .send(new HeadObjectCommand({ Bucket: bucket, Key: key }))
    .catch((error) => {
      if (error.$metadata?.httpStatusCode === 404) return undefined;
      throw error;
    });
  if (!existing) return false;
  if (
    existing.Metadata?.['upload-digest'] !== digest ||
    existing.ContentLength !== body.length ||
    existing.ContentType !== contentType
  ) {
    throw new UploadRequestConflict();
  }
  return true;
}

export async function writeR2Upload(
  client: S3Client,
  bucket: string,
  key: string,
  body: Buffer,
  contentType: string,
  digest: string
): Promise<void> {
  const matches = () =>
    matchesR2Upload(client, bucket, key, body, contentType, digest);
  if (await matches()) return;
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        IfNoneMatch: '*',
        Metadata: { 'upload-digest': digest },
      })
    );
  } catch (writeError) {
    // A failed response can follow a successful write. Inspect the committed
    // object and leave the request pending if its outcome is still unknown.
    const recovered = await matches().catch((error) => {
      if (error instanceof UploadRequestConflict) throw error;
      throw writeError;
    });
    if (!recovered) throw writeError;
  }
}
