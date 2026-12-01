import argon2, { argon2id } from 'argon2';
import { prisma } from '../../config/prisma.ts';
import { env } from '../../config/env.ts';

const adminSelect = { id: true, email: true, role: true, passwordHash: true } as const;

export async function syncAdminCredentialsFromEnvironment(): Promise<'disabled' | 'created' | 'updated' | 'unchanged'> {
  const email = env.ADMIN_LOGIN_EMAIL?.toLowerCase();
  const password = env.ADMIN_LOGIN_PASSWORD;
  if (!email || !password) return 'disabled';

  let admin = await prisma.user.findUnique({ where: { email }, select: adminSelect });
  if (admin && admin.role !== 'ADMIN') throw new Error('ADMIN_LOGIN_EMAIL belongs to a non-Admin account.');
  if (!admin) {
    const admins = await prisma.user.findMany({ where: { role: 'ADMIN' }, take: 2, select: adminSelect });
    if (admins.length > 1) throw new Error('ADMIN_LOGIN_EMAIL must match an existing Admin when multiple Admin accounts exist.');
    admin = admins[0] ?? null;
  }

  if (!admin) {
    const passwordHash = await argon2.hash(password, { type: argon2id });
    const created = await prisma.user.create({ data: { email, passwordHash, role: 'ADMIN', mustChangePassword: false }, select: { id: true } });
    await prisma.auditLog.create({ data: { action: 'admin.credentials_synced', targetType: 'User', targetId: created.id, details: { source: 'environment', created: true } } });
    return 'created';
  }

  const emailChanged = admin.email !== email;
  const passwordMatches = await argon2.verify(admin.passwordHash, password);
  if (!emailChanged && passwordMatches) return 'unchanged';

  const passwordHash = passwordMatches ? admin.passwordHash : await argon2.hash(password, { type: argon2id });
  const now = new Date();
  await prisma.user.update({ where: { id: admin.id }, data: { email, passwordHash, mustChangePassword: false } });
  await prisma.session.updateMany({ where: { userId: admin.id, revokedAt: null }, data: { revokedAt: now } });
  await prisma.adminMfaChallenge.updateMany({ where: { userId: admin.id, consumedAt: null }, data: { consumedAt: now } });
  await prisma.auditLog.create({ data: { actorUserId: admin.id, action: 'admin.credentials_synced', targetType: 'User', targetId: admin.id, details: { source: 'environment', emailChanged, passwordChanged: !passwordMatches } } });
  return 'updated';
}
