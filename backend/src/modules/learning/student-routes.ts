import { Router } from 'express';
import { createReadStream } from 'node:fs';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { createNotification, createNotifications } from '../notifications/service.ts';
import { issueCertificateIfEligible } from '../certificates/auto-issue.ts';
import { getCourseMaterialStream, localCourseMaterialPath, objectStorageEnabled } from '../courses/storage.ts';
import { verifySebRequest } from '../assessments/seb-crypto.ts';

export const studentLearningRouter = Router();
studentLearningRouter.use(authenticateSession, requireAccountAccess, requireRole('STUDENT'), requirePasswordChangeComplete);

const idSchema = z.string().uuid();
const progressSchema = z.object({ completed: z.boolean() }).strict();
const assessmentStartSchema = z.object({ assignmentId: z.string().uuid() }).strict();
const assessmentAnswersSchema = z.object({ answers: z.array(z.object({ questionId: z.string().uuid(), selectedOptionIndex: z.number().int().min(0).max(5) }).strict()).min(1).max(100) }).strict();
function sebRequestVerified(request: import('express').Request, assessment: { sebRequired: boolean; sebBrowserExamKeysEncrypted: string | null; sebBrowserExamKeysIv: string | null; sebBrowserExamKeysAuthTag: string | null }): boolean {
  if (!assessment.sebRequired) return true;
  const requestUrl = new URL(request.originalUrl, `${request.protocol}://${request.get('host')}`).href;
  return verifySebRequest(requestUrl, request.get('x-safeexambrowser-requesthash'), assessment.sebBrowserExamKeysEncrypted, assessment.sebBrowserExamKeysIv, assessment.sebBrowserExamKeysAuthTag);
}

studentLearningRouter.get('/certificates', asyncHandler(async (request, response) => {
  const studentUserId = request.authContext!.userId;
  const [certificates, assignments, profile] = await Promise.all([
    prisma.certificate.findMany({ where: { studentUserId }, orderBy: { issuedAt: 'desc' }, select: { id: true, certificateNumber: true, status: true, issuedAt: true, revokedAt: true, revocationReason: true, course: { select: { title: true } } } }),
    prisma.courseAssignment.findMany({
      where: { studentUserId, OR: [{ course: { certificateEnabled: true } }, { certificate: { isNot: null } }] },
      orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true, durationMonths: true, durationDays: true, progress: { where: { completedAt: { not: null } }, select: { lessonId: true } },
        course: { select: {
          id: true, title: true,
          modules: { select: { lessons: { where: { published: true }, select: { id: true } } } },
          assessments: { where: { status: 'PUBLISHED' }, select: { id: true } },
          certificateTemplate: { select: { storageKey: true } },
        } },
        certificate: { select: { id: true, certificateNumber: true, status: true, issuedAt: true, revokedAt: true, revocationReason: true } },
      },
    }),
    prisma.studentProfile.findUnique({ where: { userId: studentUserId }, select: { fullName: true } }),
  ]);
  const assessmentIds = [...new Set(assignments.flatMap((assignment) => assignment.course.assessments.map((assessment) => assessment.id)))];
  const passedAttempts = assignments.length && assessmentIds.length ? await prisma.assessmentAttempt.findMany({
    where: { studentUserId, assignmentId: { in: assignments.map((assignment) => assignment.id) }, assessmentId: { in: assessmentIds }, passed: true, submittedAt: { not: null } },
    select: { assignmentId: true, assessmentId: true },
  }) : [];
  const courseCertificates = assignments.map((assignment) => {
    const lessonIds = assignment.course.modules.flatMap((module) => module.lessons.map((lesson) => lesson.id));
    const completed = new Set(assignment.progress.map((item) => item.lessonId));
    const assessmentsPassed = assignment.course.assessments.every((assessment) => passedAttempts.some((attempt) => attempt.assignmentId === assignment.id && attempt.assessmentId === assessment.id));
    return {
      assignmentId: assignment.id,
      course: { id: assignment.course.id, title: assignment.course.title },
      durationMonths: assignment.durationMonths,
      durationDays: assignment.durationDays,
      lessonCount: lessonIds.length,
      completedLessons: lessonIds.filter((lessonId) => completed.has(lessonId)).length,
      assessmentsRequired: assignment.course.assessments.length,
      assessmentsPassed,
      eligible: lessonIds.length > 0 && lessonIds.every((lessonId) => completed.has(lessonId)) && assessmentsPassed,
      templateAvailable: Boolean(assignment.course.certificateTemplate),
      certificate: assignment.certificate ? { ...assignment.certificate, course: { title: assignment.course.title } } : null,
    };
  });
  response.json({ data: { fullName: profile?.fullName ?? 'Student', certificates, courseCertificates } });
}));

studentLearningRouter.get('/certificate-courses/:courseId/template-file', asyncHandler(async (request, response) => {
  const courseId = idSchema.safeParse(request.params.courseId);
  if (!courseId.success) { response.status(400).json({ error: { code: 'INVALID_COURSE_ID', message: 'Course reference is invalid.' } }); return; }
  const now = new Date();
  const assignment = await prisma.courseAssignment.findFirst({
    where: {
      studentUserId: request.authContext!.userId,
      courseId: courseId.data,
      accessStatus: 'ACTIVE',
      startDate: { lte: now },
      expiresAt: { gt: now },
      course: { status: 'PUBLISHED', certificateEnabled: true },
    },
    select: { course: { select: { certificateTemplate: { select: { storageKey: true, originalName: true, mimeType: true, sizeBytes: true } } } } },
  });
  const template = assignment?.course.certificateTemplate;
  if (!template) { response.status(404).json({ error: { code: 'CERTIFICATE_TEMPLATE_NOT_FOUND', message: 'Certificate design is not available for this course.' } }); return; }
  response.setHeader('Content-Type', template.mimeType);
  response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(template.originalName)}`);
  response.setHeader('Content-Length', template.sizeBytes.toString());
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const file = objectStorageEnabled ? await getCourseMaterialStream(template.storageKey) : createReadStream(localCourseMaterialPath(template.storageKey));
  file.on('error', () => response.destroy());
  file.pipe(response);
}));

studentLearningRouter.get('/certificates/:certificateId/template-file', asyncHandler(async (request, response) => {
  const certificateId = idSchema.safeParse(request.params.certificateId);
  if (!certificateId.success) { response.status(400).json({ error: { code: 'INVALID_CERTIFICATE_ID', message: 'Certificate reference is invalid.' } }); return; }
  const certificate = await prisma.certificate.findFirst({
    where: { id: certificateId.data, studentUserId: request.authContext!.userId, status: 'ISSUED' },
    select: { course: { select: { certificateTemplate: { select: { storageKey: true, originalName: true, mimeType: true, sizeBytes: true } } } } },
  });
  const template = certificate?.course.certificateTemplate;
  if (!template) { response.status(404).json({ error: { code: 'CERTIFICATE_TEMPLATE_NOT_FOUND', message: 'Certificate template could not be found.' } }); return; }
  response.setHeader('Content-Type', template.mimeType);
  response.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(template.originalName)}`);
  response.setHeader('Content-Length', template.sizeBytes.toString());
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const file = objectStorageEnabled ? await getCourseMaterialStream(template.storageKey) : createReadStream(localCourseMaterialPath(template.storageKey));
  file.on('error', () => response.destroy());
  file.pipe(response);
}));

studentLearningRouter.get('/assessments', asyncHandler(async (request, response) => {
  const studentUserId = request.authContext!.userId;
  const now = new Date();
  const assignments = await prisma.courseAssignment.findMany({
    where: { studentUserId, accessStatus: 'ACTIVE', startDate: { lte: now }, expiresAt: { gt: now }, course: { status: 'PUBLISHED' } },
    select: {
      id: true, courseId: true,
      course: { select: { title: true, assessments: {
        where: { status: 'PUBLISHED' }, orderBy: { createdAt: 'asc' },
        select: { id: true, title: true, instructions: true, passPercent: true, durationMinutes: true, attemptLimit: true, sebRequired: true, sebConfigOriginalName: true,
          questions: { orderBy: { position: 'asc' }, select: { id: true, prompt: true, options: true, position: true } },
        },
      } } },
    },
  });
  const assignmentIds = assignments.map((assignment) => assignment.id);
  const assessmentIds = assignments.flatMap((assignment) => assignment.course.assessments.map((assessment) => assessment.id));
  const [attempts, attemptCounts, retakeRequests] = assignmentIds.length && assessmentIds.length ? await Promise.all([
    prisma.assessmentAttempt.findMany({ where: { studentUserId, assignmentId: { in: assignmentIds }, assessmentId: { in: assessmentIds }, submittedAt: { not: null } }, orderBy: { submittedAt: 'desc' }, take: 500, select: { id: true, assessmentId: true, assignmentId: true, scorePercent: true, passed: true, submittedAt: true } }),
    prisma.assessmentAttempt.groupBy({ by: ['assessmentId', 'assignmentId'], where: { studentUserId, assignmentId: { in: assignmentIds }, assessmentId: { in: assessmentIds }, submittedAt: { not: null } }, _count: { _all: true } }),
    prisma.retakeRequest.findMany({ where: { studentUserId, assignmentId: { in: assignmentIds }, assessmentId: { in: assessmentIds } }, orderBy: { requestedAt: 'desc' }, select: { id: true, assessmentId: true, assignmentId: true, failedAttemptId: true, status: true, requestedAt: true, reviewNote: true } }),
  ]) : [[], [], []];
  const report = assignments.flatMap((assignment) => assignment.course.assessments.map((assessment) => {
    const key = `${assignment.id}:${assessment.id}`;
    const assessmentAttempts = attempts.filter((attempt) => `${attempt.assignmentId}:${attempt.assessmentId}` === key);
    const requests = retakeRequests.filter((item) => `${item.assignmentId}:${item.assessmentId}` === key);
    const attemptCount = attemptCounts.find((item) => `${item.assignmentId}:${item.assessmentId}` === key)?._count._all ?? 0;
    return { ...assessment, questions: assessment.sebRequired ? [] : assessment.questions, sebConfigAvailable: Boolean(assessment.sebConfigOriginalName), assignmentId: assignment.id, courseTitle: assignment.course.title, attemptsUsed: attemptCount, approvedRetakes: requests.filter((item) => item.status === 'APPROVED').length, latestAttempt: assessmentAttempts[0] ?? null, attemptHistory: assessmentAttempts.slice(0, 5), latestRetakeRequest: requests[0] ?? null };
  }));
  response.json({ data: { assessments: report } });
}));

studentLearningRouter.get('/assessments/:assessmentId/seb-config', asyncHandler(async (request, response) => {
  const assessmentId = idSchema.safeParse(request.params.assessmentId);
  const assignmentId = idSchema.safeParse(request.query.assignmentId);
  if (!assessmentId.success || !assignmentId.success) { response.status(400).json({ error: { code: 'INVALID_SEB_CONFIG_REQUEST', message: 'Assessment access details are invalid.' } }); return; }
  const assignment = await prisma.courseAssignment.findFirst({ where: { id: assignmentId.data, studentUserId: request.authContext!.userId, accessStatus: 'ACTIVE', startDate: { lte: new Date() }, expiresAt: { gt: new Date() }, course: { status: 'PUBLISHED', assessments: { some: { id: assessmentId.data, status: 'PUBLISHED', sebRequired: true } } } }, select: { course: { select: { assessments: { where: { id: assessmentId.data }, select: { sebConfigStorageKey: true, sebConfigOriginalName: true, sebConfigSizeBytes: true } } } } } });
  const config = assignment?.course.assessments[0];
  if (!config?.sebConfigStorageKey || !config.sebConfigOriginalName || !config.sebConfigSizeBytes) { response.status(404).json({ error: { code: 'SEB_CONFIG_NOT_FOUND', message: 'Safe Exam Browser configuration is not available.' } }); return; }
  response.setHeader('Content-Type', 'application/octet-stream'); response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(config.sebConfigOriginalName)}`); response.setHeader('Content-Length', config.sebConfigSizeBytes.toString()); response.setHeader('Cache-Control', 'private, no-store'); response.setHeader('X-Content-Type-Options', 'nosniff');
  const stream = objectStorageEnabled ? await getCourseMaterialStream(config.sebConfigStorageKey) : createReadStream(localCourseMaterialPath(config.sebConfigStorageKey)); stream.on('error', () => response.destroy()); stream.pipe(response);
}));

studentLearningRouter.post('/assessments/:assessmentId/start', requireCsrf, asyncHandler(async (request, response) => {
  const assessmentId = idSchema.safeParse(request.params.assessmentId);
  const parsed = assessmentStartSchema.safeParse(request.body);
  if (!assessmentId.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_START', message: 'Assessment start details are invalid.' } }); return; }
  const studentUserId = request.authContext!.userId;
  const now = new Date();
  const result = await prisma.$transaction(async (transaction) => {
    const assignment = await transaction.courseAssignment.findFirst({ where: { id: parsed.data.assignmentId, studentUserId, accessStatus: 'ACTIVE', startDate: { lte: now }, expiresAt: { gt: now }, course: { status: 'PUBLISHED' } }, select: { id: true, courseId: true } });
    if (!assignment) return { error: 'access' as const };
    const assessment = await transaction.assessment.findFirst({ where: { id: assessmentId.data, courseId: assignment.courseId, status: 'PUBLISHED' }, include: { questions: { orderBy: { position: 'asc' }, select: { id: true, prompt: true, options: true, position: true } } } });
    if (!assessment) return { error: 'assessment' as const };
    if (!sebRequestVerified(request, assessment)) return { error: 'seb' as const };
    if (assessment.questions.length === 0) return { error: 'questions' as const };
    const existing = await transaction.assessmentAttempt.findFirst({ where: { assessmentId: assessment.id, assignmentId: assignment.id, studentUserId, submittedAt: null }, orderBy: { startedAt: 'desc' }, include: { responses: { select: { questionId: true, selectedOptionIndex: true } } } });
    if (existing) return { attempt: existing, assessment, resuming: true };
    const [attemptCount, approvedRetakes] = await Promise.all([
      transaction.assessmentAttempt.count({ where: { assessmentId: assessment.id, assignmentId: assignment.id, studentUserId, submittedAt: { not: null } } }),
      transaction.retakeRequest.count({ where: { assessmentId: assessment.id, assignmentId: assignment.id, studentUserId, status: 'APPROVED' } }),
    ]);
    if (attemptCount >= assessment.attemptLimit + approvedRetakes) return { error: 'attempt_limit' as const };
    const deadlineAt = assessment.durationMinutes ? new Date(now.getTime() + assessment.durationMinutes * 60_000) : null;
    const attempt = await transaction.assessmentAttempt.create({ data: { assessmentId: assessment.id, studentUserId, assignmentId: assignment.id, startedAt: now, deadlineAt }, include: { responses: { select: { questionId: true, selectedOptionIndex: true } } } });
    return { attempt, assessment, resuming: false };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) {
    const status = result.error === 'access' ? 403 : result.error === 'assessment' || result.error === 'questions' ? 404 : result.error === 'seb' ? 403 : 409;
    const code = result.error === 'access' ? 'COURSE_ACCESS_REQUIRED' : result.error === 'assessment' ? 'ASSESSMENT_NOT_FOUND' : result.error === 'questions' ? 'NO_QUESTIONS' : result.error === 'seb' ? 'SAFE_EXAM_BROWSER_REQUIRED' : 'ATTEMPT_LIMIT_REACHED';
    response.status(status).json({ error: { code, message: result.error === 'access' ? 'An active course assignment is required.' : result.error === 'assessment' ? 'Published assessment could not be found.' : result.error === 'questions' ? 'This assessment has no questions yet.' : result.error === 'seb' ? 'Open this assessment in the configured Safe Exam Browser before starting.' : 'Your attempt limit is reached. Request a retake from your instructor.' } }); return;
  }
  response.json({ data: { attemptId: result.attempt.id, startedAt: result.attempt.startedAt, deadlineAt: result.attempt.deadlineAt, resuming: result.resuming, questions: result.assessment.questions.map((question) => ({ ...question, options: question.options as string[] })), answers: result.attempt.responses } });
}));

studentLearningRouter.put('/attempts/:attemptId/answers', requireCsrf, asyncHandler(async (request, response) => {
  const attemptId = idSchema.safeParse(request.params.attemptId);
  const parsed = assessmentAnswersSchema.safeParse(request.body);
  if (!attemptId.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_ANSWERS', message: 'Selected answers are invalid.' } }); return; }
  const studentUserId = request.authContext!.userId;
  const result = await prisma.$transaction(async (transaction) => {
    const attempt = await transaction.assessmentAttempt.findFirst({ where: { id: attemptId.data, studentUserId, submittedAt: null, assignment: { accessStatus: 'ACTIVE', startDate: { lte: new Date() }, expiresAt: { gt: new Date() } } }, include: { assessment: { select: { id: true, sebRequired: true, sebBrowserExamKeysEncrypted: true, sebBrowserExamKeysIv: true, sebBrowserExamKeysAuthTag: true, questions: { select: { id: true, options: true } } } } } });
    if (!attempt) return { error: 'attempt' as const };
    if (!sebRequestVerified(request, attempt.assessment)) return { error: 'seb' as const };
    const now = new Date();
    if (attempt.deadlineAt && now >= attempt.deadlineAt) return { error: 'expired' as const };
    const questions = new Map(attempt.assessment.questions.map((question) => [question.id, question.options as string[]]));
    if (parsed.data.answers.some((answer) => !questions.has(answer.questionId) || answer.selectedOptionIndex >= (questions.get(answer.questionId)?.length ?? 0))) return { error: 'question' as const };
    await Promise.all(parsed.data.answers.map((answer) => transaction.assessmentResponse.upsert({ where: { attemptId_questionId: { attemptId: attempt.id, questionId: answer.questionId } }, create: { attemptId: attempt.id, questionId: answer.questionId, selectedOptionIndex: answer.selectedOptionIndex }, update: { selectedOptionIndex: answer.selectedOptionIndex } })));
    return { saved: parsed.data.answers.length };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) { const seb = result.error === 'seb'; const expired = result.error === 'expired'; const missing = result.error === 'attempt'; response.status(seb ? 403 : expired ? 409 : missing ? 404 : 400).json({ error: { code: seb ? 'SAFE_EXAM_BROWSER_REQUIRED' : expired ? 'ATTEMPT_EXPIRED' : missing ? 'ATTEMPT_NOT_FOUND' : 'QUESTION_NOT_FOUND', message: seb ? 'Continue this assessment in the configured Safe Exam Browser.' : expired ? 'The assessment time has ended.' : missing ? 'An active assessment attempt could not be found.' : 'A selected question does not belong to this assessment.' } }); return; }
  response.json({ data: { saved: result.saved } });
}));

studentLearningRouter.post('/attempts/:attemptId/submit', requireCsrf, asyncHandler(async (request, response) => {
  const attemptId = idSchema.safeParse(request.params.attemptId);
  if (!attemptId.success) { response.status(400).json({ error: { code: 'INVALID_ATTEMPT', message: 'Assessment attempt id is invalid.' } }); return; }
  const studentUserId = request.authContext!.userId;
  const result = await prisma.$transaction(async (transaction) => {
    const attempt = await transaction.assessmentAttempt.findFirst({ where: { id: attemptId.data, studentUserId, assignment: { accessStatus: 'ACTIVE', startDate: { lte: new Date() }, expiresAt: { gt: new Date() }, course: { status: 'PUBLISHED' } } }, include: { assessment: { select: { title: true, passPercent: true, sebRequired: true, sebBrowserExamKeysEncrypted: true, sebBrowserExamKeysIv: true, sebBrowserExamKeysAuthTag: true, questions: { orderBy: { position: 'asc' }, select: { id: true, correctOptionIndex: true } } } }, responses: { select: { questionId: true, selectedOptionIndex: true } } } });
    if (!attempt) return { error: 'attempt' as const };
    if (!sebRequestVerified(request, attempt.assessment)) return { error: 'seb' as const };
    if (attempt.submittedAt) return { error: 'submitted' as const };
    const now = new Date();
    const timedOut = Boolean(attempt.deadlineAt && now >= attempt.deadlineAt);
    const answerMap = new Map(attempt.responses.map((answer) => [answer.questionId, answer.selectedOptionIndex]));
    const correct = attempt.assessment.questions.filter((question) => answerMap.get(question.id) === question.correctOptionIndex).length;
    const scorePercent = attempt.assessment.questions.length ? Math.round(correct / attempt.assessment.questions.length * 100) : 0;
    const saved = await transaction.assessmentAttempt.updateMany({ where: { id: attempt.id, submittedAt: null }, data: { submittedAt: now, scorePercent, passed: scorePercent >= attempt.assessment.passPercent, timedOut } });
    if (!saved.count) return { error: 'submitted' as const };
    const passed = scorePercent >= attempt.assessment.passPercent;
    await createNotification(transaction, { userId: studentUserId, kind: 'ASSESSMENT_RESULT', title: passed ? 'Assessment passed' : 'Assessment result ready', body: `You scored ${scorePercent}% on ${attempt.assessment.title}.${passed ? '' : ' You may request a retake after using your allowed attempts.'}`, href: '#/student', dedupeKey: `attempt:${attempt.id}:result` });
    const certificate = passed ? await issueCertificateIfEligible(transaction, attempt.assignmentId) : null;
    return { attemptId: attempt.id, scorePercent, passed, correct, total: attempt.assessment.questions.length, timedOut, certificateIssued: Boolean(certificate) };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) { const seb = result.error === 'seb'; const submitted = result.error === 'submitted'; response.status(seb ? 403 : submitted ? 409 : 404).json({ error: { code: seb ? 'SAFE_EXAM_BROWSER_REQUIRED' : submitted ? 'ATTEMPT_ALREADY_SUBMITTED' : 'ATTEMPT_NOT_FOUND', message: seb ? 'Continue this assessment in the configured Safe Exam Browser.' : submitted ? 'This assessment attempt has already been submitted.' : 'An active assessment attempt could not be found.' } }); return; }
  response.json({ data: result });
}));

studentLearningRouter.post('/assessments/:assessmentId/retake-requests', requireCsrf, asyncHandler(async (request, response) => {
  const assessmentId = idSchema.safeParse(request.params.assessmentId);
  const parsed = z.object({ assignmentId: z.string().uuid(), failedAttemptId: z.string().uuid() }).strict().safeParse(request.body);
  if (!assessmentId.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_RETAKE_REQUEST', message: 'Retake request details are invalid.' } }); return; }
  const studentUserId = request.authContext!.userId;
  const result = await prisma.$transaction(async (transaction) => {
    const assignment = await transaction.courseAssignment.findFirst({ where: { id: parsed.data.assignmentId, studentUserId, accessStatus: 'ACTIVE', startDate: { lte: new Date() }, expiresAt: { gt: new Date() }, course: { status: 'PUBLISHED' } }, select: { id: true, courseId: true } });
    if (!assignment) return { error: 'access' as const };
    const assessment = await transaction.assessment.findFirst({ where: { id: assessmentId.data, courseId: assignment.courseId, status: 'PUBLISHED' }, select: { id: true, title: true, attemptLimit: true } });
    if (!assessment) return { error: 'assessment' as const };
    const failedAttempt = await transaction.assessmentAttempt.findFirst({ where: { id: parsed.data.failedAttemptId, assessmentId: assessment.id, assignmentId: assignment.id, studentUserId, submittedAt: { not: null }, passed: false }, select: { id: true } });
    if (!failedAttempt) return { error: 'failed_attempt' as const };
    const [attemptCount, approvedRetakes] = await Promise.all([
      transaction.assessmentAttempt.count({ where: { assessmentId: assessment.id, assignmentId: assignment.id, studentUserId, submittedAt: { not: null } } }),
      transaction.retakeRequest.count({ where: { assessmentId: assessment.id, assignmentId: assignment.id, studentUserId, status: 'APPROVED' } }),
    ]);
    if (attemptCount < assessment.attemptLimit + approvedRetakes) return { error: 'still_allowed' as const };
    const existing = await transaction.retakeRequest.findUnique({ where: { failedAttemptId: failedAttempt.id }, select: { id: true } });
    if (existing) return { error: 'already_requested' as const };
    const retakeRequest = await transaction.retakeRequest.create({ data: { assessmentId: assessment.id, studentUserId, assignmentId: assignment.id, failedAttemptId: failedAttempt.id } });
    const admins = await transaction.user.findMany({ where: { role: 'ADMIN', status: 'ACTIVE' }, select: { id: true } });
    await createNotifications(transaction, admins.map((admin) => ({ userId: admin.id, kind: 'RETAKE_REQUEST', title: 'Retake request submitted', body: `A student requested another attempt for ${assessment.title}.`, href: '#/retakes', dedupeKey: `retake:${retakeRequest.id}:admin:${admin.id}` })));
    return { retakeRequest };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) {
    const status = result.error === 'access' ? 403 : result.error === 'assessment' || result.error === 'failed_attempt' ? 404 : result.error === 'still_allowed' ? 409 : 409;
    const message = result.error === 'access' ? 'An active course assignment is required.' : result.error === 'assessment' ? 'Published assessment could not be found.' : result.error === 'failed_attempt' ? 'A failed submitted attempt is required to request a retake.' : result.error === 'still_allowed' ? 'You still have an available attempt.' : 'A retake request already exists for this failed attempt.';
    response.status(status).json({ error: { code: 'RETAKE_REQUEST_NOT_ALLOWED', message } }); return;
  }
  response.status(201).json({ data: { request: result.retakeRequest } });
}));

studentLearningRouter.get('/courses', asyncHandler(async (request, response) => {
  const studentUserId = request.authContext!.userId;
  const now = new Date();
  const assignments = await prisma.courseAssignment.findMany({
    where: { studentUserId, accessStatus: 'ACTIVE', startDate: { lte: now }, expiresAt: { gt: now }, course: { status: 'PUBLISHED' } },
    orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
    select: {
      id: true, startDate: true, expiresAt: true, durationDays: true, durationMonths: true,
      progress: { select: { lessonId: true, completedAt: true, lastAccessedAt: true } },
      course: {
        select: {
          id: true, title: true, description: true,
          modules: {
            orderBy: { position: 'asc' },
            select: {
              id: true, title: true, position: true,
              lessons: {
                where: { published: true }, orderBy: { position: 'asc' },
                select: {
                  id: true, title: true, contentText: true, position: true,
                  materials: { orderBy: { createdAt: 'asc' }, select: { id: true, title: true, originalName: true, mimeType: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  response.json({ data: { courses: assignments.map((assignment) => ({
    assignmentId: assignment.id,
    startDate: assignment.startDate,
    expiresAt: assignment.expiresAt,
    durationDays: assignment.durationDays,
    durationMonths: assignment.durationMonths,
    course: assignment.course,
    progress: assignment.progress.map((item) => ({ lessonId: item.lessonId, completedAt: item.completedAt, lastAccessedAt: item.lastAccessedAt })),
  })) } });
}));

studentLearningRouter.put('/assignments/:assignmentId/lessons/:lessonId/progress', requireCsrf, asyncHandler(async (request, response) => {
  const assignmentId = idSchema.safeParse(request.params.assignmentId);
  const lessonId = idSchema.safeParse(request.params.lessonId);
  const parsed = progressSchema.safeParse(request.body);
  if (!assignmentId.success || !lessonId.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_PROGRESS', message: 'Lesson progress could not be saved.' } }); return; }
  const studentUserId = request.authContext!.userId;
  const now = new Date();
  const result = await prisma.$transaction(async (transaction) => {
    const assignment = await transaction.courseAssignment.findFirst({
      where: { id: assignmentId.data, studentUserId, accessStatus: 'ACTIVE', startDate: { lte: now }, expiresAt: { gt: now }, course: { status: 'PUBLISHED' } },
      select: { id: true, courseId: true },
    });
    if (!assignment) return { error: 'access_missing' as const };
    const lesson = await transaction.lesson.findFirst({ where: { id: lessonId.data, published: true, module: { courseId: assignment.courseId } }, select: { id: true } });
    if (!lesson) return { error: 'lesson_missing' as const };
    const existing = await transaction.lessonProgress.findUnique({ where: { studentUserId_assignmentId_lessonId: { studentUserId, assignmentId: assignment.id, lessonId: lesson.id } }, select: { completedAt: true } });
    const completedAt = parsed.data.completed ? existing?.completedAt ?? now : null;
    const progress = await transaction.lessonProgress.upsert({
      where: { studentUserId_assignmentId_lessonId: { studentUserId, assignmentId: assignment.id, lessonId: lesson.id } },
      create: { studentUserId, assignmentId: assignment.id, lessonId: lesson.id, completedAt, lastAccessedAt: now },
      update: { completedAt, lastAccessedAt: now },
    });
    const certificate = parsed.data.completed ? await issueCertificateIfEligible(transaction, assignment.id) : null;
    return { progress, certificateIssued: Boolean(certificate) };
  }, { isolationLevel: 'Serializable' });
  if ('error' in result) {
    const forbidden = result.error === 'access_missing';
    response.status(forbidden ? 403 : 404).json({ error: { code: forbidden ? 'COURSE_ACCESS_REQUIRED' : 'LESSON_NOT_FOUND', message: forbidden ? 'An active course assignment is required to update progress.' : 'Published lesson could not be found in this course.' } }); return;
  }
  response.json({ data: { progress: { lessonId: result.progress.lessonId, completedAt: result.progress.completedAt, lastAccessedAt: result.progress.lastAccessedAt }, certificateIssued: result.certificateIssued } });
}));
