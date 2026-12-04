import { randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream, createReadStream } from 'node:fs';
import { mkdir, unlink, stat, readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { extractPdfText, MAX_AI_PDF_BYTES, PdfTextLimitError } from './pdf-text.ts';
import { courseMaterialDirectory, deleteCourseMaterial, getCourseMaterialStream, localCourseMaterialPath, MAX_COURSE_FILE_BYTES, objectStorageEnabled, storeCourseMaterial } from './storage.ts';

export const courseAdminRouter = Router();
courseAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);

const listSchema = z.object({ q: z.string().trim().max(100).optional(), cursor: z.string().uuid().optional(), status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).optional() }).strict();
const createSchema = z.object({
  title: z.string().trim().min(3).max(180),
  description: z.string().trim().max(5000).optional(),
  monthlyFeeRupees: z.number().int().min(1).max(1000000),
  certificateEnabled: z.boolean().default(false),
}).strict();
const updateCourseSchema = z.object({ title: z.string().trim().min(3).max(180), description: z.string().trim().max(5000).nullable(), monthlyFeeRupees: z.number().int().min(1).max(1000000), certificateEnabled: z.boolean() }).strict();
const certificateEnabledSchema = z.object({ enabled: z.boolean() }).strict();
const moveSchema = z.object({ direction: z.enum(['UP', 'DOWN']) }).strict();
const PAGE_SIZE = 25;
const materialTypes: Record<string, { mime: string; kind: 'VIDEO' | 'AUDIO' | 'DOCUMENT' | 'IMAGE' }> = {
  '.pdf': { mime: 'application/pdf', kind: 'DOCUMENT' },
  '.mp4': { mime: 'video/mp4', kind: 'VIDEO' },
  '.webm': { mime: 'video/webm', kind: 'VIDEO' },
  '.mov': { mime: 'video/quicktime', kind: 'VIDEO' },
  '.mp3': { mime: 'audio/mpeg', kind: 'AUDIO' },
  '.png': { mime: 'image/png', kind: 'IMAGE' },
  '.jpg': { mime: 'image/jpeg', kind: 'IMAGE' },
  '.jpeg': { mime: 'image/jpeg', kind: 'IMAGE' },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'DOCUMENT' },
  '.pptx': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'DOCUMENT' },
};

function hasExpectedSignature(extension: string, bytes: Buffer): boolean {
  if (extension === '.pdf') return bytes.subarray(0, 5).toString() === '%PDF-';
  if (extension === '.png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (extension === '.jpg' || extension === '.jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (extension === '.mp4' || extension === '.mov') return bytes.subarray(4, 8).toString() === 'ftyp';
  if (extension === '.webm') return bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  if (extension === '.mp3') return bytes.subarray(0, 3).toString() === 'ID3' || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0);
  if (extension === '.docx' || extension === '.pptx') return bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  return false;
}

function safeCourse(course: { id: string; title: string; slug: string; description: string | null; status: 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'; certificateEnabled: boolean; feeMinor: bigint | null; currency: string; createdAt: Date; estimatedStudyDays: number | null; _count: { modules: number; assignments: number }; certificateTemplate?: { id: string; originalName: string; mimeType: string; sizeBytes: bigint; updatedAt: Date } | null }) {
  const { estimatedStudyDays: _estimatedStudyDays, feeMinor, certificateTemplate, ...publicCourse } = course;
  return { ...publicCourse, monthlyFeeMinor: feeMinor?.toString() ?? null, certificateTemplate: certificateTemplate ? { ...certificateTemplate, sizeBytes: certificateTemplate.sizeBytes.toString() } : null };
}

courseAdminRouter.get('/', asyncHandler(async (request, response) => {
  const parsed = listSchema.safeParse(request.query);
  if (!parsed.success) {
    response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Search or page cursor is invalid.' } });
    return;
  }
  const { q, cursor, status } = parsed.data;
  const where = { ...(q ? { title: { contains: q, mode: 'insensitive' as const } } : {}), ...(status ? { status } : {}) };
  const [rows, total] = await Promise.all([
    prisma.course.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: PAGE_SIZE + 1, include: { _count: { select: { modules: true, assignments: true } }, certificateTemplate: { select: { id: true, originalName: true, mimeType: true, sizeBytes: true, updatedAt: true } } } }),
    prisma.course.count({ where }),
  ]);
  const hasMore = rows.length > PAGE_SIZE;
  const courses = rows.slice(0, PAGE_SIZE);
  response.json({ data: { courses: courses.map(safeCourse), total, nextCursor: hasMore ? courses[courses.length - 1]?.id ?? null : null } });
}));

const idSchema = z.string().uuid();
const moduleSchema = z.object({ title: z.string().trim().min(2).max(180) }).strict();
const lessonSchema = z.object({ title: z.string().trim().min(2).max(180), contentText: z.string().trim().min(1).max(50000) }).strict();
const updateLessonSchema = lessonSchema;
const publishedSchema = z.object({ published: z.boolean() }).strict();
const statusSchema = z.object({ status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']) }).strict();

courseAdminRouter.get('/:courseId', asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.courseId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_COURSE_ID', message: 'Course reference is invalid.' } }); return; }
  const course = await prisma.course.findUnique({ where: { id: id.data }, include: { _count: { select: { modules: true, assignments: true } }, modules: { orderBy: { position: 'asc' }, include: { lessons: { orderBy: { position: 'asc' }, select: { id: true, title: true, contentText: true, position: true, published: true, createdAt: true, materials: { select: { id: true, title: true, originalName: true, mimeType: true, createdAt: true }, orderBy: { createdAt: 'asc' } } } } } } } });
  if (!course) { response.status(404).json({ error: { code: 'COURSE_NOT_FOUND', message: 'Course could not be found.' } }); return; }
  response.json({ data: { course: safeCourse(course) } });
}));

courseAdminRouter.patch('/:courseId', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.courseId);
  const parsed = updateCourseSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_COURSE', message: 'Enter a valid course title and description.' } }); return; }
  const actor = request.authContext!;
  const course = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.course.findUnique({ where: { id: id.data }, select: { id: true } });
    if (!existing) return null;
    const updated = await transaction.course.update({ where: { id: id.data }, data: { title: parsed.data.title, description: parsed.data.description?.trim() || null, feeMinor: BigInt(parsed.data.monthlyFeeRupees * 100), currency: 'INR', certificateEnabled: parsed.data.certificateEnabled }, include: { _count: { select: { modules: true, assignments: true } } } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.updated', targetType: 'Course', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { title: updated.title } } });
    return updated;
  }, { isolationLevel: 'Serializable' });
  if (!course) { response.status(404).json({ error: { code: 'COURSE_NOT_FOUND', message: 'Course could not be found.' } }); return; }
  response.json({ data: { course: safeCourse(course) } });
}));

courseAdminRouter.patch('/:courseId/certificate', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.courseId);
  const parsed = certificateEnabledSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_CERTIFICATE_SETTING', message: 'Certificate setting is invalid.' } }); return; }
  const actor = request.authContext!;
  const course = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.course.findUnique({ where: { id: id.data }, select: { id: true, title: true } });
    if (!existing) return null;
    const updated = await transaction.course.update({ where: { id: id.data }, data: { certificateEnabled: parsed.data.enabled }, select: { id: true, certificateEnabled: true } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: parsed.data.enabled ? 'course.certificates_enabled' : 'course.certificates_disabled', targetType: 'Course', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { title: existing.title, enabled: parsed.data.enabled } } });
    return updated;
  }, { isolationLevel: 'Serializable' });
  if (!course) { response.status(404).json({ error: { code: 'COURSE_NOT_FOUND', message: 'Course could not be found.' } }); return; }
  response.json({ data: { course } });
}));

courseAdminRouter.delete('/:courseId', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.courseId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_COURSE_ID', message: 'Course reference is invalid.' } }); return; }
  const actor = request.authContext!;
  const result = await prisma.$transaction(async (transaction) => {
    const course = await transaction.course.findUnique({ where: { id: id.data }, select: { id: true, title: true, _count: { select: { assignments: true } } } });
    if (!course) return { error: 'not_found' as const };
    if (course._count.assignments > 0) return { error: 'has_history' as const };
    const modules = await transaction.courseModule.findMany({ where: { courseId: id.data }, select: { id: true } });
    const moduleIds = modules.map((item) => item.id);
    const lessons = await transaction.lesson.findMany({ where: { moduleId: { in: moduleIds } }, select: { id: true } });
    const lessonIds = lessons.map((item) => item.id);
    const materials = await transaction.learningMaterial.findMany({ where: { lessonId: { in: lessonIds } }, select: { id: true, storageKey: true } });
    await transaction.learningMaterial.deleteMany({ where: { lessonId: { in: lessonIds } } });
    await transaction.lesson.deleteMany({ where: { id: { in: lessonIds } } });
    await transaction.courseModule.deleteMany({ where: { id: { in: moduleIds } } });
    const plans = await transaction.paymentPlan.findMany({ where: { courseId: id.data }, select: { id: true } });
    const planIds = plans.map((item) => item.id);
    await transaction.installment.deleteMany({ where: { paymentPlanId: { in: planIds } } });
    await transaction.paymentPlan.deleteMany({ where: { id: { in: planIds } } });
    await transaction.course.delete({ where: { id: id.data } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.deleted', targetType: 'Course', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { title: course.title } } });
    return { materials };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) {
    const isMissing = result.error === 'not_found';
    response.status(isMissing ? 404 : 409).json({ error: { code: isMissing ? 'COURSE_NOT_FOUND' : 'COURSE_HAS_ACCESS_HISTORY', message: isMissing ? 'Course could not be found.' : 'This course has student access history. Archive it to preserve student, payment and learning records.' } }); return;
  }
  await Promise.all(result.materials.map((material) => deleteCourseMaterial(material.storageKey).catch(() => undefined)));
  response.status(204).end();
}));

courseAdminRouter.post('/:courseId/modules', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.courseId);
  const parsed = moduleSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_MODULE', message: 'Enter a valid module title.' } }); return; }
  const actor = request.authContext!;
  const result = await prisma.$transaction(async (transaction) => {
    const course = await transaction.course.findUnique({ where: { id: id.data }, select: { id: true, status: true } });
    if (!course) return { error: 'not_found' as const };
    if (course.status === 'ARCHIVED') return { error: 'archived' as const };
    const last = await transaction.courseModule.aggregate({ where: { courseId: id.data }, _max: { position: true } });
    const module = await transaction.courseModule.create({ data: { courseId: id.data, title: parsed.data.title, position: (last._max.position ?? 0) + 1 } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.module_created', targetType: 'CourseModule', targetId: module.id, requestId: response.locals.requestId as string | undefined, details: { courseId: id.data, title: module.title } } });
    return { module };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) { response.status(result.error === 'not_found' ? 404 : 409).json({ error: { code: result.error === 'not_found' ? 'COURSE_NOT_FOUND' : 'COURSE_ARCHIVED', message: result.error === 'not_found' ? 'Course could not be found.' : 'Restore this course to draft before editing content.' } }); return; }
  response.status(201).json({ data: { module: result.module } });
}));

courseAdminRouter.patch('/:courseId/modules/:moduleId', requireCsrf, asyncHandler(async (request, response) => {
  const courseId = idSchema.safeParse(request.params.courseId); const moduleId = idSchema.safeParse(request.params.moduleId); const parsed = moduleSchema.safeParse(request.body);
  if (!courseId.success || !moduleId.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_MODULE', message: 'Enter a valid module title.' } }); return; }
  const actor = request.authContext!;
  const module = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.courseModule.findFirst({ where: { id: moduleId.data, courseId: courseId.data, course: { status: { not: 'ARCHIVED' } } }, select: { id: true } });
    if (!existing) return null;
    const updated = await transaction.courseModule.update({ where: { id: existing.id }, data: { title: parsed.data.title } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.module_updated', targetType: 'CourseModule', targetId: updated.id, requestId: response.locals.requestId as string | undefined, details: { courseId: courseId.data, title: updated.title } } });
    return updated;
  }, { isolationLevel: 'Serializable' });
  if (!module) { response.status(404).json({ error: { code: 'MODULE_NOT_FOUND', message: 'Module could not be found in this editable course.' } }); return; }
  response.json({ data: { module } });
}));

courseAdminRouter.delete('/:courseId/modules/:moduleId', requireCsrf, asyncHandler(async (request, response) => {
  const courseId = idSchema.safeParse(request.params.courseId); const moduleId = idSchema.safeParse(request.params.moduleId);
  if (!courseId.success || !moduleId.success) { response.status(400).json({ error: { code: 'INVALID_MODULE', message: 'Module reference is invalid.' } }); return; }
  const actor = request.authContext!;
  const result = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.courseModule.findFirst({ where: { id: moduleId.data, courseId: courseId.data }, select: { id: true, title: true, course: { select: { status: true } } } });
    if (!existing) return { error: 'not_found' as const };
    const lessons = await transaction.lesson.findMany({ where: { moduleId: moduleId.data }, select: { id: true } });
    const lessonIds = lessons.map((item) => item.id);
    if (await transaction.lessonProgress.count({ where: { lessonId: { in: lessonIds } } })) return { error: 'has_progress' as const };
    const materials = await transaction.learningMaterial.findMany({ where: { lessonId: { in: lessonIds } }, select: { storageKey: true } });
    await transaction.learningMaterial.deleteMany({ where: { lessonId: { in: lessonIds } } });
    await transaction.lesson.deleteMany({ where: { id: { in: lessonIds } } });
    await transaction.courseModule.delete({ where: { id: moduleId.data } });
    if (existing.course.status === 'PUBLISHED' && await transaction.lesson.count({ where: { published: true, module: { courseId: courseId.data } } }) === 0) await transaction.course.update({ where: { id: courseId.data }, data: { status: 'DRAFT', archivedAt: null } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.module_deleted', targetType: 'CourseModule', targetId: moduleId.data, requestId: response.locals.requestId as string | undefined, details: { courseId: courseId.data, title: existing.title } } });
    return { materials };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) { response.status(result.error === 'not_found' ? 404 : 409).json({ error: { code: result.error === 'not_found' ? 'MODULE_NOT_FOUND' : 'MODULE_HAS_PROGRESS', message: result.error === 'not_found' ? 'Module could not be found.' : 'This module has student learning progress and cannot be deleted. Archive the course to keep its history.' } }); return; }
  await Promise.all(result.materials.map((material) => deleteCourseMaterial(material.storageKey).catch(() => undefined)));
  response.status(204).end();
}));

courseAdminRouter.patch('/:courseId/modules/:moduleId/move', requireCsrf, asyncHandler(async (request, response) => {
  const courseId = idSchema.safeParse(request.params.courseId); const moduleId = idSchema.safeParse(request.params.moduleId); const parsed = moveSchema.safeParse(request.body);
  if (!courseId.success || !moduleId.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_MOVE', message: 'Choose a valid module position.' } }); return; }
  const actor = request.authContext!;
  const result = await prisma.$transaction(async (transaction) => {
    const course = await transaction.course.findUnique({ where: { id: courseId.data }, select: { status: true } });
    if (!course) return 'missing' as const;
    if (course.status === 'ARCHIVED') return 'archived' as const;
    const siblings = await transaction.courseModule.findMany({ where: { courseId: courseId.data }, orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { id: true, position: true } });
    const index = siblings.findIndex((item) => item.id === moduleId.data); const neighbor = siblings[index + (parsed.data.direction === 'UP' ? -1 : 1)];
    if (index < 0) return 'missing' as const;
    if (!neighbor) return 'boundary' as const;
    const current = siblings[index]!; const temp = Math.max(...siblings.map((item) => item.position), 0) + 1;
    await transaction.courseModule.update({ where: { id: current.id }, data: { position: temp } });
    await transaction.courseModule.update({ where: { id: neighbor.id }, data: { position: current.position } });
    await transaction.courseModule.update({ where: { id: current.id }, data: { position: neighbor.position } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.module_reordered', targetType: 'CourseModule', targetId: current.id, requestId: response.locals.requestId as string | undefined, details: { courseId: courseId.data, direction: parsed.data.direction } } });
    return 'ok' as const;
  }, { isolationLevel: 'Serializable' });
  if (result !== 'ok') { const code = result === 'missing' ? 404 : result === 'archived' ? 409 : 400; response.status(code).json({ error: { code: result === 'missing' ? 'MODULE_NOT_FOUND' : result === 'archived' ? 'COURSE_ARCHIVED' : 'MOVE_BOUNDARY', message: result === 'boundary' ? 'This module is already at that end of the outline.' : result === 'archived' ? 'Restore this course to draft before editing content.' : 'Module could not be found.' } }); return; }
  response.json({ data: { moved: true } });
}));

courseAdminRouter.post('/:courseId/modules/:moduleId/lessons', requireCsrf, asyncHandler(async (request, response) => {
  const courseId = idSchema.safeParse(request.params.courseId);
  const moduleId = idSchema.safeParse(request.params.moduleId);
  const parsed = lessonSchema.safeParse(request.body);
  if (!courseId.success || !moduleId.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_LESSON', message: 'Enter a lesson title and text content.' } }); return; }
  const actor = request.authContext!;
  const result = await prisma.$transaction(async (transaction) => {
    const module = await transaction.courseModule.findFirst({ where: { id: moduleId.data, courseId: courseId.data }, select: { id: true, course: { select: { status: true } } } });
    if (!module) return { error: 'not_found' as const };
    if (module.course.status === 'ARCHIVED') return { error: 'archived' as const };
    const last = await transaction.lesson.aggregate({ where: { moduleId: moduleId.data }, _max: { position: true } });
    const lesson = await transaction.lesson.create({ data: { moduleId: moduleId.data, title: parsed.data.title, contentText: parsed.data.contentText, position: (last._max.position ?? 0) + 1 } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.lesson_created', targetType: 'Lesson', targetId: lesson.id, requestId: response.locals.requestId as string | undefined, details: { courseId: courseId.data, moduleId: moduleId.data, title: lesson.title } } });
    return { lesson };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) { response.status(result.error === 'not_found' ? 404 : 409).json({ error: { code: result.error === 'not_found' ? 'MODULE_NOT_FOUND' : 'COURSE_ARCHIVED', message: result.error === 'not_found' ? 'Module could not be found in this course.' : 'Restore this course to draft before editing content.' } }); return; }
  response.status(201).json({ data: { lesson: result.lesson } });
}));

courseAdminRouter.patch('/lessons/:lessonId', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.lessonId); const parsed = updateLessonSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_LESSON', message: 'Enter a valid lesson title and content.' } }); return; }
  const actor = request.authContext!;
  const lesson = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.lesson.findFirst({ where: { id: id.data, module: { course: { status: { not: 'ARCHIVED' } } } }, select: { id: true, module: { select: { courseId: true } } } });
    if (!existing) return null;
    const updated = await transaction.lesson.update({ where: { id: id.data }, data: { title: parsed.data.title, contentText: parsed.data.contentText } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.lesson_updated', targetType: 'Lesson', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { courseId: existing.module.courseId, title: updated.title } } });
    return updated;
  }, { isolationLevel: 'Serializable' });
  if (!lesson) { response.status(404).json({ error: { code: 'LESSON_NOT_FOUND', message: 'Lesson could not be found in an editable course.' } }); return; }
  response.json({ data: { lesson } });
}));

courseAdminRouter.patch('/lessons/:lessonId/move', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.lessonId); const parsed = moveSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_MOVE', message: 'Choose a valid lesson position.' } }); return; }
  const actor = request.authContext!;
  const result = await prisma.$transaction(async (transaction) => {
    const lesson = await transaction.lesson.findUnique({ where: { id: id.data }, select: { moduleId: true, module: { select: { courseId: true, course: { select: { status: true } } } } } });
    if (!lesson) return 'missing' as const;
    if (lesson.module.course.status === 'ARCHIVED') return 'archived' as const;
    const siblings = await transaction.lesson.findMany({ where: { moduleId: lesson.moduleId }, orderBy: [{ position: 'asc' }, { id: 'asc' }], select: { id: true, position: true } });
    const index = siblings.findIndex((item) => item.id === id.data); const neighbor = siblings[index + (parsed.data.direction === 'UP' ? -1 : 1)];
    if (!neighbor) return 'boundary' as const;
    const current = siblings[index]!; const temp = Math.max(...siblings.map((item) => item.position), 0) + 1;
    await transaction.lesson.update({ where: { id: current.id }, data: { position: temp } });
    await transaction.lesson.update({ where: { id: neighbor.id }, data: { position: current.position } });
    await transaction.lesson.update({ where: { id: current.id }, data: { position: neighbor.position } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.lesson_reordered', targetType: 'Lesson', targetId: current.id, requestId: response.locals.requestId as string | undefined, details: { courseId: lesson.module.courseId, moduleId: lesson.moduleId, direction: parsed.data.direction } } });
    return 'ok' as const;
  }, { isolationLevel: 'Serializable' });
  if (result !== 'ok') { const code = result === 'missing' ? 404 : result === 'archived' ? 409 : 400; response.status(code).json({ error: { code: result === 'missing' ? 'LESSON_NOT_FOUND' : result === 'archived' ? 'COURSE_ARCHIVED' : 'MOVE_BOUNDARY', message: result === 'boundary' ? 'This lesson is already at that end of the module.' : result === 'archived' ? 'Restore this course to draft before editing content.' : 'Lesson could not be found.' } }); return; }
  response.json({ data: { moved: true } });
}));

courseAdminRouter.delete('/lessons/:lessonId', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.lessonId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_LESSON', message: 'Lesson reference is invalid.' } }); return; }
  const actor = request.authContext!;
  const result = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.lesson.findUnique({ where: { id: id.data }, select: { id: true, title: true, published: true, module: { select: { id: true, courseId: true, course: { select: { status: true } } } } } });
    if (!existing) return { error: 'not_found' as const };
    if (await transaction.lessonProgress.count({ where: { lessonId: id.data } })) return { error: 'has_progress' as const };
    const materials = await transaction.learningMaterial.findMany({ where: { lessonId: id.data }, select: { storageKey: true } });
    await transaction.learningMaterial.deleteMany({ where: { lessonId: id.data } });
    await transaction.lesson.delete({ where: { id: id.data } });
    if (existing.published && existing.module.course.status === 'PUBLISHED' && await transaction.lesson.count({ where: { published: true, module: { courseId: existing.module.courseId } } }) === 0) await transaction.course.update({ where: { id: existing.module.courseId }, data: { status: 'DRAFT', archivedAt: null } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.lesson_deleted', targetType: 'Lesson', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { courseId: existing.module.courseId, moduleId: existing.module.id, title: existing.title } } });
    return { materials };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) { response.status(result.error === 'not_found' ? 404 : 409).json({ error: { code: result.error === 'not_found' ? 'LESSON_NOT_FOUND' : 'LESSON_HAS_PROGRESS', message: result.error === 'not_found' ? 'Lesson could not be found.' : 'Students have learning progress on this lesson. Keep it to preserve their records.' } }); return; }
  await Promise.all(result.materials.map((material) => deleteCourseMaterial(material.storageKey).catch(() => undefined)));
  response.status(204).end();
}));

courseAdminRouter.patch('/:courseId/status', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.courseId);
  const parsed = statusSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_COURSE_STATUS', message: 'Course status is invalid.' } }); return; }
  const actor = request.authContext!;
  const result = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.course.findUnique({ where: { id: id.data }, select: { id: true, status: true, feeMinor: true } });
    if (!existing) return { error: 'not_found' as const };
    if (parsed.data.status === 'PUBLISHED') {
      if (existing.feeMinor === null || existing.feeMinor < 100n) return { error: 'price_required' as const };
      const publishedLessons = await transaction.lesson.count({ where: { published: true, module: { courseId: id.data } } });
      if (publishedLessons === 0) return { error: 'no_lessons' as const };
    }
    const course = await transaction.course.update({ where: { id: id.data }, data: { status: parsed.data.status, archivedAt: parsed.data.status === 'ARCHIVED' ? new Date() : null }, include: { _count: { select: { modules: true, assignments: true } } } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: `course.status_${parsed.data.status.toLowerCase()}`, targetType: 'Course', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { previousStatus: existing.status, status: parsed.data.status } } });
    return { course };
  }, { isolationLevel: 'Serializable' });
  if (!('course' in result) || !result.course) {
    if (result.error === 'not_found') { response.status(404).json({ error: { code: 'COURSE_NOT_FOUND', message: 'Course could not be found.' } }); return; }
    if (result.error === 'price_required') { response.status(409).json({ error: { code: 'COURSE_PRICE_REQUIRED', message: 'Set a monthly price before publishing this course.' } }); return; }
    response.status(409).json({ error: { code: 'COURSE_CONTENT_REQUIRED', message: 'Add and publish at least one lesson before publishing this course.' } }); return;
  }
  response.json({ data: { course: safeCourse(result.course) } });
}));

courseAdminRouter.patch('/lessons/:lessonId/published', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.lessonId);
  const parsed = publishedSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_LESSON_STATUS', message: 'Lesson status is invalid.' } }); return; }
  const actor = request.authContext!;
  const result = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.lesson.findUnique({ where: { id: id.data }, select: { id: true, published: true, moduleId: true, module: { select: { courseId: true, course: { select: { status: true } } } } } });
    if (!existing) return { error: 'not_found' as const };
    if (existing.module.course.status === 'ARCHIVED') return { error: 'archived' as const };
    if (!parsed.data.published && existing.module.course.status === 'PUBLISHED') {
      const remaining = await transaction.lesson.count({ where: { id: { not: id.data }, published: true, module: { courseId: existing.module.courseId } } });
      if (remaining === 0) return { error: 'course_needs_lesson' as const };
    }
    const lesson = await transaction.lesson.update({ where: { id: id.data }, data: { published: parsed.data.published } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: parsed.data.published ? 'course.lesson_published' : 'course.lesson_unpublished', targetType: 'Lesson', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { courseId: existing.module.courseId, published: lesson.published } } });
    return { lesson };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) {
    const messages = { not_found: ['LESSON_NOT_FOUND', 'Lesson could not be found.'], archived: ['COURSE_ARCHIVED', 'Restore this course to draft before editing content.'], course_needs_lesson: ['COURSE_NEEDS_PUBLISHED_LESSON', 'Keep at least one published lesson or move the course to draft first.'] } as const;
    const [code, message] = messages[result.error as keyof typeof messages];
    response.status(result.error === 'not_found' ? 404 : 409).json({ error: { code, message } }); return;
  }
  response.json({ data: { lesson: result.lesson } });
}));

courseAdminRouter.post('/:courseId/modules/:moduleId/lessons/:lessonId/materials', requireCsrf, asyncHandler(async (request, response) => {
  const courseId = idSchema.safeParse(request.params.courseId);
  const moduleId = idSchema.safeParse(request.params.moduleId);
  const lessonId = idSchema.safeParse(request.params.lessonId);
  if (!courseId.success || !moduleId.success || !lessonId.success) { response.status(400).json({ error: { code: 'INVALID_LESSON', message: 'Lesson reference is invalid.' } }); return; }
  const headerName = request.get('x-original-file-name');
  if (!headerName || headerName.length > 1024) { response.status(400).json({ error: { code: 'INVALID_FILE_NAME', message: 'Choose a valid file name.' } }); return; }
  let decodedName: string;
  try { decodedName = decodeURIComponent(headerName); } catch { response.status(400).json({ error: { code: 'INVALID_FILE_NAME', message: 'File name could not be read.' } }); return; }
  const originalName = basename(decodedName.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 255);
  const extension = extname(originalName).toLowerCase();
  const type = materialTypes[extension];
  if (!type) { response.status(415).json({ error: { code: 'UNSUPPORTED_FILE_TYPE', message: 'Upload a PDF, MP4, WebM, MOV, MP3, PNG, JPG, DOCX, or PPTX file.' } }); return; }
  const suppliedMime = request.get('x-file-mime');
  if (suppliedMime && suppliedMime !== 'application/octet-stream' && suppliedMime !== type.mime) { response.status(415).json({ error: { code: 'FILE_TYPE_MISMATCH', message: 'File extension and file type do not match.' } }); return; }
  const declaredSize = Number(request.get('content-length') || 0);
  if (declaredSize > MAX_COURSE_FILE_BYTES) { response.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: 'Each course file must be 250 MB or smaller.' } }); return; }
  if (extension === '.pdf' && declaredSize > MAX_AI_PDF_BYTES) { response.status(413).json({ error: { code: 'PDF_TOO_LARGE_FOR_AI', message: 'PDF files used by the AI Tutor must be 30 MB or smaller.' } }); return; }
  const lesson = await prisma.lesson.findFirst({ where: { id: lessonId.data, moduleId: moduleId.data, module: { courseId: courseId.data, course: { status: { not: 'ARCHIVED' } } } }, select: { id: true } });
  if (!lesson) { response.status(404).json({ error: { code: 'LESSON_NOT_FOUND', message: 'Lesson could not be found in this active course.' } }); return; }
  await mkdir(courseMaterialDirectory, { recursive: true, mode: 0o700 });
  const storageKey = `${randomUUID()}${extension}`;
  const filePath = localCourseMaterialPath(storageKey);
  let size = 0;
  let signature = Buffer.alloc(0);
  const limiter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
    size += chunk.length;
    if (size > MAX_COURSE_FILE_BYTES) { callback(Object.assign(new Error('File too large'), { code: 'LIMIT_FILE_SIZE' })); return; }
    if (signature.length < 16) signature = Buffer.concat([signature, chunk.subarray(0, 16 - signature.length)]);
    callback(null, chunk);
  } });
  try { await pipeline(request, limiter, createWriteStream(filePath, { flags: 'wx', mode: 0o600 })); }
  catch (error) {
    await unlink(filePath).catch(() => undefined);
    if (error && typeof error === 'object' && 'code' in error && error.code === 'LIMIT_FILE_SIZE') { response.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: 'Each course file must be 250 MB or smaller.' } }); return; }
    throw error;
  }
  if (size === 0 || !hasExpectedSignature(extension, signature)) {
    await unlink(filePath).catch(() => undefined);
    response.status(415).json({ error: { code: 'INVALID_FILE_CONTENT', message: 'The file content does not match its file type.' } }); return;
  }
  if (extension === '.pdf' && size > MAX_AI_PDF_BYTES) {
    await unlink(filePath).catch(() => undefined);
    response.status(413).json({ error: { code: 'PDF_TOO_LARGE_FOR_AI', message: 'PDF files used by the AI Tutor must be 30 MB or smaller.' } }); return;
  }
  let aiContentText: string | null = null;
  if (extension === '.pdf') {
    try {
      aiContentText = (await extractPdfText(await readFile(filePath))).slice(0, 120_000) || null;
    } catch (error) {
      await unlink(filePath).catch(() => undefined);
      if (error instanceof PdfTextLimitError) { response.status(413).json({ error: { code: 'PDF_TEXT_LIMIT_EXCEEDED', message: error.message } }); return; }
      response.status(422).json({ error: { code: 'PDF_TEXT_EXTRACTION_FAILED', message: 'This PDF could not be read. Upload an unlocked, valid PDF and try again.' } }); return;
    }
  }
  const actor = request.authContext!;
  try {
    await storeCourseMaterial(storageKey, filePath, type.mime);
    const result = await prisma.$transaction(async (transaction) => {
      const replaced = type.kind === 'VIDEO' || type.kind === 'IMAGE' ? await transaction.learningMaterial.findMany({ where: { lessonId: lesson.id, kind: type.kind }, select: { id: true, storageKey: true } }) : [];
      if (replaced.length) await transaction.learningMaterial.deleteMany({ where: { id: { in: replaced.map((item) => item.id) } } });
      const created = await transaction.learningMaterial.create({ data: { lessonId: lesson.id, title: originalName, kind: type.kind, storageKey, originalName, mimeType: type.mime, sizeBytes: BigInt(size), aiContentText } });
      await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'course.material_uploaded', targetType: 'LearningMaterial', targetId: created.id, requestId: response.locals.requestId as string | undefined, details: { lessonId: lesson.id, fileName: originalName, sizeBytes: size, replacedMaterialCount: replaced.length, aiTextExtracted: Boolean(aiContentText), aiTextChars: aiContentText?.length ?? 0 } } });
      return { material: created, replaced };
    }, { isolationLevel: 'Serializable' });
    await Promise.all(result.replaced.map((old) => deleteCourseMaterial(old.storageKey).catch(() => undefined)));
    if (objectStorageEnabled) await unlink(filePath).catch(() => undefined);
    response.status(201).json({ data: { material: { id: result.material.id, title: result.material.title, originalName: result.material.originalName, mimeType: result.material.mimeType, sizeBytes: result.material.sizeBytes.toString(), createdAt: result.material.createdAt } } });
  } catch (error) { await deleteCourseMaterial(storageKey).catch(() => undefined); await unlink(filePath).catch(() => undefined); throw error; }
}));

export const courseMaterialRouter = Router();
courseMaterialRouter.use(authenticateSession, requireAccountAccess, requirePasswordChangeComplete);
courseMaterialRouter.get('/:materialId/download', asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.materialId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_MATERIAL_ID', message: 'File reference is invalid.' } }); return; }
  const material = await prisma.learningMaterial.findUnique({ where: { id: id.data }, include: { lesson: { include: { module: { include: { course: true } } } } } });
  if (!material) { response.status(404).json({ error: { code: 'MATERIAL_NOT_FOUND', message: 'Course file could not be found.' } }); return; }
  const actor = request.authContext!;
  const course = material.lesson.module.course;
  if (actor.role === 'STUDENT') {
    if (course.status !== 'PUBLISHED' || !material.lesson.published) { response.status(404).json({ error: { code: 'MATERIAL_NOT_FOUND', message: 'Course file could not be found.' } }); return; }
    const now = new Date();
    const access = await prisma.courseAssignment.findFirst({ where: { studentUserId: actor.userId, courseId: course.id, accessStatus: 'ACTIVE', startDate: { lte: now }, expiresAt: { gt: now } }, select: { id: true } });
    if (!access) { response.status(403).json({ error: { code: 'COURSE_ACCESS_REQUIRED', message: 'An active course assignment is required to access this file.' } }); return; }
  }
  let filePath: string | null = null;
  let size = Number(material.sizeBytes);
  if (!Number.isSafeInteger(size) || size < 0) { response.status(404).json({ error: { code: 'MATERIAL_FILE_MISSING', message: 'The stored file is not available.' } }); return; }
  if (!objectStorageEnabled) {
    try {
      filePath = localCourseMaterialPath(material.storageKey);
      size = (await stat(filePath)).size;
    } catch { response.status(404).json({ error: { code: 'MATERIAL_FILE_MISSING', message: 'The stored file is not available.' } }); return; }
  }
  let start = 0;
  let end = size - 1;
  let statusCode = 200;
  const rangeHeader = request.get('range');
  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match || size === 0) { response.setHeader('Content-Range', `bytes */${size}`); response.status(416).end(); return; }
    if (match[1] === '') {
      const suffixLength = Number(match[2]);
      if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) { response.setHeader('Content-Range', `bytes */${size}`); response.status(416).end(); return; }
      start = Math.max(size - suffixLength, 0);
    } else {
      start = Number(match[1]);
      end = match[2] === '' ? size - 1 : Number(match[2]);
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) { response.setHeader('Content-Range', `bytes */${size}`); response.status(416).end(); return; }
    end = Math.min(end, size - 1);
    statusCode = 206;
  }
  const inline = material.mimeType.startsWith('video/') || material.mimeType.startsWith('audio/') || material.mimeType.startsWith('image/') || material.mimeType === 'application/pdf';
  response.status(statusCode);
  response.setHeader('Content-Type', material.mimeType);
  response.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(material.originalName)}`);
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Content-Length', String(end - start + 1));
  if (statusCode === 206) response.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  let file: Readable;
  if (objectStorageEnabled) {
    try { file = await getCourseMaterialStream(material.storageKey, statusCode === 206 ? { start, end } : undefined); }
    catch (error) {
      const details = error && typeof error === 'object' ? error as { name?: string; $metadata?: { httpStatusCode?: number } } : {};
      if (details.name === 'NoSuchKey' || details.$metadata?.httpStatusCode === 404) { response.status(404).json({ error: { code: 'MATERIAL_FILE_MISSING', message: 'The stored file is not available.' } }); return; }
      if (details.$metadata?.httpStatusCode === 416) { response.setHeader('Content-Range', `bytes */${size}`); response.status(416).end(); return; }
      throw error;
    }
  } else {
    file = createReadStream(filePath!, { start, end });
  }
  file.on('error', () => response.destroy());
  file.pipe(response);
}));

courseAdminRouter.post('/', requireCsrf, asyncHandler(async (request, response) => {
  const parsed = createSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: { code: 'INVALID_COURSE', message: 'Enter a course title and valid course details.' } });
    return;
  }
  const actor = request.authContext!;
  const slugBase = parsed.data.title.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 140) || 'course';
  const slug = `${slugBase}-${randomBytes(4).toString('hex')}`;
  const feeMinor = BigInt(parsed.data.monthlyFeeRupees * 100);
  const course = await prisma.$transaction(async (transaction) => {
    const created = await transaction.course.create({
      data: {
        title: parsed.data.title,
        slug,
        description: parsed.data.description || null,
        certificateEnabled: parsed.data.certificateEnabled,
        feeMinor,
        currency: 'INR',
      },
      include: { _count: { select: { modules: true, assignments: true } } },
    });
    await transaction.auditLog.create({ data: {
      actorUserId: actor.userId,
      action: 'course.created',
      targetType: 'Course',
      targetId: created.id,
      requestId: response.locals.requestId as string | undefined,
      details: { title: created.title, slug: created.slug },
    } });
    return created;
  }, { isolationLevel: 'Serializable' });
  response.status(201).json({ data: { course: safeCourse(course) } });
}));
