import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, openSync, renameSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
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

/** Only collect abandoned temporary files in the dated local upload tree. */
export function purgeExpiredUploadParts(root: string, now = Date.now()): void {
  const walk = (directory: string, depth: number): void => {
    let entries: ReturnType<typeof readdirSync>;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const name = entry.name;
      const path = join(directory, name);
      if (depth < 3 && entry.isDirectory() && (depth === 0 ? /^\d{4}$/ : /^\d{2}$/).test(name)) {
        walk(path, depth + 1);
      } else if (depth === 3 && entry.isFile() && /^\.postiz-upload-[0-9a-f-]{36}\.part$/.test(name)) {
        try {
          if (now - statSync(path).mtimeMs >= 60 * 60 * 1000) unlinkSync(path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    }
  };
  walk(root, 0);
}
