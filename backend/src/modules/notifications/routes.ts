import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.ts';
import { authenticateSession, requireAccountAccess, requireCsrf, requirePasswordChangeComplete } from '../../middleware/auth.ts';
import { asyncHandler } from '../../utils/async-handler.ts';

export const notificationRouter = Router();
notificationRouter.use(authenticateSession, requireAccountAccess, requirePasswordChangeComplete);
const idSchema = z.string().uuid();

notificationRouter.get('/', asyncHandler(async (request, response) => {
  const parsed = z.object({ cursor: idSchema.optional() }).strict().safeParse(request.query);
  if (!parsed.success) { response.status(400).json({ error: { code: 'INVALID_QUERY', message: 'Notification cursor is invalid.' } }); return; }
  const userId = request.authContext!.userId;
  const [notifications, unreadCount] = await Promise.all([
    prisma.notification.findMany({ where: { userId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], ...(parsed.data.cursor ? { cursor: { id: parsed.data.cursor }, skip: 1 } : {}), take: 21, select: { id: true, kind: true, title: true, body: true, href: true, createdAt: true, readAt: true } }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  const rows = notifications.slice(0, 20);
  response.json({ data: { notifications: rows, unreadCount, nextCursor: notifications.length > 20 ? rows.at(-1)?.id ?? null : null } });
}));

notificationRouter.patch('/read-all', requireCsrf, asyncHandler(async (request, response) => {
  await prisma.notification.updateMany({ where: { userId: request.authContext!.userId, readAt: null }, data: { readAt: new Date() } });
  response.json({ data: { ok: true } });
}));

notificationRouter.patch('/:notificationId/read', requireCsrf, asyncHandler(async (request, response) => {
  const id = idSchema.safeParse(request.params.notificationId);
  if (!id.success) { response.status(400).json({ error: { code: 'INVALID_NOTIFICATION', message: 'Notification reference is invalid.' } }); return; }
  const result = await prisma.notification.updateMany({ where: { id: id.data, userId: request.authContext!.userId, readAt: null }, data: { readAt: new Date() } });
  response.json({ data: { ok: true, updated: result.count > 0 } });
}));
