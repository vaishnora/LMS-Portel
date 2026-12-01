import { Router } from 'express';
import argon2 from 'argon2';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete, requireRole } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';
import { hashToken } from '../../utils/crypto.ts';
import { createRecoveryCode, createTotpSecret, decryptTotpSecret, encryptTotpSecret, makeOtpAuthUri, verifyTotp } from '../../utils/totp.ts';

export const adminMfaRouter = Router();
adminMfaRouter.use(authenticateSession, requireAccountAccess, requireRole('ADMIN'), requirePasswordChangeComplete);

adminMfaRouter.get('/status', asyncHandler(async (request, response) => {
  const userId = request.authContext!.userId;
  const [user, recoveryCodesRemaining] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { email: true, mfaEnabled: true, mfaSecretEncrypted: true } }),
    prisma.adminMfaRecoveryCode.count({ where: { userId, usedAt: null } }),
  ]);
  if (!user) { response.status(404).json({ error: { code: 'ACCOUNT_NOT_FOUND', message: 'Admin account was not found.' } }); return; }
  response.json({ data: { enabled: user.mfaEnabled, enrollmentPending: Boolean(user.mfaSecretEncrypted && !user.mfaEnabled), recoveryCodesRemaining } });
}));

adminMfaRouter.post('/setup', requireCsrf, asyncHandler(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  const userId = request.authContext!.userId;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, mfaEnabled: true } });
  if (!user) { response.status(404).json({ error: { code: 'ACCOUNT_NOT_FOUND', message: 'Admin account was not found.' } }); return; }
  if (user.mfaEnabled) { response.status(409).json({ error: { code: 'MFA_ALREADY_ENABLED', message: 'Multi-factor sign-in is already enabled.' } }); return; }
  try {
    const secret = createTotpSecret();
    const encrypted = encryptTotpSecret(secret);
    await prisma.user.update({ where: { id: userId }, data: { mfaSecretEncrypted: encrypted } });
    await prisma.auditLog.create({ data: { actorUserId: userId, action: 'ADMIN_MFA_SETUP_STARTED', targetType: 'USER', targetId: userId, details: {} } });
    response.status(200).json({ data: { secret, otpAuthUri: makeOtpAuthUri(secret, user.email) } });
  } catch (error) {
    if (error instanceof Error && error.message.includes('ADMIN_MFA_ENCRYPTION_KEY')) { response.status(503).json({ error: { code: 'MFA_ENCRYPTION_NOT_CONFIGURED', message: 'Set a 32-byte ADMIN_MFA_ENCRYPTION_KEY in the backend environment before enrolling an authenticator.' } }); return; }
    throw error;
  }
}));

adminMfaRouter.post('/reset-authenticator', requireCsrf, asyncHandler(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  const parsed = z.object({ currentPassword: z.string().min(1).max(128), recoveryCode: z.string().trim().min(20).max(32) }).strict().safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_MFA_RESET', message: 'Enter your current password and one unused recovery code.' } }); return; }
  const userId = request.authContext!.userId;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.mfaEnabled) { response.status(409).json({ error: { code: 'MFA_NOT_ENABLED', message: 'Multi-factor sign-in is not enabled.' } }); return; }
  if (!(await argon2.verify(user.passwordHash, parsed.data.currentPassword))) { response.status(401).json({ error: { code: 'CURRENT_PASSWORD_REJECTED', message: 'The current password was not accepted.' } }); return; }
  const normalizedCode = parsed.data.recoveryCode.toUpperCase().replaceAll('-', '').replaceAll(' ', '');
  if (!/^[0-9A-F]{20}$/.test(normalizedCode)) { response.status(401).json({ error: { code: 'RECOVERY_CODE_REJECTED', message: 'That recovery code was not accepted.' } }); return; }
  const recovery = await prisma.adminMfaRecoveryCode.findUnique({ where: { tokenHash: hashToken(normalizedCode) } });
  if (!recovery || recovery.userId !== userId || recovery.usedAt) { response.status(401).json({ error: { code: 'RECOVERY_CODE_REJECTED', message: 'That recovery code was not accepted.' } }); return; }
  let secret: string; let encrypted: string;
  try { secret = createTotpSecret(); encrypted = encryptTotpSecret(secret); }
  catch { response.status(503).json({ error: { code: 'MFA_ENCRYPTION_NOT_CONFIGURED', message: 'The MFA encryption key is unavailable. Contact the system operator.' } }); return; }
  const now = new Date();
  await prisma.$transaction(async (transaction) => {
    const consumed = await transaction.adminMfaRecoveryCode.updateMany({ where: { id: recovery.id, usedAt: null }, data: { usedAt: now } });
    if (consumed.count !== 1) throw new Error('Recovery code already used.');
    await transaction.adminMfaRecoveryCode.deleteMany({ where: { userId } });
    await transaction.user.update({ where: { id: userId }, data: { mfaEnabled: false, mfaSecretEncrypted: encrypted } });
    await transaction.auditLog.create({ data: { actorUserId: userId, action: 'ADMIN_MFA_AUTHENTICATOR_RESET', targetType: 'USER', targetId: userId, details: {} } });
  });
  response.json({ data: { secret, otpAuthUri: makeOtpAuthUri(secret, user.email) } });
}));

adminMfaRouter.post('/enable', requireCsrf, asyncHandler(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  const parsed = z.object({ currentPassword: z.string().min(1).max(128), code: z.string().trim().regex(/^\d{6}$/) }).strict().safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_MFA_CONFIRMATION', message: 'Enter your current password and the six-digit authenticator code.' } }); return; }
  const userId = request.authContext!.userId;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !(await argon2.verify(user.passwordHash, parsed.data.currentPassword))) { response.status(401).json({ error: { code: 'CURRENT_PASSWORD_REJECTED', message: 'The current password was not accepted.' } }); return; }
  if (user.mfaEnabled) { response.status(409).json({ error: { code: 'MFA_ALREADY_ENABLED', message: 'Multi-factor sign-in is already enabled.' } }); return; }
  if (!user.mfaSecretEncrypted) { response.status(409).json({ error: { code: 'MFA_SETUP_REQUIRED', message: 'Start authenticator setup before confirming it.' } }); return; }
  let secret: string;
  try { secret = decryptTotpSecret(user.mfaSecretEncrypted); }
  catch {
    response.status(503).json({ error: { code: 'MFA_SECRET_UNAVAILABLE', message: 'The authenticator secret could not be opened. Check ADMIN_MFA_ENCRYPTION_KEY.' } }); return;
  }
  if (!verifyTotp(secret, parsed.data.code)) { response.status(401).json({ error: { code: 'MFA_CODE_REJECTED', message: 'That authenticator code was not accepted.' } }); return; }
  const recoveryCodes = Array.from({ length: 10 }, createRecoveryCode);
  const now = new Date();
  await prisma.$transaction(async (transaction) => {
    await transaction.user.update({ where: { id: userId, mfaEnabled: false }, data: { mfaEnabled: true } });
    await transaction.adminMfaRecoveryCode.deleteMany({ where: { userId } });
    await transaction.adminMfaRecoveryCode.createMany({ data: recoveryCodes.map((code) => ({ userId, tokenHash: hashToken(code.replaceAll('-', '')) })) });
    await transaction.auditLog.create({ data: { actorUserId: userId, action: 'ADMIN_MFA_ENABLED', targetType: 'USER', targetId: userId, details: { recoveryCodesIssued: recoveryCodes.length, enabledAt: now.toISOString() } } });
  });
  response.json({ data: { enabled: true, recoveryCodes } });
}));

adminMfaRouter.post('/recovery-codes', requireCsrf, asyncHandler(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  const parsed = z.object({ currentPassword: z.string().min(1).max(128), code: z.string().trim().regex(/^\d{6}$/) }).strict().safeParse(request.body);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_MFA_CONFIRMATION', message: 'Enter your current password and authenticator code.' } }); return; }
  const userId = request.authContext!.userId;
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user || !user.mfaEnabled || !user.mfaSecretEncrypted) { response.status(409).json({ error: { code: 'MFA_NOT_ENABLED', message: 'Enable multi-factor sign-in before replacing recovery codes.' } }); return; }
  if (!(await argon2.verify(user.passwordHash, parsed.data.currentPassword))) { response.status(401).json({ error: { code: 'CURRENT_PASSWORD_REJECTED', message: 'The current password was not accepted.' } }); return; }
  let valid = false;
  try { valid = verifyTotp(decryptTotpSecret(user.mfaSecretEncrypted), parsed.data.code); } catch { valid = false; }
  if (!valid) { response.status(401).json({ error: { code: 'MFA_CODE_REJECTED', message: 'That authenticator code was not accepted.' } }); return; }
  const recoveryCodes = Array.from({ length: 10 }, createRecoveryCode);
  await prisma.$transaction(async (transaction) => {
    await transaction.adminMfaRecoveryCode.deleteMany({ where: { userId } });
    await transaction.adminMfaRecoveryCode.createMany({ data: recoveryCodes.map((code) => ({ userId, tokenHash: hashToken(code.replaceAll('-', '')) })) });
    await transaction.auditLog.create({ data: { actorUserId: userId, action: 'ADMIN_MFA_RECOVERY_CODES_REPLACED', targetType: 'USER', targetId: userId, details: { recoveryCodesIssued: recoveryCodes.length } } });
  });
  response.json({ data: { recoveryCodes } });
}));
