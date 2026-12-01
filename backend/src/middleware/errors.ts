import type { ErrorRequestHandler, RequestHandler } from 'express';
import { randomUUID } from 'node:crypto';

export const requestId: RequestHandler = (request, response, next) => {
  const id = randomUUID();
  response.setHeader('X-Request-Id', id);
  response.locals.requestId = id;
  next();
};

export const notFound: RequestHandler = (_request, response) => {
  response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
};

export const errorHandler: ErrorRequestHandler = (error: unknown, request, response, _next) => {
  const requestIdValue = response.locals.requestId as string | undefined;
  console.error(JSON.stringify({ level: 'error', event: 'request_failed', requestId: requestIdValue }));
  if (response.headersSent) return;
  const databaseUnavailable = error instanceof Error && /database|prisma|connection/i.test(error.name + error.message);
  response.status(databaseUnavailable ? 503 : 500).json({
    error: {
      code: databaseUnavailable ? 'SERVICE_UNAVAILABLE' : 'INTERNAL_ERROR',
      message: databaseUnavailable ? 'A required service is temporarily unavailable.' : 'An unexpected error occurred.',
      requestId: requestIdValue,
    },
  });
};
