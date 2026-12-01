import type { RequestHandler } from 'express';
import { prisma } from '../config/prisma.ts';
import { csrfCookieName, readCookie, sessionCookieName } from '../utils/cookies.ts';
import { hashToken, safeEqual } from '../utils/crypto.ts';
import { asyncHandler } from '../utils/async-handler.ts';

const ABSOLUTE_SESSION_MS = 12 * 60 * 60 * 1000;
const IDLE_SESSION_MS = 30 * 60 * 1000;
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export const authenticateSession: RequestHandler = asyncHandler(async (request, response, next) => {
  const rawToken = readCookie(request.headers.cookie, sessionCookieName);
  if (!rawToken) {
    response.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in to continue.' } });
    return;
  }

  const session = await prisma.session.findUnique({
    where: { tokenHash: hashToken(rawToken) },
    include: { user: true },
  });
  const now = new Date();
  const isIdle = session && now.getTime() - session.lastSeenAt.getTime() > IDLE_SESSION_MS;
  if (!session || session.revokedAt || session.expiresAt <= now || isIdle) {
    if (session && !session.revokedAt) {
      await prisma.session.update({ where: { id: session.id }, data: { revokedAt: now } });
    }
    response.status(401).json({ error: { code: 'SESSION_EXPIRED', message: 'Your session ended. Please sign in again.' } });
    return;
  }

  if (now.getTime() - session.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) {
    await prisma.session.updateMany({
      where: { id: session.id, revokedAt: null },
      data: { lastSeenAt: now },
    });
  }

  request.authContext = {
    userId: session.user.id,
    email: session.user.email,
    role: session.user.role,
    status: session.user.status,
    mustChangePassword: session.user.mustChangePassword,
    sessionId: session.id,
    csrfTokenHash: session.csrfTokenHash,
  };
  next();
});

export const requireCsrf: RequestHandler = (request, response, next) => {
  const context = request.authContext;
  const cookieToken = readCookie(request.headers.cookie, csrfCookieName);
  const headerToken = request.get('x-csrf-token');
  if (!context || !cookieToken || !headerToken || !safeEqual(cookieToken, headerToken) || !safeEqual(hashToken(headerToken), context.csrfTokenHash)) {
    response.status(403).json({ error: { code: 'CSRF_REJECTED', message: 'Request verification failed. Refresh and try again.' } });
    return;
  }
  next();
};

async function findOrCreateExpiryLock(userId: string) {
  const existing = await prisma.accountLock.findUnique({ where: { activeKey: userId } });
  if (existing) return existing;

  const now = new Date();
  const expiredAssignment = await prisma.courseAssignment.findFirst({
    where: { studentUserId: userId, accessStatus: 'ACTIVE', expiresAt: { lte: now } },
    orderBy: { expiresAt: 'asc' },
    select: { id: true },
  });
  if (!expiredAssignment) return null;

  try {
    await prisma.$transaction(async (transaction) => {
      await transaction.$queryRaw`SELECT pg_advisory_xact_lock(42011, 901)`;
      const stillActive = await transaction.courseAssignment.updateMany({
        where: { id: expiredAssignment.id, accessStatus: 'ACTIVE', expiresAt: { lte: now } },
        data: { accessStatus: 'EXPIRED' },
      });
      if (stillActive.count === 0) return;

      await transaction.accountLock.create({
        data: {
          studentUserId: userId,
          triggerAssignmentId: expiredAssignment.id,
          activeKey: userId,
          reason: 'COURSE_ASSIGNMENT_EXPIRED',
        },
      });
      await transaction.accessEvent.create({
        data: {
          studentUserId: userId,
          assignmentId: expiredAssignment.id,
          type: 'ACCOUNT_LOCKED',
          reason: 'A course assignment expired; the full student account was locked.',
        },
      });
    });
  } catch (error) {
    const concurrentLock = await prisma.accountLock.findUnique({ where: { activeKey: userId } });
    if (!concurrentLock) throw error;
  }
  return prisma.accountLock.findUnique({ where: { activeKey: userId } });
}

export const getStudentAccountLock = findOrCreateExpiryLock;

export const requireAccountAccess: RequestHandler = asyncHandler(async (request, response, next) => {
  const context = request.authContext;
  if (!context) {
    response.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in to continue.' } });
    return;
  }
  if (context.status !== 'ACTIVE') {
    response.status(423).json({ error: { code: 'ACCOUNT_DISABLED', message: 'This account is currently unavailable. Contact the institute administrator.' } });
    return;
  }
  if (context.role === 'STUDENT') {
    const lock = await findOrCreateExpiryLock(context.userId);
    if (lock) {
      response.status(423).json({
        error: {
          code: 'ACCOUNT_LOCKED',
          message: 'Course access has expired. Contact the institute administrator to restore access.',
          causeAssignmentId: lock.triggerAssignmentId,
        },
      });
      return;
    }
  }
  next();
});

export function requireRole(...allowedRoles: Array<'ADMIN' | 'STUDENT'>): RequestHandler {
  return (request, response, next) => {
    const context = request.authContext;
    if (!context) {
      response.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in to continue.' } });
      return;
    }
    if (!allowedRoles.includes(context.role)) {
      response.status(403).json({ error: { code: 'FORBIDDEN', message: 'You do not have permission to perform this action.' } });
      return;
    }
    next();
  };
}

export const requirePasswordChangeComplete: RequestHandler = (request, response, next) => {
  next();
};
