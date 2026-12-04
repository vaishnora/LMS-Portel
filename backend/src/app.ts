import 'dotenv/config';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env, isProduction } from './config/env.ts';
import { prisma } from './config/prisma.ts';
import { errorHandler, notFound, requestId } from './middleware/errors.ts';
import { authRouter } from './modules/auth/routes.ts';
import { studentAdminRouter } from './modules/students/routes.ts';
import { assignmentAdminRouter } from './modules/assignments/routes.ts';
import { courseAdminRouter, courseMaterialRouter } from './modules/courses/routes.ts';
import { studentLearningRouter } from './modules/learning/student-routes.ts';
import { asyncHandler } from './utils/async-handler.ts';
import { paymentAdminRouter, razorpayWebhookHandler } from './modules/payments/routes.ts';
import { publicEnrollmentRouter } from './modules/payments/public-routes.ts';
import { reportAdminRouter } from './modules/reports/routes.ts';
import { assessmentAdminRouter } from './modules/assessments/admin-routes.ts';
import { retakeAdminRouter } from './modules/retakes/admin-routes.ts';
import { certificateAdminRouter } from './modules/certificates/routes.ts';
import { notificationRouter } from './modules/notifications/routes.ts';
import { studentAiTutorRouter } from './modules/ai-tutor/routes.ts';
import { isCourseStorageReady } from './modules/courses/storage.ts';

export const app = express();
app.disable('x-powered-by');
if (env.TRUST_PROXY_HOPS > 0) app.set('trust proxy', env.TRUST_PROXY_HOPS);
app.use(requestId);
app.use(helmet());
app.use(cors({
  origin: env.FRONTEND_ORIGIN,
  credentials: true,
  allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Original-File-Name', 'X-File-Mime', 'X-SafeExamBrowser-RequestHash'],
  exposedHeaders: ['X-Request-Id'],
}));
app.post('/api/v1/webhooks/razorpay', express.raw({ type: 'application/json', limit: '1mb' }), razorpayWebhookHandler);
app.use(express.json({ limit: '100kb' }));

app.get('/api/v1/health/live', (_request, response) => {
  response.status(200).json({ status: 'ok', service: 'vaishnora-api' });
});

app.get('/api/v1/health/ready', asyncHandler(async (_request, response) => {
  await prisma.$queryRaw`SELECT 1`;
  if (!(await isCourseStorageReady())) {
    response.status(503).json({ status: 'not_ready', service: 'vaishnora-api', dependencies: { database: 'ready', courseStorage: 'unavailable' } });
    return;
  }
  response.status(200).json({ status: 'ready', service: 'vaishnora-api' });
}));

app.use('/api/v1/auth', authRouter);
app.use('/api/v1/public/enrollments', publicEnrollmentRouter);
app.use('/api/v1/admin/students', studentAdminRouter);
app.use('/api/v1/admin/assignments', assignmentAdminRouter);
app.use('/api/v1/admin/payments', paymentAdminRouter);
app.use('/api/v1/admin/reports', reportAdminRouter);
app.use('/api/v1/admin/assessments', assessmentAdminRouter);
app.use('/api/v1/admin/retake-requests', retakeAdminRouter);
app.use('/api/v1/admin/certificates', certificateAdminRouter);
app.use('/api/v1/notifications', notificationRouter);
app.use('/api/v1/admin/courses', courseAdminRouter);
app.use('/api/v1/materials', courseMaterialRouter);
app.use('/api/v1/student', studentLearningRouter);
app.use('/api/v1/student/ai-tutor', studentAiTutorRouter);

if (isProduction) {
  const frontendDirectory = fileURLToPath(new URL('../public', import.meta.url));
  app.use(express.static(frontendDirectory, { index: false, maxAge: '1h' }));
  app.get('*', (request, response, next) => {
    if (request.path.startsWith('/api/')) { next(); return; }
    response.sendFile(`${frontendDirectory}/index.html`, (error) => { if (error) next(error); });
  });
}

app.use(notFound);
app.use(errorHandler);
