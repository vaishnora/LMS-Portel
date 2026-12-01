import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';

export const assignmentAdminRouter = Router();
assignmentAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);

const listSchema = z.object({ cursor: z.string().uuid().optional() }).strict();
function publicAssignment(assignment: {
  id: string; studentUserId: string; courseId: string; durationDays: number; durationMonths: number | null; startDate: Date; expiresAt: Date; accessStatus: string;
  agreedFeeMinor: bigint; currency: string;
  student: { email: string; studentProfile: { fullName: string } | null };
  course: { title: string };
}) {
  return {
    id: assignment.id, studentUserId: assignment.studentUserId, courseId: assignment.courseId, durationDays: assignment.durationDays, durationMonths: assignment.durationMonths, startDate: assignment.startDate,
    expiresAt: assignment.expiresAt, accessStatus: assignment.accessStatus,
    agreedFeeMinor: assignment.agreedFeeMinor.toString(), currency: assignment.currency,
    student: { email: assignment.student.email, fullName: assignment.student.studentProfile?.fullName ?? 'Student' },
    course: { title: assignment.course.title },
  };
}

assignmentAdminRouter.get('/', asyncHandler(async (request, response) => {
  const parsed = listSchema.safeParse(request.query);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_CURSOR', message: 'Assignment page cursor is invalid.' } }); return; }
  const [rows, total] = await Promise.all([
    prisma.courseAssignment.findMany({
      orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }], ...(parsed.data.cursor ? { cursor: { id: parsed.data.cursor }, skip: 1 } : {}), take: 26,
      include: { student: { select: { email: true, studentProfile: { select: { fullName: true } } } }, course: { select: { title: true } } },
    }),
    prisma.courseAssignment.count(),
  ]);
  const hasMore = rows.length > 25;
  const assignments = rows.slice(0, 25);
  response.json({ data: { assignments: assignments.map(publicAssignment), total, nextCursor: hasMore ? assignments[assignments.length - 1]?.id ?? null : null } });
}));

assignmentAdminRouter.post('/', requireCsrf, asyncHandler(async (_request, response) => {
  response.status(403).json({ error: { code: 'PAYMENT_REQUIRED', message: 'Course access is activated only after payment is confirmed.' } });
}));
