import 'dotenv/config';
import { stat } from 'node:fs/promises';
import { prisma } from '../config/prisma.ts';
import { courseMaterialDirectory, objectStorageEnabled, localCourseMaterialPath, storeCourseMaterial, verifyCourseMaterialObject } from '../modules/courses/storage.ts';

async function main() {
  if (!objectStorageEnabled) throw new Error('Set COURSE_STORAGE_MODE=s3 and configure the private object storage credentials before migrating course files.');
  const materials = await prisma.learningMaterial.findMany({ orderBy: { id: 'asc' }, select: { storageKey: true, sizeBytes: true, mimeType: true } });
  let copied = 0;
  let alreadyPresent = 0;
  for (const material of materials) {
    const expectedSize = Number(material.sizeBytes);
    if (await verifyCourseMaterialObject(material.storageKey, expectedSize)) { alreadyPresent += 1; continue; }
    const filePath = localCourseMaterialPath(material.storageKey);
    let localSize: number;
    try { localSize = (await stat(filePath)).size; }
    catch { throw new Error(`Local copy is missing and no verified object exists for ${material.storageKey}. No local files were removed.`); }
    if (localSize !== expectedSize) throw new Error(`Local size does not match database metadata for ${material.storageKey}. No local files were removed.`);
    await storeCourseMaterial(material.storageKey, filePath, material.mimeType);
    if (!(await verifyCourseMaterialObject(material.storageKey, expectedSize))) throw new Error(`Object size verification failed for ${material.storageKey}. No local files were removed.`);
    copied += 1;
    process.stdout.write(`Copied and verified ${copied + alreadyPresent}/${materials.length} course files.\n`);
  }
  process.stdout.write(`Verified all ${materials.length} course files in object storage (${copied} copied, ${alreadyPresent} already present). Local copies were kept. Storage directory: ${courseMaterialDirectory}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Course file migration failed.'}\n`);
  process.exitCode = 1;
}).finally(async () => {
  await prisma.$disconnect();
});
