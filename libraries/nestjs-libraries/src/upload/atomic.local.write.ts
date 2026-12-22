import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function writeUploadAtomically(destination: string, bytes: Buffer): void {
  const temporary = join(dirname(destination), `.postiz-upload-${randomUUID()}.part`);
  const descriptor = openSync(temporary, 'wx', 0o666);
  try {
    try {
      writeFileSync(descriptor, bytes);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, destination);
  } catch (error) {
    try { unlinkSync(temporary); } catch { /* An interrupted write can be collected later. */ }
    throw error;
  }
}
