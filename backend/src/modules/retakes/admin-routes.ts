import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { createNotification } from '../notifications/service.ts';

export const retakeAdminRouter = Router();
retakeAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);

retakeAdminRouter.get('/', asyncHandler(async (request, response) => {
  const status = z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional().safeParse(request.query.status);
  if (!status.success) { response.status(400).json({ error: { code: 'INVALID_STATUS', message: 'Retake filter is invalid.' } }); return; }
  const requests = await prisma.retakeRequest.findMany({
    where: status.data ? { status: status.data } : {}, orderBy: [{ status: 'asc' }, { requestedAt: 'desc' }],
    include: {
      student: { select: { email: true, studentProfile: { select: { fullName: true } } } },
      assessment: { select: { title: true, course: { select: { title: true } } } },
      failedAttempt: { select: { scorePercent: true, submittedAt: true } },
    },
  });
  response.json({ data: { requests } });
}));

retakeAdminRouter.patch('/:requestId', requireCsrf, asyncHandler(async (request, response) => {
  const id = z.string().uuid().safeParse(request.params.requestId);
  const body = z.object({ status: z.enum(['APPROVED', 'REJECTED']), reviewNote: z.string().trim().max(500).optional() }).strict().safeParse(request.body);
  if (!id.success || !body.success) { response.status(400).json({ error: { code: 'INVALID_DECISION', message: 'Retake decision is invalid.' } }); return; }
  const review = await prisma.$transaction(async (transaction) => {
    const current = await transaction.retakeRequest.findUnique({ where: { id: id.data }, select: { id: true, status: true, studentUserId: true, assessment: { select: { title: true } } } });
    if (!current) return { error: 'missing' as const };
    if (current.status === 'APPROVED') return { error: 'already_approved' as const };
    const updated = await transaction.retakeRequest.update({ where: { id: current.id }, data: { status: body.data.status, reviewedAt: new Date(), reviewedByAdminId: request.authContext!.userId, reviewNote: body.data.reviewNote || null } });
    await transaction.auditLog.create({ data: { actorUserId: request.authContext!.userId, action: `RETAKE_${body.data.status}`, targetType: 'RetakeRequest', targetId: updated.id, details: { reviewNote: body.data.reviewNote ?? null } } });
    await createNotification(transaction, { userId: current.studentUserId, kind: body.data.status === 'APPROVED' ? 'RETAKE_APPROVED' : 'RETAKE_REJECTED', title: body.data.status === 'APPROVED' ? 'Retake approved' : 'Retake request declined', body: body.data.status === 'APPROVED' ? `Your request for ${current.assessment.title} was approved. Another attempt is available.` : `Your request for ${current.assessment.title} was declined.${body.data.reviewNote ? ` ${body.data.reviewNote}` : ''}`, href: '#/student', dedupeKey: `retake:${updated.id}:decision:${updated.status}` });
    return { request: updated };
  }, { isolationLevel: 'Serializable' });
  if ('error' in review) { const missing = review.error === 'missing'; response.status(missing ? 404 : 409).json({ error: { code: missing ? 'RETAKE_NOT_FOUND' : 'RETAKE_ALREADY_GRANTED', message: missing ? 'Retake request could not be found.' : 'An approved retake cannot be withdrawn after another attempt is granted.' } }); return; }
  response.json({ data: { request: review.request } });
}));
