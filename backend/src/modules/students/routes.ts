import { Router } from 'express';
import argon2, { argon2id } from 'argon2';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';

export const studentAdminRouter = Router();
studentAdminRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);

const listSchema = z.object({ q: z.string().trim().max(100).optional(), cursor: z.string().uuid().optional() }).strict();
const createSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  phone: z.string().trim().max(32).optional(),
  temporaryPassword: z.string().min(12).max(128),
}).strict();
const updateSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  phone: z.string().trim().max(32).nullable(),
}).strict();
const statusSchema = z.object({ status: z.enum(['ACTIVE', 'DISABLED']) }).strict();
const credentialSchema = z.object({ temporaryPassword: z.string().min(12).max(128) }).strict();
const PAGE_SIZE = 25;

studentAdminRouter.get('/', asyncHandler(async (request, response) => {
  const parsed = listSchema.safeParse(request.query);
  if (!parsed.success) {
    response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Search or page cursor is invalid.' } });
    return;
  }
  const { q, cursor } = parsed.data;
  const where = {
    role: 'STUDENT' as const,
    ...(q ? { OR: [
      { email: { contains: q, mode: 'insensitive' as const } },
      { studentProfile: { is: { fullName: { contains: q, mode: 'insensitive' as const } } } },
    ] } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take: PAGE_SIZE + 1,
      select: { id: true, email: true, status: true, createdAt: true, studentProfile: { select: { fullName: true, phone: true } } },
    }),
    prisma.user.count({ where }),
  ]);
  const hasMore = rows.length > PAGE_SIZE;
  const students = rows.slice(0, PAGE_SIZE);
  response.json({ data: { students, total, nextCursor: hasMore ? students[students.length - 1]?.id ?? null : null } });
}));

studentAdminRouter.post('/', requireCsrf, asyncHandler(async (request, response) => {
  const parsed = createSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: { code: 'INVALID_STUDENT', message: 'Enter a name, valid email, optional phone number, and a password of at least 12 characters.' } });
    return;
  }
  const temporaryPassword = parsed.data.temporaryPassword;
  const passwordHash = await argon2.hash(temporaryPassword, { type: argon2id });
  const actor = request.authContext!;
  try {
    const student = await prisma.$transaction(async (transaction) => {
      const created = await transaction.user.create({
        data: {
          email: parsed.data.email,
          passwordHash,
          role: 'STUDENT',
          mustChangePassword: false,
          studentProfile: { create: { fullName: parsed.data.fullName, phone: parsed.data.phone || null } },
        },
        select: { id: true, email: true, status: true, createdAt: true, studentProfile: { select: { fullName: true, phone: true } } },
      });
      await transaction.auditLog.create({ data: {
        actorUserId: actor.userId,
        action: 'student.created',
        targetType: 'User',
        targetId: created.id,
        requestId: response.locals.requestId as string | undefined,
        details: { email: created.email, fullName: created.studentProfile?.fullName ?? '' },
      } });
      return created;
    }, { isolationLevel: 'Serializable' });
    response.status(201).json({ data: { student, temporaryPassword } });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') {
      response.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'An account already uses this email address.' } });
      return;
    }
    throw error;
  }
}));

studentAdminRouter.patch('/:studentId', requireCsrf, asyncHandler(async (request, response) => {
  const id = z.string().uuid().safeParse(request.params.studentId);
  const parsed = updateSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_STUDENT', message: 'Enter valid student details.' } }); return; }
  const actor = request.authContext!;
  try {
    const student = await prisma.$transaction(async (transaction) => {
      const existing = await transaction.user.findFirst({ where: { id: id.data, role: 'STUDENT' }, select: { id: true, email: true } });
      if (!existing) return null;
      const updated = await transaction.user.update({ where: { id: existing.id }, data: { email: parsed.data.email, studentProfile: { update: { fullName: parsed.data.fullName, phone: parsed.data.phone || null } } }, select: { id: true, email: true, status: true, createdAt: true, studentProfile: { select: { fullName: true, phone: true } } } });
      if (existing.email !== updated.email) await transaction.session.updateMany({ where: { userId: id.data, revokedAt: null }, data: { revokedAt: new Date() } });
      await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'student.updated', targetType: 'User', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { email: updated.email, fullName: updated.studentProfile?.fullName ?? '' } } });
      return updated;
    }, { isolationLevel: 'Serializable' });
    if (!student) { response.status(404).json({ error: { code: 'STUDENT_NOT_FOUND', message: 'Student account could not be found.' } }); return; }
    response.json({ data: { student } });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'P2002') { response.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'Another account already uses this email address.' } }); return; }
    throw error;
  }
}));

studentAdminRouter.patch('/:studentId/status', requireCsrf, asyncHandler(async (request, response) => {
  const id = z.string().uuid().safeParse(request.params.studentId);
  const parsed = statusSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_STUDENT_STATUS', message: 'Student status is invalid.' } }); return; }
  const actor = request.authContext!;
  const student = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.user.findFirst({ where: { id: id.data, role: 'STUDENT' }, select: { id: true, status: true } });
    if (!existing) return null;
    const updated = await transaction.user.update({ where: { id: id.data }, data: { status: parsed.data.status }, select: { id: true, email: true, status: true, createdAt: true, studentProfile: { select: { fullName: true, phone: true } } } });
    if (parsed.data.status === 'DISABLED') await transaction.session.updateMany({ where: { userId: id.data, revokedAt: null }, data: { revokedAt: new Date() } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: `student.status_${parsed.data.status.toLowerCase()}`, targetType: 'User', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { previousStatus: existing.status, status: parsed.data.status } } });
    return updated;
  }, { isolationLevel: 'Serializable' });
  if (!student) { response.status(404).json({ error: { code: 'STUDENT_NOT_FOUND', message: 'Student account could not be found.' } }); return; }
  response.json({ data: { student } });
}));

studentAdminRouter.post('/:studentId/credentials', requireCsrf, asyncHandler(async (request, response) => {
  const id = z.string().uuid().safeParse(request.params.studentId);
  const parsed = credentialSchema.safeParse(request.body);
  if (!id.success || !parsed.success) { response.status(400).json({ error: { code: 'INVALID_CREDENTIAL', message: 'Enter a password of at least 12 characters.' } }); return; }
  const actor = request.authContext!;
  const passwordHash = await argon2.hash(parsed.data.temporaryPassword, { type: argon2id });
  const changed = await prisma.$transaction(async (transaction) => {
    const existing = await transaction.user.findFirst({ where: { id: id.data, role: 'STUDENT' }, select: { id: true } });
    if (!existing) return false;
    await transaction.user.update({ where: { id: id.data }, data: { passwordHash, mustChangePassword: false } });
    await transaction.session.updateMany({ where: { userId: id.data, revokedAt: null }, data: { revokedAt: new Date() } });
    await transaction.auditLog.create({ data: { actorUserId: actor.userId, action: 'student.credentials_reset', targetType: 'User', targetId: id.data, requestId: response.locals.requestId as string | undefined, details: { mustChangePassword: false } } });
    return true;
  }, { isolationLevel: 'Serializable' });
  if (!changed) { response.status(404).json({ error: { code: 'STUDENT_NOT_FOUND', message: 'Student account could not be found.' } }); return; }
  response.status(204).end();
}));
