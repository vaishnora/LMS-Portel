import type { Response } from 'express';
import { isProduction } from '../config/env.ts';

export const sessionCookieName = isProduction ? '__Host-vaishnora_session' : 'vaishnora_session';
export const csrfCookieName = 'vaishnora_csrf';

function baseOptions() {
  return { path: '/', sameSite: 'lax' as const, secure: isProduction };
}

export function setAuthCookies(response: Response, sessionToken: string, csrfToken: string, maxAgeMs: number): void {
  response.cookie(sessionCookieName, sessionToken, {
    ...baseOptions(), httpOnly: true, maxAge: maxAgeMs,
  });
  response.cookie(csrfCookieName, csrfToken, {
    ...baseOptions(), httpOnly: false, maxAge: maxAgeMs,
  });
}

export function clearAuthCookies(response: Response): void {
  response.clearCookie(sessionCookieName, { ...baseOptions(), httpOnly: true });
  response.clearCookie(csrfCookieName, { ...baseOptions(), httpOnly: false });
}

export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      const value = part.slice(separator + 1).trim();
      try { return decodeURIComponent(value); } catch { return undefined; }
    }
  }
  return undefined;
}
