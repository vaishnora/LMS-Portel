import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router, type Request } from 'express';
import argon2, { argon2id } from 'argon2';
import { z } from 'zod';
import { env } from '../../config/env.ts';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { createOpaqueToken } from '../../utils/crypto.ts';
import { createNotification } from '../notifications/service.ts';

export const paymentAdminRouter = Router();
paymentAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);

const createSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  phone: z.string().trim().max(32).optional(),
  courseId: z.string().uuid(),
  durationMonths: z.number().int().min(1).max(36),
  amountRupees: z.number().finite().int().min(1).max(1000000),
}).strict();
function addCalendarMonths(start: Date, months: number): Date {
  const end = new Date(start);
  const day = end.getUTCDate();
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
  end.setUTCDate(Math.min(day, lastDay));
  return end;
}

function publicOrder(order: { id: string; fullName: string; email: string; phone: string | null; durationMonths: number; amountMinor: bigint; currency: string; status: string; paymentUrl: string | null; createdAt: Date; expiresAt: Date | null; paidAt: Date | null; studentUserId?: string | null; course: { id: string; title: string } }) {
  return { id: order.id, fullName: order.fullName, email: order.email, phone: order.phone, durationMonths: order.durationMonths, amountMinor: order.amountMinor.toString(), currency: order.currency, status: order.status, paymentUrl: order.paymentUrl, createdAt: order.createdAt, expiresAt: order.expiresAt, paidAt: order.paidAt, studentUserId: order.studentUserId ?? null, course: order.course };
}

paymentAdminRouter.get('/', asyncHandler(async (_request, response) => {
  const orders = await prisma.enrollmentOrder.findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100, include: { course: { select: { id: true, title: true } } } });
  response.json({ data: { orders: orders.map(publicOrder) } });
}));

paymentAdminRouter.get('/summary', asyncHandler(async (_request, response) => {
  const [total, pending, completed, paidNeedsReview, collected] = await Promise.all([
    prisma.enrollmentOrder.count(),
    prisma.enrollmentOrder.count({ where: { status: 'OPEN' } }),
    prisma.enrollmentOrder.count({ where: { status: 'COMPLETED' } }),
    prisma.enrollmentOrder.count({ where: { status: 'PAID' } }),
    prisma.payment.aggregate({ where: { status: 'APPROVED', currency: 'INR' }, _sum: { amountMinor: true }, _count: { _all: true } }),
  ]);
  response.json({ data: { total, pending, completed, paidNeedsReview, collectedMinor: (collected._sum.amountMinor ?? 0n).toString(), approvedPayments: collected._count._all } });
}));

paymentAdminRouter.post('/', requireCsrf, asyncHandler(async (request, response) => {
  const parsed = createSchema.safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_PAYMENT_ORDER', message: 'Enter the student details, published course, access months, and a whole-rupee amount.' } }); return; }
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.RAZORPAY_WEBHOOK_SECRET) {
    response.status(503).json({ error: { code: 'RAZORPAY_NOT_CONFIGURED', message: 'Razorpay keys and webhook secret must be configured before creating live payment links.' } }); return;
  }
  const course = await prisma.course.findUnique({ where: { id: parsed.data.courseId }, select: { id: true, title: true, status: true } });
  if (!course || course.status !== 'PUBLISHED') { response.status(409).json({ error: { code: 'COURSE_NOT_PUBLISHED', message: 'Publish the selected course before creating a payment link.' } }); return; }
  const existingAccount = await prisma.user.findUnique({ where: { email: parsed.data.email }, select: { id: true } });
  if (existingAccount) { response.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'This email already has an account. Use the existing student record and Course access page.' } }); return; }

  const orderId = randomUUID();
  const referenceId = `vn-${orderId.replaceAll('-', '')}`;
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  const amountMinor = BigInt(parsed.data.amountRupees * 100);
  const created = await prisma.enrollmentOrder.create({ data: {
    id: orderId, referenceId, fullName: parsed.data.fullName, email: parsed.data.email, phone: parsed.data.phone || null,
    courseId: course.id, durationMonths: parsed.data.durationMonths, amountMinor, expiresAt,
    createdByAdminId: request.authContext!.userId,
  } });

  try {
    const auth = Buffer.from(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`).toString('base64');
    const gatewayResponse = await fetch('https://api.razorpay.com/v1/payment_links', {
      method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: Number(amountMinor), currency: 'INR', accept_partial: false, reference_id: referenceId,
        description: `${course.title} · ${parsed.data.durationMonths} month${parsed.data.durationMonths === 1 ? '' : 's'} access`,
        customer: { name: parsed.data.fullName, email: parsed.data.email, contact: parsed.data.phone || undefined },
        expire_by: Math.floor(expiresAt.getTime() / 1000), notify: { sms: false, email: false }, reminder_enable: false,
        notes: { enrollment_order_id: orderId } }),
      signal: AbortSignal.timeout(12_000),
    });
    const gateway = await gatewayResponse.json() as { id?: string; short_url?: string; error?: { description?: string } };
    if (!gatewayResponse.ok || !gateway.id || !gateway.short_url) throw new Error(gateway.error?.description || 'Razorpay did not return a payment link.');
    const order = await prisma.enrollmentOrder.update({ where: { id: created.id }, data: { paymentLinkId: gateway.id, paymentUrl: gateway.short_url }, include: { course: { select: { id: true, title: true } } } });
    await prisma.auditLog.create({ data: { actorUserId: request.authContext!.userId, action: 'payment_link.created', targetType: 'EnrollmentOrder', targetId: order.id, requestId: response.locals.requestId as string | undefined, details: { referenceId, amountMinor: amountMinor.toString(), courseId: course.id, durationMonths: parsed.data.durationMonths } } });
    response.status(201).json({ data: { order: publicOrder(order) } });
  } catch (error) {
    // Keep the reference row if the gateway request has an uncertain outcome; a signed webhook can still reconcile it.
    throw error;
  }
}));

type WebhookRequest = Request & { body: Buffer };
export const razorpayWebhookHandler = asyncHandler(async (request, response) => {
  if (!env.RAZORPAY_WEBHOOK_SECRET || !Buffer.isBuffer(request.body)) { response.status(503).send('Webhook is not configured'); return; }
  const signature = request.get('x-razorpay-signature') ?? '';
  const expected = createHmac('sha256', env.RAZORPAY_WEBHOOK_SECRET).update((request as WebhookRequest).body).digest('hex');
  const actualBuffer = Buffer.from(signature, 'hex');
  const expectedBuffer = Buffer.from(expected, 'hex');
  if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) { response.status(401).send('Invalid signature'); return; }

  const eventId = request.get('x-razorpay-event-id');
  if (!eventId || eventId.length > 100) { response.status(400).send('Missing event id'); return; }
  let payload: { event?: string; payload?: { payment_link?: { entity?: { id?: string; reference_id?: string; status?: string; amount?: number; amount_paid?: number; currency?: string; payment_id?: string } } } };
  try { payload = JSON.parse((request as WebhookRequest).body.toString('utf8')) as typeof payload; }
  catch { response.status(400).send('Invalid JSON'); return; }
  if (payload.event === 'payment_link.paid') {
    const link = payload.payload?.payment_link?.entity;
    if (link?.id && link.reference_id && Number.isSafeInteger(link.amount) && Number.isSafeInteger(link.amount_paid) && link.status === 'paid' && link.amount === link.amount_paid && link.currency === 'INR') {
      await prisma.$transaction(async (transaction) => {
        await transaction.razorpayWebhookEvent.create({ data: { id: eventId, event: payload.event! } }).catch((error: unknown) => {
          if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') return;
          throw error;
        });
        const order = await transaction.enrollmentOrder.findFirst({ where: {
          referenceId: link.reference_id, amountMinor: BigInt(link.amount ?? 0), currency: 'INR', status: 'OPEN',
          OR: [{ paymentLinkId: null }, { paymentLinkId: link.id }],
        }, include: { course: { select: { id: true, title: true } } } });
        if (!order) return;
        const paidAt = new Date();
        const existingUser = await transaction.user.findUnique({ where: { email: order.email }, select: { id: true, role: true, status: true } });
        if (existingUser && (existingUser.role !== 'STUDENT' || existingUser.status !== 'ACTIVE')) {
          await transaction.enrollmentOrder.update({ where: { id: order.id }, data: { paymentLinkId: link.id, status: 'PAID', razorpayPaymentId: link.payment_id ?? null, paidAt } });
          return;
        }

        const student = existingUser ?? await transaction.user.create({ data: {
          email: order.email,
          passwordHash: await argon2.hash(createOpaqueToken(36), { type: argon2id }),
          role: 'STUDENT', status: 'ACTIVE', mustChangePassword: false, createdByAdminId: order.createdByAdminId,
          studentProfile: { create: { fullName: order.fullName, phone: order.phone } },
        }, select: { id: true, role: true, status: true } });

        const sameCourse = await transaction.courseAssignment.findFirst({ where: { studentUserId: student.id, courseId: order.courseId, accessStatus: 'ACTIVE', expiresAt: { gt: paidAt } }, orderBy: { expiresAt: 'desc' } });
        let assignment;
        if (sameCourse) {
          const expiresAt = addCalendarMonths(sameCourse.expiresAt, order.durationMonths);
          const durationMonths = (sameCourse.durationMonths ?? 0) + order.durationMonths;
          const durationDays = Math.ceil((expiresAt.getTime() - sameCourse.startDate.getTime()) / 86_400_000);
          assignment = await transaction.courseAssignment.update({ where: { id: sameCourse.id }, data: {
            expiresAt, durationMonths, durationDays, agreedFeeMinor: sameCourse.agreedFeeMinor + order.amountMinor,
          } });
        } else {
          const expired = await transaction.courseAssignment.findMany({ where: { studentUserId: student.id, accessStatus: 'ACTIVE', expiresAt: { lte: paidAt } }, orderBy: { expiresAt: 'asc' }, select: { id: true } });
          if (expired.length) await transaction.courseAssignment.updateMany({ where: { id: { in: expired.map((item) => item.id) }, accessStatus: 'ACTIVE' }, data: { accessStatus: 'EXPIRED' } });
          let activeLock = await transaction.accountLock.findUnique({ where: { activeKey: student.id } });
          if (expired.length && !activeLock) {
            const trigger = expired[0]!;
            activeLock = await transaction.accountLock.create({ data: { studentUserId: student.id, triggerAssignmentId: trigger.id, activeKey: student.id, reason: 'COURSE_ASSIGNMENT_EXPIRED' } });
            await transaction.accessEvent.create({ data: { studentUserId: student.id, assignmentId: trigger.id, actorUserId: order.createdByAdminId, type: 'ACCOUNT_LOCKED', reason: 'Expired access was reconciled while processing a paid enrollment.' } });
          }
          const expiresAt = addCalendarMonths(paidAt, order.durationMonths);
          const durationDays = Math.ceil((expiresAt.getTime() - paidAt.getTime()) / 86_400_000);
          assignment = await transaction.courseAssignment.create({ data: {
            studentUserId: student.id, courseId: order.courseId, assignedByAdminId: order.createdByAdminId,
            startDate: paidAt, durationDays, durationMonths: order.durationMonths, expiresAt,
            agreedFeeMinor: order.amountMinor, currency: order.currency, renewedFromId: activeLock?.triggerAssignmentId ?? null,
          } });
          if (activeLock) {
            await transaction.accountLock.update({ where: { id: activeLock.id }, data: { activeKey: null, status: 'RESOLVED', resolvedAt: paidAt, resolvedByAdminId: order.createdByAdminId } });
            await transaction.accessEvent.create({ data: { studentUserId: student.id, assignmentId: assignment.id, actorUserId: order.createdByAdminId, type: 'ACCOUNT_UNLOCKED', reason: 'A paid enrollment renewed the student account.' } });
          }
        }
        const payment = await transaction.payment.create({ data: {
          studentUserId: student.id, assignmentId: assignment.id, recordedByAdminId: order.createdByAdminId,
          amountMinor: order.amountMinor, currency: order.currency, status: 'APPROVED',
          reference: link.payment_id ?? link.id, receivedAt: paidAt, reviewedAt: paidAt, reviewedByAdminId: order.createdByAdminId,
        } });
        await transaction.enrollmentOrder.update({ where: { id: order.id }, data: {
          paymentLinkId: link.id, status: 'COMPLETED', razorpayPaymentId: link.payment_id ?? null, paidAt,
          activatedAt: paidAt, studentUserId: student.id, assignmentId: assignment.id,
        } });
        await transaction.auditLog.create({ data: {
          actorUserId: order.createdByAdminId, action: 'payment.enrollment_completed', targetType: 'EnrollmentOrder', targetId: order.id,
          details: { studentUserId: student.id, assignmentId: assignment.id, paymentId: payment.id, durationMonths: order.durationMonths },
        } });
        await createNotification(transaction, { userId: order.createdByAdminId, kind: 'PAYMENT_CONFIRMED', title: 'Payment received', body: `${order.fullName} paid for ${order.course.title}. Student access is active.`, href: '#/payments', dedupeKey: `payment:${order.id}:admin` });
        await createNotification(transaction, { userId: student.id, kind: 'COURSE_ACCESS', title: 'Course access is ready', body: `Your access to ${order.course.title} is active.`, href: '#/student/course/' + assignment.id, dedupeKey: `payment:${order.id}:student` });
      }, { isolationLevel: 'Serializable' });
    } else {
      await prisma.razorpayWebhookEvent.create({ data: { id: eventId, event: payload.event } }).catch((error: unknown) => {
        if (!(error && typeof error === 'object' && 'code' in error && error.code === 'P2002')) throw error;
      });
    }
  } else {
    await prisma.razorpayWebhookEvent.create({ data: { id: eventId, event: payload.event ?? 'unknown' } }).catch((error: unknown) => {
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'P2002')) throw error;
    });
  }
  response.status(200).json({ received: true });
});
