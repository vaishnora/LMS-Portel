import { randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, stat, unlink } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { createNotification } from '../notifications/service.ts';
import { courseMaterialDirectory, deleteCourseMaterial, getCourseMaterialStream, localCourseMaterialPath, objectStorageEnabled, storeCourseMaterial } from '../courses/storage.ts';

export const certificateAdminRouter = Router();
certificateAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);
const PAGE_SIZE = 25;
const idSchema = z.string().uuid();
const TEMPLATE_MAX_BYTES = 10 * 1024 * 1024;
const templateTypes = { '.png': { mime: 'image/png', signature: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]) }, '.jpg': { mime: 'image/jpeg', signature: Buffer.from([0xff, 0xd8, 0xff]) }, '.jpeg': { mime: 'image/jpeg', signature: Buffer.from([0xff, 0xd8, 0xff]) } } as const;

async function streamTemplate(response: import('express').Response, template: { storageKey: string; mimeType: string; originalName: string; sizeBytes: bigint }) {
  response.setHeader('Content-Type', template.mimeType);
  response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(template.originalName)}`);
  response.setHeader('Content-Length', template.sizeBytes.toString());
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const stream = objectStorageEnabled ? await getCourseMaterialStream(template.storageKey) : createReadStream(localCourseMaterialPath(template.storageKey));
  stream.on('error', () => response.destroy());
  stream.pipe(response);
}

certificateAdminRouter.get('/courses/:courseId/template-file', asyncHandler(async (request, response) => {
  const courseId = idSchema.safeParse(request.params.courseId);
  if (!courseId.success) { response.status(400).json({ error: { code: 'INVALID_COURSE_ID', message: 'Course reference is invalid.' } }); return; }
  const template = await prisma.certificateTemplate.findUnique({ where: { courseId: courseId.data }, select: { storageKey: true, mimeType: true, originalName: true, sizeBytes: true } });
  if (!template) { response.status(404).json({ error: { code: 'CERTIFICATE_TEMPLATE_NOT_FOUND', message: 'Certificate design template could not be found.' } }); return; }
  await streamTemplate(response, template);
}));

certificateAdminRouter.post('/courses/:courseId/template', requireCsrf, asyncHandler(async (request, response) => {
  const courseId = idSchema.safeParse(request.params.courseId);
  if (!courseId.success) { response.status(400).json({ error: { code: 'INVALID_COURSE_ID', message: 'Course reference is invalid.' } }); return; }
  const headerName = request.get('x-original-file-name');
  if (!headerName || headerName.length > 1024) { response.status(400).json({ error: { code: 'INVALID_FILE_NAME', message: 'Choose a valid PNG or JPG certificate design.' } }); return; }
  let decodedName: string;
  try { decodedName = decodeURIComponent(headerName); } catch { response.status(400).json({ error: { code: 'INVALID_FILE_NAME', message: 'File name could not be read.' } }); return; }
  const originalName = basename(decodedName.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255);
  const extension = extname(originalName).toLowerCase() as keyof typeof templateTypes;
  const type = templateTypes[extension];
  const suppliedMime = request.get('x-file-mime');
  if (!type || (suppliedMime && suppliedMime !== 'application/octet-stream' && suppliedMime !== type.mime)) { response.status(415).json({ error: { code: 'UNSUPPORTED_TEMPLATE_TYPE', message: 'Upload a PNG or JPG certificate design.' } }); return; }
  if (Number(request.get('content-length') || 0) > TEMPLATE_MAX_BYTES) { response.status(413).json({ error: { code: 'TEMPLATE_TOO_LARGE', message: 'Certificate designs must be 10 MB or smaller.' } }); return; }
  if (!(await prisma.course.findUnique({ where: { id: courseId.data }, select: { id: true } }))) { response.status(404).json({ error: { code: 'COURSE_NOT_FOUND', message: 'Course could not be found.' } }); return; }
  await mkdir(courseMaterialDirectory, { recursive: true, mode: 0o700 });
  const storageKey = `${randomUUID()}${extension}`;
  const filePath = localCourseMaterialPath(storageKey);
  let size = 0;
  let signature = Buffer.alloc(0);
  const limiter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    size += chunk.length;
    if (size > TEMPLATE_MAX_BYTES) { callback(Object.assign(new Error('Template too large'), { code: 'LIMIT_FILE_SIZE' })); return; }
    if (signature.length < type.signature.length) signature = Buffer.concat([signature, chunk.subarray(0, type.signature.length - signature.length)]);
    callback(null, chunk);
  } });
  try { await pipeline(request, limiter, createWriteStream(filePath, { flags: 'wx', mode: 0o600 })); }
  catch (error) {
    await unlink(filePath).catch(() => undefined);
    if (error && typeof error === 'object' && 'code' in error && error.code === 'LIMIT_FILE_SIZE') { response.status(413).json({ error: { code: 'TEMPLATE_TOO_LARGE', message: 'Certificate designs must be 10 MB or smaller.' } }); return; }
    throw error;
  }
  if (!size || !signature.subarray(0, type.signature.length).equals(type.signature)) { await unlink(filePath).catch(() => undefined); response.status(415).json({ error: { code: 'INVALID_TEMPLATE_CONTENT', message: 'The uploaded image content does not match its file type.' } }); return; }
  try {
    await storeCourseMaterial(storageKey, filePath, type.mime);
    const actor = request.authContext!.userId;
    const saved = await prisma.$transaction(async (transaction) => {
      const previous = await transaction.certificateTemplate.findUnique({ where: { courseId: courseId.data }, select: { id: true, storageKey: true } });
      const template = await transaction.certificateTemplate.upsert({
        where: { courseId: courseId.data },
        create: { courseId: courseId.data, storageKey, originalName, mimeType: type.mime, sizeBytes: BigInt(size), uploadedByAdminId: actor },
        update: { storageKey, originalName, mimeType: type.mime, sizeBytes: BigInt(size), uploadedByAdminId: actor },
        select: { id: true, originalName: true, mimeType: true, sizeBytes: true, updatedAt: true },
      });
      await transaction.auditLog.create({ data: { actorUserId: actor, action: 'certificate.template_uploaded', targetType: 'Course', targetId: courseId.data, requestId: response.locals.requestId as string | undefined, details: { fileName: originalName, sizeBytes: size, replaced: Boolean(previous) } } });
      return { template, previous };
    }, { isolationLevel: 'Serializable' });
    if (saved.previous && saved.previous.storageKey !== storageKey) await deleteCourseMaterial(saved.previous.storageKey).catch(() => undefined);
    if (objectStorageEnabled) await unlink(filePath).catch(() => undefined);
    response.status(201).json({ data: { template: { ...saved.template, sizeBytes: saved.template.sizeBytes.toString() } } });
  } catch (error) { await deleteCourseMaterial(storageKey).catch(() => undefined); await unlink(filePath).catch(() => undefined); throw error; }
}));

certificateAdminRouter.delete('/courses/:courseId/template', requireCsrf, asyncHandler(async (request, response) => {
  const courseId = idSchema.safeParse(request.params.courseId);
  if (!courseId.success) { response.status(400).json({ error: { code: 'INVALID_COURSE_ID', message: 'Course reference is invalid.' } }); return; }
  const actor = request.authContext!.userId;
  const template = await prisma.$transaction(async (transaction) => {
    const current = await transaction.certificateTemplate.findUnique({ where: { courseId: courseId.data } });
    if (!current) return null;
    await transaction.certificateTemplate.delete({ where: { id: current.id } });
    await transaction.auditLog.create({ data: { actorUserId: actor, action: 'certificate.template_deleted', targetType: 'Course', targetId: courseId.data, requestId: response.locals.requestId as string | undefined, details: { fileName: current.originalName } } });
    return current;
  }, { isolationLevel: 'Serializable' });
  if (!template) { response.status(404).json({ error: { code: 'CERTIFICATE_TEMPLATE_NOT_FOUND', message: 'Certificate design template could not be found.' } }); return; }
  await deleteCourseMaterial(template.storageKey);
  response.status(204).end();
}));

certificateAdminRouter.get('/', asyncHandler(async (request, response) => {
  const parsed = z.object({ cursor: idSchema.optional() }).strict().safeParse(request.query);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Certificate page cursor is invalid.' } }); return; }
  const [assignments, total] = await Promise.all([
    prisma.courseAssignment.findMany({
      where: { course: { certificateEnabled: true } }, orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
      ...(parsed.data.cursor ? { cursor: { id: parsed.data.cursor }, skip: 1 } : {}), take: PAGE_SIZE + 1,
      select: {
        id: true, studentUserId: true, courseId: true,
        progress: { where: { completedAt: { not: null } }, select: { lessonId: true } },
        student: { select: { email: true, studentProfile: { select: { fullName: true } } } },
        course: { select: {
          id: true, title: true,
          modules: { select: { lessons: { where: { published: true }, select: { id: true } } } },
          assessments: { where: { status: 'PUBLISHED' }, select: { id: true } },
        } },
        certificate: { select: { id: true, certificateNumber: true, status: true, issuedAt: true, revokedAt: true } },
      },
    }),
    prisma.courseAssignment.count({ where: { course: { certificateEnabled: true } } }),
  ]);
  const page = assignments.slice(0, PAGE_SIZE);
  const attemptPairs = page.flatMap((assignment) => assignment.course.assessments.map((assessment) => ({ assignmentId: assignment.id, assessmentId: assessment.id })));
  const passedAttempts = attemptPairs.length ? await prisma.assessmentAttempt.findMany({ where: { studentUserId: { in: page.map((assignment) => assignment.studentUserId) }, assignmentId: { in: page.map((assignment) => assignment.id) }, assessmentId: { in: [...new Set(attemptPairs.map((item) => item.assessmentId))] }, passed: true, submittedAt: { not: null } }, select: { studentUserId: true, assignmentId: true, assessmentId: true } }) : [];
  const rows = page.map((assignment) => {
    const lessons = assignment.course.modules.flatMap((module) => module.lessons.map((lesson) => lesson.id));
    const completed = new Set(assignment.progress.map((item) => item.lessonId));
    const lessonsComplete = lessons.length > 0 && lessons.every((lessonId) => completed.has(lessonId));
    const assessmentsPassed = assignment.course.assessments.every((assessment) => passedAttempts.some((attempt) => attempt.assignmentId === assignment.id && attempt.studentUserId === assignment.studentUserId && attempt.assessmentId === assessment.id));
    return { id: assignment.id, student: assignment.student, course: { id: assignment.course.id, title: assignment.course.title }, lessonCount: lessons.length, completedLessons: completed.size, assessmentsRequired: assignment.course.assessments.length, assessmentsPassed, certificate: assignment.certificate, eligible: lessonsComplete && assessmentsPassed && !assignment.certificate };
  });
  response.json({ data: { rows, total, nextCursor: assignments.length > PAGE_SIZE ? page.at(-1)?.id ?? null : null } });
}));

certificateAdminRouter.post('/assignments/:assignmentId/issue', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.assignmentId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_ASSIGNMENT', message: 'Course assignment reference is invalid.' } }); return; }
  const actor = request.authContext!.userId;
  const result = await prisma.$transaction(async (transaction) => {
    const assignment = await transaction.courseAssignment.findUnique({ where: { id: id.data }, include: {
      student: { select: { id: true, email: true } },
      course: { select: {
        id: true, title: true, certificateEnabled: true,
        modules: { select: { lessons: { where: { published: true }, select: { id: true } } } },
        assessments: { where: { status: 'PUBLISHED' }, select: { id: true } },
      } },
      progress: { where: { completedAt: { not: null } }, select: { lessonId: true } }, certificate: { select: { id: true } },
    } });
    if (!assignment) return { error: 'missing' as const };
    if (!assignment.course.certificateEnabled) return { error: 'disabled' as const };
    if (assignment.certificate) return { error: 'issued' as const };
    const lessonIds = assignment.course.modules.flatMap((module) => module.lessons.map((lesson) => lesson.id));
    const completed = new Set(assignment.progress.map((item) => item.lessonId));
    if (!lessonIds.length || !lessonIds.every((lessonId) => completed.has(lessonId))) return { error: 'lessons' as const };
    if (assignment.course.assessments.length) {
      const passed = await transaction.assessmentAttempt.findMany({ where: { studentUserId: assignment.studentUserId, assignmentId: assignment.id, assessmentId: { in: assignment.course.assessments.map((item) => item.id) }, passed: true, submittedAt: { not: null } }, select: { assessmentId: true } });
      if (assignment.course.assessments.some((assessment) => !passed.some((attempt) => attempt.assessmentId === assessment.id))) return { error: 'assessments' as const };
    }
    const certificateNumber = `VAI-${new Date().getFullYear()}-${randomBytes(6).toString('hex').toUpperCase()}`;
    const certificate = await transaction.certificate.create({ data: { certificateNumber, assignmentId: assignment.id, studentUserId: assignment.studentUserId, courseId: assignment.courseId, issuedByAdminId: actor }, include: { student: { select: { studentProfile: { select: { fullName: true } } } }, course: { select: { title: true } } } });
    await transaction.auditLog.create({ data: { actorUserId: actor, action: 'certificate.issued', targetType: 'Certificate', targetId: certificate.id, requestId: response.locals.requestId as string | undefined, details: { certificateNumber, assignmentId: assignment.id } } });
    await createNotification(transaction, { userId: assignment.studentUserId, kind: 'CERTIFICATE_ISSUED', title: 'Certificate issued', body: `Your certificate for ${assignment.course.title} is ready to download.`, href: '#/student', dedupeKey: `certificate:${certificate.id}:student` });
    return { certificate };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) {
    const status = result.error === 'missing' ? 404 : result.error === 'issued' ? 409 : 422;
    const message = result.error === 'missing' ? 'Course assignment could not be found.' : result.error === 'disabled' ? 'Certificates are disabled for this course.' : result.error === 'issued' ? 'A certificate already exists for this course assignment.' : result.error === 'lessons' ? 'The student must complete every published lesson first.' : 'The student must pass every published course assessment first.';
    response.status(status).json({ error: { code: 'CERTIFICATE_NOT_ELIGIBLE', message } }); return;
  }
  response.status(201).json({ data: { certificate: result.certificate } });
}));

certificateAdminRouter.patch('/:certificateId/revoke', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.certificateId);
  const body = z.object({ reason: z.string().trim().min(10).max(500) }).strict().safeParse(request.body);
  if (!id.success || !body.success) { response.status(400).json({ error: { code: 'INVALID_REVOCATION', message: 'Enter a reason for revoking this certificate.' } }); return; }
  const actor = request.authContext!.userId;
  const certificate = await prisma.$transaction(async (transaction) => {
    const current = await transaction.certificate.findUnique({ where: { id: id.data }, select: { id: true, status: true } });
    if (!current) return { error: 'missing' as const };
    if (current.status === 'REVOKED') return { error: 'revoked' as const };
    const updated = await transaction.certificate.update({ where: { id: current.id }, data: { status: 'REVOKED', revokedAt: new Date(), revocationReason: body.data.reason } });
    await transaction.auditLog.create({ data: { actorUserId: actor, action: 'certificate.revoked', targetType: 'Certificate', targetId: updated.id, requestId: response.locals.requestId as string | undefined, details: { certificateNumber: updated.certificateNumber, reason: body.data.reason } } });
    return { certificate: updated };
  }, { isolationLevel: 'Serializable' });
  if ('error' in certificate) { const missing = certificate.error === 'missing'; response.status(missing ? 404 : 409).json({ error: { code: missing ? 'CERTIFICATE_NOT_FOUND' : 'CERTIFICATE_REVOKED', message: missing ? 'Certificate could not be found.' : 'Certificate has already been revoked.' } }); return; }
  response.json({ data: { certificate: certificate.certificate } });
}));
