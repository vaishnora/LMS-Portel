import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.ts';
import { prisma } from '../../config/prisma.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { hashToken } from '../../utils/crypto.ts';
import { createRazorpayPaymentLink, paymentReturnUrl } from './gateway.ts';

export const publicEnrollmentRouter = Router();
const enrollmentSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  phone: z.string().trim().min(7).max(32),
  courseId: z.string().uuid(),
  durationMonths: z.number().int().refine((value) => [1, 2, 3, 6, 12, 24, 36].includes(value), 'Select a valid access period.'),
}).strict();
const orderIdSchema = z.string().uuid();

async function limitPublicPaymentCreation(ip: string): Promise<boolean> {
  const key = hashToken(`public-payment:${ip}`);
  const rows = await prisma.$queryRaw<Array<{ requestCount: number }>>`
    INSERT INTO "auth_rate_limit_windows" ("key", "request_count", "reset_at")
    VALUES (${key}, 1, NOW() + INTERVAL '15 minutes')
    ON CONFLICT ("key") DO UPDATE SET
      "request_count" = CASE WHEN "auth_rate_limit_windows"."reset_at" <= NOW() THEN 1 ELSE "auth_rate_limit_windows"."request_count" + 1 END,
      "reset_at" = CASE WHEN "auth_rate_limit_windows"."reset_at" <= NOW() THEN NOW() + INTERVAL '15 minutes' ELSE "auth_rate_limit_windows"."reset_at" END
    RETURNING "request_count" AS "requestCount"
  `;
  return (rows[0]?.requestCount ?? 0) > 15;
}

publicEnrollmentRouter.get('/courses', asyncHandler(async (_request, response) => {
  const courses = await prisma.course.findMany({
    where: { status: 'PUBLISHED' },
    orderBy: [{ title: 'asc' }, { id: 'asc' }],
    select: { id: true, title: true, description: true, feeMinor: true, currency: true },
    take: 100,
  });
  response.setHeader('Cache-Control', 'no-store');
  response.json({ data: { courses: courses.map(({ feeMinor, ...course }) => ({ ...course, monthlyFeeMinor: feeMinor?.toString() ?? null })) } });
}));

publicEnrollmentRouter.post('/', asyncHandler(async (request, response) => {
  if (await limitPublicPaymentCreation(request.ip || 'unknown')) {
    response.status(429).json({ error: { code: 'ENROLLMENT_RATE_LIMITED', message: 'Too many payment requests. Please wait a little and try again.' } });
    return;
  }
  const parsed = enrollmentSchema.safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_ENROLLMENT', message: 'Enter your name, email, course and access period.' } }); return; }
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET || !env.RAZORPAY_WEBHOOK_SECRET) {
    response.status(503).json({ error: { code: 'PAYMENTS_UNAVAILABLE', message: 'Online payments are not available yet. Please contact the institute.' } });
    return;
  }
  const [course, existingUser, admin] = await Promise.all([
    prisma.course.findUnique({ where: { id: parsed.data.courseId }, select: { id: true, title: true, status: true, feeMinor: true, currency: true } }),
    prisma.user.findUnique({ where: { email: parsed.data.email }, select: { role: true, status: true } }),
    prisma.user.findFirst({ where: { role: 'ADMIN', status: 'ACTIVE' }, orderBy: { createdAt: 'asc' }, select: { id: true } }),
  ]);
  if (!course || course.status !== 'PUBLISHED' || course.feeMinor === null || course.feeMinor < 100n) {
    response.status(409).json({ error: { code: 'COURSE_UNAVAILABLE', message: 'This course is not available for enrollment right now.' } });
    return;
  }
  if (existingUser && (existingUser.role !== 'STUDENT' || existingUser.status !== 'ACTIVE')) {
    response.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'This email cannot be used for a new enrollment. Contact the institute administrator.' } });
    return;
  }
  if (!admin) { response.status(503).json({ error: { code: 'ENROLLMENT_UNAVAILABLE', message: 'Student enrollment is not available yet. Please contact the institute.' } }); return; }

  const orderId = randomUUID();
  const referenceId = `vn-${orderId.replaceAll('-', '')}`;
  const amountMinor = course.feeMinor * BigInt(parsed.data.durationMonths);
  const expiresAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  const order = await prisma.enrollmentOrder.create({ data: {
    id: orderId, referenceId, fullName: parsed.data.fullName, email: parsed.data.email, phone: parsed.data.phone,
    courseId: course.id, durationMonths: parsed.data.durationMonths, amountMinor, currency: course.currency,
    expiresAt, createdByAdminId: admin.id,
  } });
  const gateway = await createRazorpayPaymentLink({
    amountMinor, callbackUrl: paymentReturnUrl(orderId),
    customer: { name: parsed.data.fullName, email: parsed.data.email, contact: parsed.data.phone },
    description: `${course.title} · ${parsed.data.durationMonths} month${parsed.data.durationMonths === 1 ? '' : 's'} access`,
    expiresAt, orderId, referenceId,
  });
  await prisma.enrollmentOrder.update({ where: { id: order.id }, data: { paymentLinkId: gateway.id, paymentUrl: gateway.shortUrl } });
  response.status(201).json({ data: { order: { orderId, paymentUrl: gateway.shortUrl, amountMinor: amountMinor.toString(), currency: course.currency, durationMonths: parsed.data.durationMonths, courseTitle: course.title } } });
}));

publicEnrollmentRouter.get('/:orderId/status', asyncHandler(async (request, response) => {
  const parsed = orderIdSchema.safeParse(request.params.orderId);
  if (!parsed.success) { response.status(404).json({ error: { code: 'PAYMENT_NOT_FOUND', message: 'Payment could not be found.' } }); return; }
  const order = await prisma.enrollmentOrder.findUnique({ where: { id: parsed.data }, select: { status: true, paidAt: true } });
  if (!order) { response.status(404).json({ error: { code: 'PAYMENT_NOT_FOUND', message: 'Payment could not be found.' } }); return; }
  response.setHeader('Cache-Control', 'no-store');
  response.json({ data: { status: order.status, paidAt: order.paidAt } });
}));
