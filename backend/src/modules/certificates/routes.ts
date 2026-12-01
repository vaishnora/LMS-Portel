import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { createNotification } from '../notifications/service.ts';

export const certificateAdminRouter = Router();
certificateAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);
const PAGE_SIZE = 25;
const idSchema = z.string().uuid();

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
