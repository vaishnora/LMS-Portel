import { createReadStream } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { stat, unlink } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { env } from '../../config/env.ts';

const defaultDirectory = process.platform === 'darwin'
  ? join(homedir(), 'Library', 'Application Support', 'Vaishnora', 'course-materials')
  : join(homedir(), '.local', 'share', 'vaishnora', 'course-materials');

export const courseMaterialDirectory = resolve(process.env.COURSE_FILE_STORAGE_DIR || defaultDirectory);
export const MAX_COURSE_FILE_BYTES = 250 * 1024 * 1024;
export const objectStorageEnabled = env.COURSE_STORAGE_MODE === 's3';

const s3Client = objectStorageEnabled ? new S3Client({
  endpoint: env.OBJECT_STORAGE_ENDPOINT,
  region: env.OBJECT_STORAGE_REGION,
  forcePathStyle: true,
  credentials: { accessKeyId: env.OBJECT_STORAGE_ACCESS_KEY_ID!, secretAccessKey: env.OBJECT_STORAGE_SECRET_ACCESS_KEY! },
}) : null;

let storageHealthCheckedAt = 0;
let storageHealthResult = false;
let storageHealthPromise: Promise<boolean> | null = null;

function objectKey(storageKey: string): string {
  if (!/^[a-f0-9-]{36}\.[a-z0-9]{1,10}$/i.test(storageKey) || basename(storageKey) !== storageKey) throw new Error('Invalid course material storage key.');
  return `course-materials/${storageKey}`;
}

function requireObjectStorage() {
  if (!s3Client || !env.OBJECT_STORAGE_BUCKET) throw new Error('Object storage is not configured.');
  return { client: s3Client, bucket: env.OBJECT_STORAGE_BUCKET };
}

export function localCourseMaterialPath(storageKey: string): string {
  const path = resolve(courseMaterialDirectory, storageKey);
  if (basename(path) !== storageKey || basename(storageKey) !== storageKey) throw new Error('Invalid course material storage key.');
  return path;
}

export async function storeCourseMaterial(storageKey: string, filePath: string, mimeType: string): Promise<void> {
  if (!objectStorageEnabled) return;
  const { client, bucket } = requireObjectStorage();
  const fileStat = await stat(filePath);
  await client.send(new PutObjectCommand({ Bucket: bucket, Key: objectKey(storageKey), Body: createReadStream(filePath), ContentLength: fileStat.size, ContentType: mimeType }));
}

export async function deleteCourseMaterial(storageKey: string): Promise<void> {
  if (objectStorageEnabled) {
    const { client, bucket } = requireObjectStorage();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: objectKey(storageKey) }));
  }
  await unlink(localCourseMaterialPath(storageKey)).catch(() => undefined);
}

export async function getCourseMaterialStream(storageKey: string, range?: { start: number; end: number }): Promise<Readable> {
  const { client, bucket } = requireObjectStorage();
  const result = await client.send(new GetObjectCommand({
    Bucket: bucket,
    Key: objectKey(storageKey),
    ...(range ? { Range: `bytes=${range.start}-${range.end}` } : {}),
  }));
  if (!result.Body || typeof (result.Body as Readable).pipe !== 'function') throw new Error('Object storage returned no readable course file.');
  return result.Body as Readable;
}

export async function verifyCourseMaterialObject(storageKey: string, expectedSize: number): Promise<boolean> {
  const { client, bucket } = requireObjectStorage();
  try {
    const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: objectKey(storageKey) }));
    return result.ContentLength === expectedSize;
  } catch (error) {
    if (error && typeof error === 'object' && '$metadata' in error && (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return false;
    throw error;
  }
}

export async function isCourseStorageReady(): Promise<boolean> {
  if (!objectStorageEnabled) return true;
  if (storageHealthPromise) return storageHealthPromise;
  if (Date.now() - storageHealthCheckedAt < 5_000) return storageHealthResult;
  storageHealthPromise = (async () => {
    const { client, bucket } = requireObjectStorage();
    const key = 'course-materials/.vaishnora-storage-check';
    try {
      await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      storageHealthResult = true;
    } catch (error) {
      const details = error && typeof error === 'object' ? error as { name?: string; $metadata?: { httpStatusCode?: number } } : {};
      if (details.name === 'NotFound' || details.name === 'NoSuchKey' || details.$metadata?.httpStatusCode === 404) {
        try {
          await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: 'Vaishnora private storage readiness marker.', ContentType: 'text/plain', CacheControl: 'no-store' }));
          storageHealthResult = true;
        } catch { storageHealthResult = false; }
      } else storageHealthResult = false;
    }
    storageHealthCheckedAt = Date.now();
    return storageHealthResult;
  })().finally(() => { storageHealthPromise = null; });
  return storageHealthPromise;
}
