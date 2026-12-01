import 'dotenv/config';
import { app } from './app.ts';
import { env } from './config/env.ts';
import { prisma } from './config/prisma.ts';
import { expireCourseAccess, sendExpiryReminders } from './modules/assignments/expiry-worker.ts';
import { syncAdminCredentialsFromEnvironment } from './modules/auth/admin-credentials.ts';

async function start() {
  await prisma.$connect();
  const credentialSync = await syncAdminCredentialsFromEnvironment();
  if (credentialSync !== 'disabled') console.log(JSON.stringify({ level: 'info', event: 'admin_credentials_synced', result: credentialSync }));
  const cleanupTimer = setInterval(() => {
    const sessionCutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const rateLimitCutoff = new Date(Date.now() - 60 * 60 * 1000);
    void Promise.all([
      prisma.session.deleteMany({ where: { OR: [{ expiresAt: { lt: sessionCutoff } }, { revokedAt: { lt: sessionCutoff } }] } }),
      prisma.authRateLimitWindow.deleteMany({ where: { resetAt: { lt: rateLimitCutoff } } }),
    ]).catch(() => console.error(JSON.stringify({ level: 'error', event: 'periodic_cleanup_failed' })));
  }, 15 * 60 * 1000);
  cleanupTimer.unref();

  const expiryTimer = setInterval(() => {
    void expireCourseAccess().catch(() => console.error(JSON.stringify({ level: 'error', event: 'course_expiry_sweep_failed' })));
  }, 60 * 1000);
  expiryTimer.unref();
  void expireCourseAccess().catch(() => console.error(JSON.stringify({ level: 'error', event: 'course_expiry_sweep_failed' })));

  const reminderTimer = setInterval(() => {
    void sendExpiryReminders().catch(() => console.error(JSON.stringify({ level: 'error', event: 'expiry_reminders_failed' })));
  }, 60 * 60 * 1000);
  reminderTimer.unref();
  void sendExpiryReminders().catch(() => console.error(JSON.stringify({ level: 'error', event: 'expiry_reminders_failed' })));

  const server = app.listen(env.PORT, () => {
    console.log(JSON.stringify({ level: 'info', event: 'api_started', port: env.PORT, courseStorageMode: env.COURSE_STORAGE_MODE, databasePoolMax: env.DATABASE_POOL_MAX }));
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ level: 'info', event: 'api_shutdown', signal }));
    const timeout = setTimeout(() => process.exit(1), 10_000);
    timeout.unref();
    clearInterval(cleanupTimer);
    clearInterval(expiryTimer);
    clearInterval(reminderTimer);
    server.close(() => {
      void prisma.$disconnect().finally(() => process.exit(0));
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch(async () => {
  console.error(JSON.stringify({ level: 'error', event: 'api_start_failed' }));
  await prisma.$disconnect().catch(() => undefined);
  process.exitCode = 1;
});
