import { prisma } from '../../config/prisma.ts';
import { createNotification, createNotifications } from '../notifications/service.ts';

const ADVISORY_LOCK_CLASS = 42011;
const ADVISORY_LOCK_ID = 901;
const MAX_STUDENTS_PER_SWEEP = 500;

export async function expireCourseAccess(): Promise<void> {
  const now = new Date();
  await prisma.$transaction(async (transaction) => {
    const lock = await transaction.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(${ADVISORY_LOCK_CLASS}, ${ADVISORY_LOCK_ID}) AS acquired
    `;
    if (!lock[0]?.acquired) return;

    const dueStudents = await transaction.$queryRaw<Array<{ studentUserId: string }>>`
      SELECT DISTINCT student_user_id AS "studentUserId"
      FROM course_assignments
      WHERE access_status = 'ACTIVE' AND expires_at <= ${now}
      ORDER BY student_user_id
      LIMIT ${MAX_STUDENTS_PER_SWEEP}
    `;

    for (const { studentUserId } of dueStudents) {
      const trigger = await transaction.courseAssignment.findFirst({
        where: { studentUserId, accessStatus: 'ACTIVE', expiresAt: { lte: now } },
        orderBy: { expiresAt: 'asc' },
        select: { id: true },
      });
      if (!trigger) continue;

      const expired = await transaction.courseAssignment.updateMany({
        where: { studentUserId, accessStatus: 'ACTIVE', expiresAt: { lte: now } },
        data: { accessStatus: 'EXPIRED' },
      });
      if (expired.count === 0) continue;

      const currentLock = await transaction.accountLock.findUnique({ where: { activeKey: studentUserId }, select: { id: true } });
      if (currentLock) continue;

      await transaction.accountLock.create({
        data: { studentUserId, triggerAssignmentId: trigger.id, activeKey: studentUserId, reason: 'COURSE_ASSIGNMENT_EXPIRED' },
      });
      await createNotification(transaction, { userId: studentUserId, kind: 'ACCESS_EXPIRED', title: 'Course access expired', body: 'Your course access period ended and your account is locked. Contact the institute to renew access.', href: '#/student', dedupeKey: `assignment-expired:${trigger.id}` });
      await transaction.accessEvent.create({
        data: { studentUserId, assignmentId: trigger.id, type: 'ACCOUNT_LOCKED', reason: 'Course access period expired; student account locked.' },
      });
    }
  }, { isolationLevel: 'Serializable', timeout: 60_000 });
}

const REMINDER_WINDOWS = [
  { days: 7, minimumDays: 6, maximumDays: 7 },
  { days: 3, minimumDays: 2, maximumDays: 3 },
  { days: 1, minimumDays: 1, maximumDays: 2 },
  { days: 0, minimumDays: 0, maximumDays: 1 },
];

export async function sendExpiryReminders(): Promise<void> {
  const now = new Date();
  await prisma.$transaction(async (transaction) => {
    const lock = await transaction.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(${ADVISORY_LOCK_CLASS}, ${ADVISORY_LOCK_ID + 1}) AS acquired
    `;
    if (!lock[0]?.acquired) return;
    for (const window of REMINDER_WINDOWS) {
      const lower = new Date(now.getTime() + window.minimumDays * 86_400_000);
      const upper = new Date(now.getTime() + window.maximumDays * 86_400_000);
      const label = window.days === 0 ? 'today' : `in ${window.days} day${window.days === 1 ? '' : 's'}`;
      let afterId: string | undefined;
      while (true) {
        const assignments = await transaction.courseAssignment.findMany({
          where: {
            id: afterId ? { gt: afterId } : undefined,
            accessStatus: 'ACTIVE',
            expiresAt: { gt: lower, lte: upper },
          },
          take: MAX_STUDENTS_PER_SWEEP,
          orderBy: { id: 'asc' },
          select: { id: true, studentUserId: true, course: { select: { title: true } } },
        });
        if (assignments.length === 0) break;
        await createNotifications(transaction, assignments.map((assignment) => ({
          userId: assignment.studentUserId,
          kind: window.days === 0 ? 'ACCESS_EXPIRING_TODAY' : 'ACCESS_EXPIRING',
          title: window.days === 0 ? 'Course access ends today' : 'Course access ending soon',
          body: `Access to ${assignment.course.title} ends ${label}. Contact the institute if you need more time.`,
          href: '#/student',
          dedupeKey: `assignment-expiry:${assignment.id}:${window.days}d`,
        })));
        const lastAssignment = assignments.at(-1);
        if (!lastAssignment) break;
        afterId = lastAssignment.id;
        if (assignments.length < MAX_STUDENTS_PER_SWEEP) break;
      }
    }
  }, { isolationLevel: 'Serializable', timeout: 60_000 });
}
