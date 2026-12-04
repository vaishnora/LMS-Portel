import { randomBytes } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client.ts';
import { createNotification } from '../notifications/service.ts';

/** Issue a course certificate once all currently published requirements are complete. */
export async function issueCertificateIfEligible(transaction: Prisma.TransactionClient, assignmentId: string) {
  const assignment = await transaction.courseAssignment.findUnique({
    where: { id: assignmentId },
    select: {
      id: true, studentUserId: true, courseId: true, assignedByAdminId: true,
      course: {
        select: {
          id: true, title: true, certificateEnabled: true,
          modules: { select: { lessons: { where: { published: true }, select: { id: true } } } },
          assessments: { where: { status: 'PUBLISHED' }, select: { id: true } },
        },
      },
      progress: { where: { completedAt: { not: null } }, select: { lessonId: true } },
      certificate: { select: { id: true } },
    },
  });
  if (!assignment || !assignment.course.certificateEnabled || assignment.certificate) return null;

  const lessons = assignment.course.modules.flatMap((module) => module.lessons.map((lesson) => lesson.id));
  const completed = new Set(assignment.progress.map((item) => item.lessonId));
  if (!lessons.length || !lessons.every((lessonId) => completed.has(lessonId))) return null;

  if (assignment.course.assessments.length) {
    const passed = await transaction.assessmentAttempt.findMany({
      where: {
        studentUserId: assignment.studentUserId,
        assignmentId: assignment.id,
        assessmentId: { in: assignment.course.assessments.map((item) => item.id) },
        passed: true,
        submittedAt: { not: null },
      },
      select: { assessmentId: true },
    });
    if (assignment.course.assessments.some((assessment) => !passed.some((attempt) => attempt.assessmentId === assessment.id))) return null;
  }

  const certificateNumber = `VAI-${new Date().getFullYear()}-${randomBytes(6).toString('hex').toUpperCase()}`;
  const certificate = await transaction.certificate.create({
    data: {
      certificateNumber,
      assignmentId: assignment.id,
      studentUserId: assignment.studentUserId,
      courseId: assignment.courseId,
      issuedByAdminId: assignment.assignedByAdminId,
    },
  });
  await transaction.auditLog.create({
    data: {
      actorUserId: assignment.assignedByAdminId,
      action: 'certificate.auto_issued',
      targetType: 'Certificate',
      targetId: certificate.id,
      details: { certificateNumber, assignmentId: assignment.id, source: 'course_completion' },
    },
  });
  await createNotification(transaction, {
    userId: assignment.studentUserId,
    kind: 'CERTIFICATE_ISSUED',
    title: 'Your course certificate is ready',
    body: `You completed ${assignment.course.title}. Your certificate is ready to download.`,
    href: '#/student/section/certificates',
    dedupeKey: `certificate:${certificate.id}:student`,
  });
  return certificate;
}
