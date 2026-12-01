import { afterAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { backupSqlite, restoreSqlite } from '../scripts/sqlite-backup.mjs';
const directory = await mkdtemp(path.join(tmpdir(), 'backup-restore-test-'));
const database = path.join(directory, 'fixture.db');
const open = () => new PrismaClient({datasources:{db:{url:'file:'+database}}});
afterAll(async()=>{await rm(directory,{recursive:true,force:true});});
describe('real SQLite snapshot and restore on disposable files',()=>{
 it('restores the snapshot after later writes, retaining committed WAL data',async()=>{
  let client=open();let backup;
  try { await client.$executeRawUnsafe('CREATE TABLE restore_fixture (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');await client.$queryRawUnsafe('PRAGMA journal_mode=WAL');await client.$executeRawUnsafe("INSERT INTO restore_fixture VALUES (1, 'before')");backup=await backupSqlite(database,path.join(directory,'backups'));await client.$executeRawUnsafe("UPDATE restore_fixture SET value='after'"); }
  finally{await client.$disconnect();}
  if(process.platform!=='win32')expect((await stat(backup)).mode & 0o777).toBe(0o600);
  await restoreSqlite(database,backup);client=open();try{expect(await client.$queryRawUnsafe('SELECT value FROM restore_fixture')).toEqual([{value:'before'}]);}finally{await client.$disconnect();}
 });
 it('refuses a corrupt backup without replacing the current database',async()=>{const corrupt=path.join(directory,'broken.db');await writeFile(corrupt,'not a sqlite file');await expect(restoreSqlite(database,corrupt)).rejects.toThrow();const client=open();try{expect(await client.$queryRawUnsafe('SELECT value FROM restore_fixture')).toEqual([{value:'before'}]);}finally{await client.$disconnect();}});
 it('refuses to use the live database as its own backup',async()=>{await expect(restoreSqlite(database,database)).rejects.toThrow('BACKUP_IS_DATABASE');});
});
