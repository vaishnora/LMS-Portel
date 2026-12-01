import { Router } from 'express';
import argon2, { argon2id } from 'argon2';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, getStudentAccountLock, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { isProduction } from '../../config/env.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { clearAuthCookies, setAuthCookies } from '../../utils/cookies.ts';
import { createOpaqueToken, hashToken } from '../../utils/crypto.ts';
import { decryptTotpSecret, verifyTotp } from '../../utils/totp.ts';
import { adminMfaRouter } from './mfa-routes.ts';

const loginSchema = z.object({
  identifier: z.string().trim().min(3).max(254),
  password: z.string().min(1).max(128),
}).strict();

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(12).max(128),
}).strict();
const studentProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(160),
  phone: z.string().trim().max(32).optional().nullable().transform((value) => value || null),
}).strict();

const SESSION_LIFETIME_MS = 12 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

function publicUser(user: { id: string; email: string; role: 'ADMIN' | 'STUDENT'; status: 'ACTIVE' | 'DISABLED'; mustChangePassword: boolean; studentProfile?: { fullName: string; phone: string | null } | null }) {
  return { id: user.id, email: user.email, role: user.role, status: user.status, mustChangePassword: user.mustChangePassword, ...(user.studentProfile ? { studentProfile: user.studentProfile } : {}) };
}

function newSessionTokens() {
  return { sessionToken: createOpaqueToken(), csrfToken: createOpaqueToken(24) };
}

async function createSession(userId: string, tokens: { sessionToken: string; csrfToken: string }, now = new Date()) {
  await prisma.session.create({
    data: {
      userId,
      tokenHash: hashToken(tokens.sessionToken),
      csrfTokenHash: hashToken(tokens.csrfToken),
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + SESSION_LIFETIME_MS),
    },
  });
}

async function consumeLoginWindow(key: string) {
  const rows = await prisma.$queryRaw<Array<{ requestCount: number; resetAt: Date }>>`
    INSERT INTO "auth_rate_limit_windows" ("key", "request_count", "reset_at")
    VALUES (${key}, 1, NOW() + INTERVAL '15 minutes')
    ON CONFLICT ("key") DO UPDATE SET
      "request_count" = CASE
        WHEN "auth_rate_limit_windows"."reset_at" <= NOW() THEN 1
        ELSE "auth_rate_limit_windows"."request_count" + 1
      END,
      "reset_at" = CASE
        WHEN "auth_rate_limit_windows"."reset_at" <= NOW() THEN NOW() + INTERVAL '15 minutes'
        ELSE "auth_rate_limit_windows"."reset_at"
      END
    RETURNING "request_count" AS "requestCount", "reset_at" AS "resetAt"
  `;
  return rows[0];
}

const loginRateLimit = asyncHandler(async (request, response, next) => {
  const identifier = typeof request.body?.identifier === 'string' ? request.body.identifier.trim().toLowerCase().slice(0, 254) : 'missing';
  const ip = request.ip || 'unknown';
  const [ipWindow, identityWindow] = await Promise.all([
    consumeLoginWindow(hashToken(`ip:${ip}`)),
    consumeLoginWindow(hashToken(`identity:${ip}:${identifier}`)),
  ]);
  const now = Date.now();
  const blocked = (ipWindow?.requestCount ?? 0) > 60 || (identityWindow?.requestCount ?? 0) > 10;
  if (blocked) {
    const resetAt = Math.max(ipWindow?.resetAt.getTime() ?? now, identityWindow?.resetAt.getTime() ?? now);
    response.setHeader('Retry-After', String(Math.max(1, Math.ceil((resetAt - now) / 1000))));
    response.status(429).json({ error: { code: 'LOGIN_RATE_LIMITED', message: 'Too many sign-in attempts. Please wait and try again.' } });
    return;
  }
  next();
});

export const authRouter = Router();
authRouter.use('/admin/mfa', adminMfaRouter);

authRouter.post('/login', loginRateLimit, asyncHandler(async (request, response) => {
  const parsed = loginSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'Enter a valid username or email and password.' } });
    return;
  }

  const identifier = parsed.data.identifier.toLowerCase();
  const user = await prisma.user.findFirst({
    where: { OR: [{ email: identifier }, { username: identifier }] },
  });
  let passwordMatches = false;
  if (user) {
    try { passwordMatches = await argon2.verify(user.passwordHash, parsed.data.password); }
    catch { passwordMatches = false; }
  } else {
    await argon2.hash(createOpaqueToken(), { type: argon2id });
  }

  if (!user || !passwordMatches || user.status !== 'ACTIVE') {
    response.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'The sign-in details were not accepted.' } });
    return;
  }
  if (user.role === 'ADMIN' && isProduction && !user.mfaEnabled) {
    response.status(503).json({ error: { code: 'ADMIN_MFA_NOT_READY', message: 'Enable admin multi-factor sign-in before production access.' } });
    return;
  }

  if (user.role === 'ADMIN' && user.mfaEnabled) {
    if (!user.mfaSecretEncrypted) { response.status(503).json({ error: { code: 'ADMIN_MFA_CONFIGURATION_ERROR', message: 'Admin multi-factor sign-in is not configured correctly. Contact the system operator.' } }); return; }
    const challengeToken = createOpaqueToken(36);
    response.setHeader('Cache-Control', 'no-store');
    const now = new Date();
    await prisma.$transaction([
      prisma.adminMfaChallenge.deleteMany({ where: { userId: user.id, OR: [{ expiresAt: { lte: now } }, { consumedAt: { not: null } }] } }),
      prisma.adminMfaChallenge.create({ data: { userId: user.id, tokenHash: hashToken(challengeToken), expiresAt: new Date(now.getTime() + 5 * 60_000) } }),
    ]);
    response.status(200).json({ data: { mfaRequired: true, challengeToken } });
    return;
  }

  const now = new Date();
  const tokens = newSessionTokens();
  const requestId = response.locals.requestId as string | undefined;
  const sessionData = {
    userId: user.id,
    tokenHash: hashToken(tokens.sessionToken),
    csrfTokenHash: hashToken(tokens.csrfToken),
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_LIFETIME_MS),
  };
  await prisma.$transaction([
    prisma.session.create({ data: sessionData }),
    prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: now } }),
    prisma.auditLog.create({ data: {
      actorUserId: user.id,
      action: 'AUTH_LOGIN_SUCCESS',
      targetType: 'USER',
      targetId: user.id,
      requestId,
      details: { role: user.role },
    } }),
  ]);

  setAuthCookies(response, tokens.sessionToken, tokens.csrfToken, SESSION_LIFETIME_MS);
  response.status(200).json({ data: { user: publicUser(user), csrfToken: tokens.csrfToken } });
}));

authRouter.post('/login/mfa', asyncHandler(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  const parsed = z.object({ challengeToken: z.string().min(32).max(128), code: z.string().trim().min(6).max(32) }).strict().safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_MFA_REQUEST', message: 'Enter the six-digit code from your authenticator or a recovery code.' } }); return; }
  const ip = request.ip || 'unknown';
  const tokenHash = hashToken(parsed.data.challengeToken);
  const [ipWindow, challengeWindow] = await Promise.all([
    consumeLoginWindow(hashToken(`mfa-ip:${ip}`)),
    consumeLoginWindow(hashToken(`mfa-challenge:${tokenHash}`)),
  ]);
  if ((ipWindow?.requestCount ?? 0) > 60 || (challengeWindow?.requestCount ?? 0) > 8) {
    const resetAt = Math.max(ipWindow?.resetAt.getTime() ?? Date.now(), challengeWindow?.resetAt.getTime() ?? Date.now());
    response.setHeader('Retry-After', String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))));
    response.status(429).json({ error: { code: 'MFA_RATE_LIMITED', message: 'Too many verification attempts. Sign in again after waiting.' } });
    return;
  }
  const challenge = await prisma.adminMfaChallenge.findUnique({ where: { tokenHash }, include: { user: true } });
  const now = new Date();
  if (!challenge || challenge.consumedAt || challenge.expiresAt <= now || challenge.user.role !== 'ADMIN' || challenge.user.status !== 'ACTIVE' || !challenge.user.mfaEnabled || !challenge.user.mfaSecretEncrypted) {
    response.status(401).json({ error: { code: 'MFA_CHALLENGE_EXPIRED', message: 'This sign-in verification expired. Enter your password and try again.' } });
    return;
  }
  const rawCode = parsed.data.code.toUpperCase();
  const recoveryValue = rawCode.replaceAll('-', '').replaceAll(' ', '');
  const isRecovery = /^[0-9A-F]{20}$/.test(recoveryValue);
  let recoveryId: string | null = null;
  let valid = false;
  if (isRecovery) {
    const recovery = await prisma.adminMfaRecoveryCode.findUnique({ where: { tokenHash: hashToken(recoveryValue) } });
    if (recovery?.userId === challenge.userId && !recovery.usedAt) { recoveryId = recovery.id; valid = true; }
  } else {
    try { valid = verifyTotp(decryptTotpSecret(challenge.user.mfaSecretEncrypted), rawCode); }
    catch { valid = false; }
  }
  if (!valid) { response.status(401).json({ error: { code: 'MFA_CODE_REJECTED', message: 'That verification code was not accepted.' } }); return; }

  const tokens = newSessionTokens();
  const requestId = response.locals.requestId as string | undefined;
  const consumed = await prisma.$transaction(async (transaction) => {
    const challengeUpdate = await transaction.adminMfaChallenge.updateMany({ where: { id: challenge.id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
    if (challengeUpdate.count !== 1) return false;
    if (recoveryId) {
      const codeUpdate = await transaction.adminMfaRecoveryCode.updateMany({ where: { id: recoveryId, userId: challenge.userId, usedAt: null }, data: { usedAt: now } });
      if (codeUpdate.count !== 1) throw new Error('Recovery code already used.');
    }
    await transaction.session.create({ data: { userId: challenge.userId, tokenHash: hashToken(tokens.sessionToken), csrfTokenHash: hashToken(tokens.csrfToken), lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_LIFETIME_MS) } });
    await transaction.user.update({ where: { id: challenge.userId }, data: { lastLoginAt: now } });
    await transaction.auditLog.create({ data: { actorUserId: challenge.userId, action: recoveryId ? 'AUTH_LOGIN_MFA_RECOVERY' : 'AUTH_LOGIN_MFA_SUCCESS', targetType: 'USER', targetId: challenge.userId, requestId, details: {} } });
    return true;
  });
  if (!consumed) { response.status(401).json({ error: { code: 'MFA_CHALLENGE_EXPIRED', message: 'This sign-in verification has already been used. Sign in again.' } }); return; }
  setAuthCookies(response, tokens.sessionToken, tokens.csrfToken, SESSION_LIFETIME_MS);
  response.status(200).json({ data: { user: publicUser(challenge.user), csrfToken: tokens.csrfToken } });
}));

authRouter.get('/me', authenticateSession, asyncHandler(async (request, response) => {
  const context = request.authContext!;
  const user = await prisma.user.findUnique({ where: { id: context.userId }, include: { studentProfile: true } });
  if (!user) {
    response.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Sign in to continue.' } });
    return;
  }
  const lock = user.role === 'STUDENT' ? await getStudentAccountLock(user.id) : null;
  response.status(200).json({ data: {
    user: publicUser(user),
    accountLocked: Boolean(lock),
    lockReason: lock?.reason ?? null,
    causeAssignmentId: lock?.triggerAssignmentId ?? null,
  } });
}));

authRouter.put('/student/profile', authenticateSession, requireCsrf, requireAccountAccess, requireRole('STUDENT'), requirePasswordChangeComplete, asyncHandler(async (request, response) => {
  const parsed = studentProfileSchema.safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_STUDENT_PROFILE', message: 'Enter a name with at least 2 characters and a phone number under 32 characters.' } }); return; }
  const userId = request.authContext!.userId;
  const profile = await prisma.$transaction(async (transaction) => {
    const updated = await transaction.studentProfile.upsert({
      where: { userId },
      create: { userId, fullName: parsed.data.fullName, phone: parsed.data.phone },
      update: { fullName: parsed.data.fullName, phone: parsed.data.phone },
      select: { fullName: true, phone: true },
    });
    await transaction.auditLog.create({ data: { actorUserId: userId, action: 'STUDENT_SELF_PROFILE_UPDATED', targetType: 'USER', targetId: userId, requestId: response.locals.requestId as string | undefined, details: { nameUpdated: true, phoneUpdated: true } } });
    return updated;
  });
  response.json({ data: { profile } });
}));

authRouter.post('/logout', authenticateSession, requireCsrf, asyncHandler(async (request, response) => {
  const context = request.authContext!;
  const now = new Date();
  await prisma.$transaction([
    prisma.session.updateMany({ where: { id: context.sessionId, revokedAt: null }, data: { revokedAt: now } }),
    prisma.auditLog.create({ data: {
      actorUserId: context.userId,
      action: 'AUTH_LOGOUT',
      targetType: 'USER',
      targetId: context.userId,
      requestId: response.locals.requestId as string | undefined,
      details: {},
    } }),
  ]);
  clearAuthCookies(response);
  response.status(204).end();
}));

authRouter.post('/change-password', authenticateSession, requireCsrf, requireAccountAccess, asyncHandler(async (request, response) => {
  const parsed = changePasswordSchema.safeParse(request.body);
  if (!parsed.success) {
    response.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'New password must contain at least 12 characters.' } });
    return;
  }
  const context = request.authContext!;
  const user = await prisma.user.findUnique({ where: { id: context.userId } });
  if (!user || !(await argon2.verify(user.passwordHash, parsed.data.currentPassword))) {
    response.status(400).json({ error: { code: 'CURRENT_PASSWORD_REJECTED', message: 'The current password was not accepted.' } });
    return;
  }
  if (parsed.data.currentPassword === parsed.data.newPassword) {
    response.status(400).json({ error: { code: 'PASSWORD_UNCHANGED', message: 'Choose a new password that differs from the current password.' } });
    return;
  }

  const passwordHash = await argon2.hash(parsed.data.newPassword, { type: argon2id });
  const tokens = newSessionTokens();
  const now = new Date();
  const newSession = {
    userId: user.id,
    tokenHash: hashToken(tokens.sessionToken),
    csrfTokenHash: hashToken(tokens.csrfToken),
    lastSeenAt: now,
    expiresAt: new Date(now.getTime() + SESSION_LIFETIME_MS),
  };
  await prisma.$transaction(async (transaction) => {
    await transaction.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false } });
    await transaction.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: now } });
    await transaction.session.create({ data: newSession });
    await transaction.auditLog.create({ data: {
      actorUserId: user.id,
      action: 'AUTH_PASSWORD_CHANGED',
      targetType: 'USER',
      targetId: user.id,
      requestId: response.locals.requestId as string | undefined,
      details: {},
    } });
  });
  setAuthCookies(response, tokens.sessionToken, tokens.csrfToken, SESSION_LIFETIME_MS);
  response.status(200).json({ data: { user: publicUser({ ...user, mustChangePassword: false }), csrfToken: tokens.csrfToken } });
}));
