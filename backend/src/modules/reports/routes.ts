import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.ts';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';

export const reportAdminRouter = Router();
reportAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);
const querySchema = z.object({ q: z.string().trim().max(100).optional(), cursor: z.string().uuid().optional() }).strict();
const PAGE_SIZE = 25;

reportAdminRouter.get('/ai-usage', asyncHandler(async (request, response) => {
  const parsed = z.object({ days: z.enum(['7', '30', '90']).default('30') }).strict().safeParse(request.query);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Choose a 7, 30 or 90 day reporting window.' } }); return; }
  const days = Number(parsed.data.days);
  const rawRows = await prisma.$queryRaw<Array<{ day: Date; model: string; mode: string; requestCount: bigint; inputTokens: bigint; outputTokens: bigint; totalTokens: bigint; unmeteredRequests: bigint }>>`
    SELECT date_trunc('day', created_at) AS day,
      COALESCE(details->>'model', 'unknown') AS model,
      COALESCE(details->>'mode', 'ask') AS mode,
      COUNT(*) AS "requestCount",
      SUM(CASE WHEN details->>'tokenUsageAvailable' = 'true' AND (details->>'inputTokens') ~ '^[0-9]+$' THEN (details->>'inputTokens')::bigint ELSE 0 END) AS "inputTokens",
      SUM(CASE WHEN details->>'tokenUsageAvailable' = 'true' AND (details->>'outputTokens') ~ '^[0-9]+$' THEN (details->>'outputTokens')::bigint ELSE 0 END) AS "outputTokens",
      SUM(CASE WHEN details->>'tokenUsageAvailable' = 'true' AND (details->>'totalTokens') ~ '^[0-9]+$' THEN (details->>'totalTokens')::bigint ELSE 0 END) AS "totalTokens",
      SUM(CASE WHEN details->>'tokenUsageAvailable' = 'true' THEN 0 ELSE 1 END) AS "unmeteredRequests"
    FROM audit_logs
    WHERE action = 'AI_TUTOR_ANSWERED' AND created_at >= NOW() - (${days} * INTERVAL '1 day')
    GROUP BY 1, 2, 3
    ORDER BY day DESC, model, mode
  `;
  const inputPrice = env.GEMINI_INPUT_PRICE_USD_PER_MILLION;
  const outputPrice = env.GEMINI_OUTPUT_PRICE_USD_PER_MILLION;
  const costConfigured = inputPrice !== undefined && outputPrice !== undefined;
  const rows = rawRows.map((row) => {
    const inputTokens = Number(row.inputTokens);
    const outputTokens = Number(row.outputTokens);
    return { day: row.day, model: row.model, mode: row.mode, requestCount: Number(row.requestCount), inputTokens, outputTokens, totalTokens: Number(row.totalTokens), unmeteredRequests: Number(row.unmeteredRequests), estimatedCostUsd: costConfigured ? (inputTokens * inputPrice! + outputTokens * outputPrice!) / 1_000_000 : null };
  });
  const totals = rows.reduce((total, row) => ({
    requestCount: total.requestCount + row.requestCount,
    inputTokens: total.inputTokens + row.inputTokens,
    outputTokens: total.outputTokens + row.outputTokens,
    totalTokens: total.totalTokens + row.totalTokens,
    unmeteredRequests: total.unmeteredRequests + row.unmeteredRequests,
    estimatedCostUsd: total.estimatedCostUsd === null || row.estimatedCostUsd === null ? null : total.estimatedCostUsd + row.estimatedCostUsd,
  }), { requestCount: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, unmeteredRequests: 0, estimatedCostUsd: costConfigured ? 0 : null as number | null });
  response.json({ data: { days, costConfigured, inputPriceUsdPerMillion: inputPrice ?? null, outputPriceUsdPerMillion: outputPrice ?? null, totals, rows } });
}));

reportAdminRouter.get('/summary', asyncHandler(async (_request, response) => {
  const now = new Date();
  const soon = new Date(now.getTime() + 7 * 86_400_000);
  const [students, activeStudents, activeAccess, expiringSoon] = await Promise.all([
    prisma.user.count({ where: { role: 'STUDENT' } }),
    prisma.user.count({ where: { role: 'STUDENT', status: 'ACTIVE' } }),
    prisma.courseAssignment.count({ where: { accessStatus: 'ACTIVE', expiresAt: { gt: now } } }),
    prisma.courseAssignment.count({ where: { accessStatus: 'ACTIVE', expiresAt: { gt: now, lte: soon } } }),
  ]);
  response.json({ data: { students, activeStudents, activeAccess, expiringSoon } });
}));

reportAdminRouter.get('/activity', asyncHandler(async (request, response) => {
  const parsed = z.object({ cursor: z.string().uuid().optional() }).strict().safeParse(request.query);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Activity page cursor is invalid.' } }); return; }
  const rows = await prisma.auditLog.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...(parsed.data.cursor ? { cursor: { id: parsed.data.cursor }, skip: 1 } : {}), take: PAGE_SIZE + 1,
    select: { id: true, action: true, targetType: true, targetId: true, createdAt: true, actor: { select: { email: true } } },
  });
  const page = rows.slice(0, PAGE_SIZE);
  response.json({ data: { rows: page, nextCursor: rows.length > PAGE_SIZE ? page[page.length - 1]?.id ?? null : null } });
}));

reportAdminRouter.get('/', asyncHandler(async (request, response) => {
  const parsed = querySchema.safeParse(request.query);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Search or page cursor is invalid.' } }); return; }
  const { q, cursor } = parsed.data;
  const where = q ? { OR: [
    { student: { is: { email: { contains: q, mode: 'insensitive' as const } } } },
    { student: { is: { studentProfile: { is: { fullName: { contains: q, mode: 'insensitive' as const } } } } } },
    { course: { is: { title: { contains: q, mode: 'insensitive' as const } } } },
  ] } : {};
  const [rows, total] = await Promise.all([
    prisma.courseAssignment.findMany({ where, orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }], ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), take: PAGE_SIZE + 1,
      select: { id: true, studentUserId: true, courseId: true, startDate: true, durationMonths: true, durationDays: true, expiresAt: true, accessStatus: true,
        student: { select: { email: true, status: true, studentProfile: { select: { fullName: true } } } }, course: { select: { id: true, title: true } },
      },
    }),
    prisma.courseAssignment.count({ where }),
  ]);
  const rowsPage = rows.slice(0, PAGE_SIZE);
  const courseIds = [...new Set(rowsPage.map((row) => row.courseId))];
  const assignmentIds = rowsPage.map((row) => row.id);
  const [courses, progress] = await Promise.all([
    courseIds.length ? prisma.course.findMany({
      where: { id: { in: courseIds } },
      select: { id: true, modules: { select: { lessons: { where: { published: true }, select: { id: true } } } } },
    }) : Promise.resolve([]),
    assignmentIds.length ? prisma.lessonProgress.groupBy({ by: ['assignmentId'], where: { assignmentId: { in: assignmentIds }, completedAt: { not: null }, lesson: { is: { published: true } } }, _count: { _all: true } }) : Promise.resolve([]),
  ]);
  const lessonCounts = new Map(courses.map((course) => [course.id, course.modules.reduce((sum, module) => sum + module.lessons.length, 0)]));
  const progressCounts = new Map(progress.map((item) => [item.assignmentId, item._count._all]));
  const now = new Date();
  const reportRows = rowsPage.map((row) => {
    const totalLessons = lessonCounts.get(row.courseId) ?? 0;
    const completedLessons = Math.min(progressCounts.get(row.id) ?? 0, totalLessons);
    return { id: row.id, studentUserId: row.studentUserId, studentName: row.student.studentProfile?.fullName ?? 'Student', email: row.student.email,
      studentStatus: row.student.status, courseId: row.courseId, courseTitle: row.course.title, durationMonths: row.durationMonths,
      durationDays: row.durationDays, startDate: row.startDate, expiresAt: row.expiresAt, accessStatus: row.accessStatus,
      isAccessActive: row.accessStatus === 'ACTIVE' && row.expiresAt > now, completedLessons, totalLessons,
      completionPercent: totalLessons ? Math.round(completedLessons / totalLessons * 100) : 0 };
  });
  response.json({ data: { rows: reportRows, total, nextCursor: rows.length > PAGE_SIZE ? rowsPage[rowsPage.length - 1]?.id ?? null : null } });
}));
