import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';

export const assessmentAdminRouter = Router();
assessmentAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);
const RESULTS_PAGE_SIZE = 25;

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
  const assessments = await prisma.assessment.findMany({ orderBy: { createdAt: 'desc' }, include: { course: { select: { id: true, title: true } }, questions: { orderBy: { position: 'asc' }, select: { id: true, prompt: true, options: true, correctOptionIndex: true, position: true } }, _count: { select: { attempts: true } } } });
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

assessmentAdminRouter.patch('/:assessmentId/status', requireCsrf, asyncHandler(async (request, response) => {
  const parsed = z.object({ status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']) }).safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_STATUS', message: 'Choose a valid assessment status.' } }); return; }
  const id = z.string().uuid().safeParse(request.params.assessmentId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_ASSESSMENT_ID', message: 'Assessment id is invalid.' } }); return; }
  const assessment = await prisma.assessment.findUnique({ where: { id: id.data }, select: { id: true } });
  if (!assessment) { response.status(404).json({ error: { code: 'ASSESSMENT_NOT_FOUND', message: 'Assessment not found.' } }); return; }
  if (parsed.data.status === 'PUBLISHED' && await prisma.assessmentQuestion.count({ where: { assessmentId: assessment.id } }) === 0) { response.status(409).json({ error: { code: 'NO_QUESTIONS', message: 'Add at least one question before publishing.' } }); return; }
  const updated = await prisma.assessment.update({ where: { id: assessment.id }, data: { status: parsed.data.status } });
  response.json({ data: { assessment: updated } });
}));
