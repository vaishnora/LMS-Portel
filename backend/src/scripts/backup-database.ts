import 'dotenv/config';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, stat, readdir, writeFile } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { URL } from 'node:url';
import { prisma } from '../config/prisma.ts';
import { courseMaterialDirectory, getCourseMaterialStream, objectStorageEnabled } from '../modules/courses/storage.ts';

function run(command: string, args: string[], extraEnv: NodeJS.ProcessEnv = {}): Promise<void> {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { stdio: 'inherit', env: { ...process.env, ...extraEnv } });
    child.once('error', (error) => reject(new Error(`Could not start ${command}: ${error.message}`)));
    child.once('close', (code) => code === 0 ? resolveRun() : reject(new Error(`${command} exited with status ${code ?? 'unknown'}.`)));
  });
}

function pgPassEscape(value: string): string { return value.replaceAll('\\', '\\\\').replaceAll(':', '\\:'); }

async function main() {
  const connectionString = process.env.DIRECT_DATABASE_URL;
  if (!connectionString) throw new Error('DIRECT_DATABASE_URL is required. Add it to backend/.env before running a backup.');
  const database = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(database.protocol) || !database.hostname || !database.pathname.slice(1)) throw new Error('DIRECT_DATABASE_URL must be a PostgreSQL URL with a host and database name.');
  const dbName = decodeURIComponent(database.pathname.slice(1));
  const username = decodeURIComponent(database.username);
  const password = decodeURIComponent(database.password);
  const port = database.port || '5432';
  const backupDirectory = resolve(process.env.VAISHNORA_BACKUP_DIR || join(homedir(), 'Library', 'Application Support', 'Vaishnora', 'backups'));
  const retentionDays = Number.parseInt(process.env.VAISHNORA_BACKUP_RETENTION_DAYS || '30', 10);
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > 3650) throw new Error('VAISHNORA_BACKUP_RETENTION_DAYS must be between 1 and 3650.');

  await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
  await chmod(backupDirectory, 0o700);
  const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
  const safeName = dbName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const dumpPath = join(backupDirectory, `vaishnora-${safeName}-${stamp}.dump`);
  const archiveFinalPath = dumpPath.replace(/\.dump$/, '-course-materials.tar.gz');
  const manifestPath = dumpPath.replace(/\.dump$/, '.manifest.json');
  const stagedDumpPath = `${dumpPath}.partial`;
  const stagedArchivePath = `${archiveFinalPath}.partial`;
  const stagedManifestPath = `${manifestPath}.partial`;
  const tempDirectory = await mkdtemp(join(tmpdir(), 'vaishnora-backup-'));
  const passFile = join(tempDirectory, 'pgpass');
  let archivePath: string | null = null;
  const sanitizedUrl = new URL(connectionString);
  sanitizedUrl.password = '';
  sanitizedUrl.searchParams.delete('schema');
  try {
    await writeFile(passFile, `${pgPassEscape(database.hostname)}:${pgPassEscape(port)}:${pgPassEscape(dbName)}:${pgPassEscape(username)}:${pgPassEscape(password)}\n`, { mode: 0o600 });
    await chmod(passFile, 0o600);
    await run('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', `--file=${stagedDumpPath}`, `--dbname=${sanitizedUrl.toString()}`], { PGPASSFILE: passFile });
    await chmod(stagedDumpPath, 0o600);
    await run('pg_restore', ['--list', stagedDumpPath]);

    let storageDirectory = courseMaterialDirectory;
    let archivedObjectCount: number | null = null;
    if (objectStorageEnabled) {
      storageDirectory = join(tempDirectory, 'course-materials');
      await mkdir(storageDirectory, { recursive: true, mode: 0o700 });
      const materials = await prisma.learningMaterial.findMany({ orderBy: { id: 'asc' }, select: { storageKey: true } });
      for (const material of materials) {
        const destination = join(storageDirectory, material.storageKey);
        await pipeline(await getCourseMaterialStream(material.storageKey), createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
      }
      archivedObjectCount = materials.length;
    }
    try {
      if ((await stat(storageDirectory)).isDirectory()) {
        archivePath = stagedArchivePath;
        await run('tar', ['-czf', archivePath, '-C', storageDirectory, '.']);
        await chmod(archivePath, 0o600);
        await run('tar', ['-tzf', archivePath]);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    const dumpHash = await fileSha256(stagedDumpPath);
    const archiveHash = archivePath ? await fileSha256(archivePath) : null;
    const manifest = {
      formatVersion: 1,
      createdAt: new Date().toISOString(),
      database: safeName,
      dump: { file: dumpPath.split('/').pop(), sha256: dumpHash },
      courseMaterials: archivePath ? { file: archiveFinalPath.split('/').pop(), sha256: archiveHash, objectCount: archivedObjectCount } : null,
    };
    await writeFile(stagedManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    await chmod(stagedManifestPath, 0o600);
    await rename(stagedDumpPath, dumpPath);
    if (archivePath) await rename(stagedArchivePath, archiveFinalPath);
    await rename(stagedManifestPath, manifestPath);

    const cutoff = Date.now() - retentionDays * 86_400_000;
    for (const entry of await readdir(backupDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith(`vaishnora-${safeName}-`) || !(/\.dump$|\.manifest\.json$|-course-materials\.tar\.gz$/.test(entry.name))) continue;
      const path = join(backupDirectory, entry.name);
      if ((await stat(path)).mtimeMs < cutoff) await rm(path, { force: true });
    }
    process.stdout.write(`Verified database backup: ${dumpPath}\n`);
    if (archivePath) process.stdout.write(`Course file archive: ${archiveFinalPath}${archivedObjectCount === null ? '' : ` (${archivedObjectCount} remote files)`}\n`);
    process.stdout.write(`Integrity manifest: ${manifestPath}\n`);
    process.stdout.write(`Backup folder permissions: owner only. Retention: ${retentionDays} days.\n`);
  } catch (error) {
    await Promise.all([dumpPath, archiveFinalPath, manifestPath, stagedDumpPath, stagedArchivePath, stagedManifestPath].map((path) => rm(path, { force: true }).catch(() => undefined)));
    throw error;
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
    await prisma.$disconnect().catch(() => undefined);
  }
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  const { createReadStream } = await import('node:fs');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Database backup failed.'}\n`);
  process.exitCode = 1;
});
