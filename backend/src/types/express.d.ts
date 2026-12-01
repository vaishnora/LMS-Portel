export {};

declare global {
  namespace Express {
    interface Request {
      authContext?: {
        userId: string;
        email: string;
        role: 'ADMIN' | 'STUDENT';
        status: 'ACTIVE' | 'DISABLED';
        mustChangePassword: boolean;
        sessionId: string;
        csrfTokenHash: string;
      };
    }
  }
}
