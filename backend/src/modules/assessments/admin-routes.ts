import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { courseMaterialDirectory, deleteCourseMaterial, getCourseMaterialStream, localCourseMaterialPath, objectStorageEnabled, storeCourseMaterial } from '../courses/storage.ts';
import { encryptBrowserExamKeys } from './seb-crypto.ts';

export const assessmentAdminRouter = Router();
assessmentAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);
const RESULTS_PAGE_SIZE = 25;
const SEB_CONFIG_MAX_BYTES = 5 * 1024 * 1024;
const sebFields = { sebRequired: true, sebBrowserExamKeyCount: true, sebConfigOriginalName: true } as const;

assessmentAdminRouter.get('/results', asyncHandler(async (request, response) => {
  const parsed = z.object({ cursor: z.string().uuid().optional(), assessmentId: z.string().uuid().optional() }).strict().safeParse(request.query);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Result filter is invalid.' } }); return; }
  const where = { submittedAt: { not: null }, ...(parsed.data.assessmentId ? { assessmentId: parsed.data.assessmentId } : {}) };
  const [attempts, total] = await Promise.all([
    prisma.assessmentAttempt.findMany({
      where, orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      ...(parsed.data.cursor ? { cursor: { id: parsed.data.cursor }, skip: 1 } : {}),
      take: RESULTS_PAGE_SIZE + 1,
      select: {
        id: true, submittedAt: true, startedAt: true, scorePercent: true, passed: true, timedOut: true,
        student: { select: { email: true, studentProfile: { select: { fullName: true } } } },
        assessment: { select: { id: true, title: true, passPercent: true, course: { select: { title: true } } } },
      },
    }),
    prisma.assessmentAttempt.count({ where }),
  ]);
  const rows = attempts.slice(0, RESULTS_PAGE_SIZE);
  response.json({ data: { rows, total, nextCursor: attempts.length > RESULTS_PAGE_SIZE ? rows.at(-1)?.id ?? null : null } });
}));

const createSchema = z.object({
  courseId: z.string().uuid(), title: z.string().trim().min(2).max(180), instructions: z.string().trim().max(3000).optional(),
  passPercent: z.number().int().min(1).max(100).default(60), attemptLimit: z.number().int().min(1).max(20).default(1), durationMinutes: z.number().int().min(1).max(600).nullable().optional(),
}).strict();
const questionSchema = z.object({ prompt: z.string().trim().min(3).max(2000), options: z.array(z.string().trim().min(1).max(300)).min(2).max(6), correctOptionIndex: z.number().int().min(0).max(5) }).strict().refine((q) => q.correctOptionIndex < q.options.length, { message: 'Select a valid correct option.' });

assessmentAdminRouter.get('/', asyncHandler(async (_request, response) => {
  const assessments = await prisma.assessment.findMany({ orderBy: { createdAt: 'desc' }, select: { id: true, courseId: true, title: true, instructions: true, passPercent: true, durationMinutes: true, attemptLimit: true, status: true, ...sebFields, course: { select: { id: true, title: true } }, questions: { orderBy: { position: 'asc' }, select: { id: true, prompt: true, options: true, correctOptionIndex: true, position: true } }, _count: { select: { attempts: true } } } });
  response.json({ data: { assessments } });
}));

assessmentAdminRouter.post('/', requireCsrf, asyncHandler(async (request, response) => {
  const parsed = createSchema.safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_ASSESSMENT', message: 'Enter a title, choose a course and check the assessment settings.' } }); return; }
  const course = await prisma.course.findUnique({ where: { id: parsed.data.courseId }, select: { id: true } });
  if (!course) { response.status(404).json({ error: { code: 'COURSE_NOT_FOUND', message: 'That course could not be found.' } }); return; }
  const assessment = await prisma.assessment.create({ data: parsed.data, include: { course: { select: { id: true, title: true } }, questions: true } });
  response.status(201).json({ data: { assessment } });
}));

assessmentAdminRouter.post('/:assessmentId/questions', requireCsrf, asyncHandler(async (request, response) => {
  const parsed = questionSchema.safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_QUESTION', message: 'Check the question and answer options.' } }); return; }
  const id = z.string().uuid().safeParse(request.params.assessmentId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_ASSESSMENT_ID', message: 'Assessment id is invalid.' } }); return; }
  const assessment = await prisma.assessment.findUnique({ where: { id: id.data }, select: { id: true, status: true } });
  if (!assessment) { response.status(404).json({ error: { code: 'ASSESSMENT_NOT_FOUND', message: 'Assessment not found.' } }); return; }
  if (assessment.status !== 'DRAFT') { response.status(409).json({ error: { code: 'ASSESSMENT_LOCKED', message: 'Unpublish the assessment before editing questions.' } }); return; }
  const position = await prisma.assessmentQuestion.count({ where: { assessmentId: assessment.id } });
  const question = await prisma.assessmentQuestion.create({ data: { ...parsed.data, assessmentId: assessment.id, position } });
  response.status(201).json({ data: { question } });
}));

assessmentAdminRouter.put('/:assessmentId/seb', requireCsrf, asyncHandler(async (request, response) => {
  const id = z.string().uuid().safeParse(request.params.assessmentId);
  const parsed = z.object({ enabled: z.boolean(), browserExamKeys: z.array(z.string().regex(/^[a-f0-9]{64}$/i)).max(16) }).strict().safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_SEB_SETTINGS', message: 'Add valid 64-character Browser Exam Keys.' } }); return; }
  const assessment = await prisma.assessment.findUnique({ where: { id: id.data }, select: { id: true, sebConfigStorageKey: true } });
  if (!assessment) { response.status(404).json({ error: { code: 'ASSESSMENT_NOT_FOUND', message: 'Assessment not found.' } }); return; }
  if (parsed.data.enabled && (!assessment.sebConfigStorageKey || parsed.data.browserExamKeys.length === 0)) { response.status(409).json({ error: { code: 'SEB_SETUP_INCOMPLETE', message: 'Upload the .seb configuration and add at least one Browser Exam Key before enabling Safe Exam Browser.' } }); return; }
  let encrypted: ReturnType<typeof encryptBrowserExamKeys> | null = null;
  if (parsed.data.browserExamKeys.length) {
    try { encrypted = encryptBrowserExamKeys([...new Set(parsed.data.browserExamKeys.map((key) => key.toLowerCase()))]); }
    catch { response.status(503).json({ error: { code: 'SEB_ENCRYPTION_NOT_CONFIGURED', message: 'Safe Exam Browser storage is not configured on the server.' } }); return; }
  }
  const updated = await prisma.assessment.update({ where: { id: assessment.id }, data: { sebRequired: parsed.data.enabled, sebBrowserExamKeysEncrypted: encrypted?.encrypted ?? null, sebBrowserExamKeysIv: encrypted?.iv ?? null, sebBrowserExamKeysAuthTag: encrypted?.authTag ?? null, sebBrowserExamKeyCount: encrypted ? [...new Set(parsed.data.browserExamKeys.map((key) => key.toLowerCase()))].length : 0 }, select: sebFields });
  response.json({ data: { settings: { ...updated, configAvailable: Boolean(assessment.sebConfigStorageKey) } } });
}));

assessmentAdminRouter.post('/:assessmentId/seb-config', requireCsrf, asyncHandler(async (request, response) => {
  const id = z.string().uuid().safeParse(request.params.assessmentId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_ASSESSMENT_ID', message: 'Assessment id is invalid.' } }); return; }
  const assessment = await prisma.assessment.findUnique({ where: { id: id.data }, select: { id: true, sebConfigStorageKey: true } });
  if (!assessment) { response.status(404).json({ error: { code: 'ASSESSMENT_NOT_FOUND', message: 'Assessment not found.' } }); return; }
  const supplied = request.get('x-original-file-name');
  let decoded = '';
  try { decoded = decodeURIComponent(supplied ?? ''); } catch { /* invalid name handled below */ }
  const originalName = basename(decoded.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255);
  if (extname(originalName).toLowerCase() !== '.seb') { response.status(415).json({ error: { code: 'INVALID_SEB_CONFIG', message: 'Upload a Safe Exam Browser .seb configuration file.' } }); return; }
  if (Number(request.get('content-length') || 0) > SEB_CONFIG_MAX_BYTES) { response.status(413).json({ error: { code: 'SEB_CONFIG_TOO_LARGE', message: 'SEB configuration files must be 5 MB or smaller.' } }); return; }
  await mkdir(courseMaterialDirectory, { recursive: true, mode: 0o700 });
  const storageKey = `${randomUUID()}.seb`;
  const filePath = localCourseMaterialPath(storageKey);
  let size = 0;
  const limiter = new Transform({ transform(chunk: Buffer, _encoding, callback) { size += chunk.length; callback(size > SEB_CONFIG_MAX_BYTES ? Object.assign(new Error('SEB config too large'), { code: 'LIMIT_FILE_SIZE' }) : null, chunk); } });
  try { await pipeline(request, limiter, createWriteStream(filePath, { flags: 'wx', mode: 0o600 })); }
  catch (error) { await unlink(filePath).catch(() => undefined); if (error && typeof error === 'object' && 'code' in error && error.code === 'LIMIT_FILE_SIZE') { response.status(413).json({ error: { code: 'SEB_CONFIG_TOO_LARGE', message: 'SEB configuration files must be 5 MB or smaller.' } }); return; } throw error; }
  if (!size) { await unlink(filePath).catch(() => undefined); response.status(400).json({ error: { code: 'EMPTY_SEB_CONFIG', message: 'The SEB configuration file is empty.' } }); return; }
  try {
    await storeCourseMaterial(storageKey, filePath, 'application/octet-stream');
    const updated = await prisma.assessment.update({ where: { id: assessment.id }, data: { sebConfigStorageKey: storageKey, sebConfigOriginalName: originalName, sebConfigSizeBytes: BigInt(size) }, select: sebFields });
    if (assessment.sebConfigStorageKey) await deleteCourseMaterial(assessment.sebConfigStorageKey).catch(() => undefined);
    response.json({ data: { settings: { ...updated, configAvailable: true } } });
  } catch (error) { await deleteCourseMaterial(storageKey).catch(() => undefined); await unlink(filePath).catch(() => undefined); throw error; }
}));

assessmentAdminRouter.delete('/:assessmentId/seb-config', requireCsrf, asyncHandler(async (request, response) => {
  const id = z.string().uuid().safeParse(request.params.assessmentId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_ASSESSMENT_ID', message: 'Assessment id is invalid.' } }); return; }
  const assessment = await prisma.assessment.findUnique({ where: { id: id.data }, select: { id: true, sebConfigStorageKey: true } });
  if (!assessment) { response.status(404).json({ error: { code: 'ASSESSMENT_NOT_FOUND', message: 'Assessment not found.' } }); return; }
  await prisma.assessment.update({ where: { id: assessment.id }, data: { sebRequired: false, sebConfigStorageKey: null, sebConfigOriginalName: null, sebConfigSizeBytes: null }, select: { id: true } });
  if (assessment.sebConfigStorageKey) await deleteCourseMaterial(assessment.sebConfigStorageKey);
  response.status(204).end();
}));

assessmentAdminRouter.get('/:assessmentId/seb-config', asyncHandler(async (request, response) => {
  const id = z.string().uuid().safeParse(request.params.assessmentId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_ASSESSMENT_ID', message: 'Assessment id is invalid.' } }); return; }
  const assessment = await prisma.assessment.findUnique({ where: { id: id.data }, select: { sebConfigStorageKey: true, sebConfigOriginalName: true, sebConfigSizeBytes: true } });
  if (!assessment?.sebConfigStorageKey || !assessment.sebConfigOriginalName || !assessment.sebConfigSizeBytes) { response.status(404).json({ error: { code: 'SEB_CONFIG_NOT_FOUND', message: 'No SEB configuration is uploaded.' } }); return; }
  response.setHeader('Content-Type', 'application/octet-stream'); response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(assessment.sebConfigOriginalName)}`); response.setHeader('Content-Length', assessment.sebConfigSizeBytes.toString()); response.setHeader('Cache-Control', 'private, no-store'); response.setHeader('X-Content-Type-Options', 'nosniff');
  const stream = objectStorageEnabled ? await getCourseMaterialStream(assessment.sebConfigStorageKey) : createReadStream(localCourseMaterialPath(assessment.sebConfigStorageKey)); stream.on('error', () => response.destroy()); stream.pipe(response);
}));

assessmentAdminRouter.patch('/:assessmentId/status', requireCsrf, asyncHandler(async (request, response) => {
  const parsed = z.object({ status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']) }).safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_STATUS', message: 'Choose a valid assessment status.' } }); return; }
  const id = z.string().uuid().safeParse(request.params.assessmentId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_ASSESSMENT_ID', message: 'Assessment id is invalid.' } }); return; }
  const assessment = await prisma.assessment.findUnique({ where: { id: id.data }, select: { id: true } });
  if (!assessment) { response.status(404).json({ error: { code: 'ASSESSMENT_NOT_FOUND', message: 'Assessment not found.' } }); return; }
  if (parsed.data.status === 'PUBLISHED' && await prisma.assessmentQuestion.count({ where: { assessmentId: assessment.id } }) === 0) { response.status(409).json({ error: { code: 'NO_QUESTIONS', message: 'Add at least one question before publishing.' } }); return; }
  const updated = await prisma.assessment.update({ where: { id: assessment.id }, data: { status: parsed.data.status }, select: { id: true, status: true, sebRequired: true, sebBrowserExamKeyCount: true, sebConfigOriginalName: true } });
  response.json({ data: { assessment: updated } });
}));
