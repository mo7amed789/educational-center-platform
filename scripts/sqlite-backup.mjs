import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, copyFile, stat, chmod } from 'node:fs/promises';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

async function integrity(database) {
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + database } } });
  try {
    const rows = await client.$queryRawUnsafe('PRAGMA integrity_check');
    if (rows.length !== 1 || Object.values(rows[0])[0] !== 'ok') throw new Error('BACKUP_INTEGRITY_FAILED');
  } finally { await client.$disconnect(); }
}
// SQLite VACUUM INTO is a consistent snapshot, including committed WAL data.
export async function backupSqlite(database, directory) {
  if (!(await stat(database)).size) throw new Error('EMPTY_DATABASE');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const filename = path.join(directory, 'backup-' + Date.now() + '-' + randomUUID() + '.db');
  const client = new PrismaClient({ datasources: { db: { url: 'file:' + database } } });
  try {
    await client.$executeRaw`VACUUM INTO ${filename}`;
    await chmod(filename, 0o600);
    await integrity(filename);
    return filename;
  } catch (error) { await rm(filename, { force: true }); throw error; }
  finally { await client.$disconnect(); }
}
// Caller must stop the app and close all DB connections before restoring.
export async function restoreSqlite(database, filename) {
  if (path.resolve(database) === path.resolve(filename)) throw new Error('BACKUP_IS_DATABASE');
  if (!(await stat(filename)).size) throw new Error('EMPTY_BACKUP');
  await integrity(filename); // Reject broken backups before touching the current DB.
  const staging = database + '.restore-' + randomUUID();
  try {
    await copyFile(filename, staging);
    await chmod(staging, 0o600);
    await integrity(staging);
    await rm(database + '-wal', { force: true });
    await rm(database + '-shm', { force: true });
    await rename(staging, database);
  } finally { await rm(staging, { force: true }); }
}
