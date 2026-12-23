import type {Request, Response} from 'express';

export const REFRESH_COOKIE_NAME = 'orbit_rt';
const REFRESH_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days

export function parseCookies(headerValue: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headerValue) return out;
  const parts = headerValue.split(';');
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function setRefreshCookie(res: Response, refreshToken: string): void {
  // Always emit HttpOnly; Secure; SameSite=None; Partitioned directly via Set-Cookie
  // so refresh sessions work reliably inside cross-site HTTPS preview iframes.
  const value = encodeURIComponent(refreshToken);
  const cookie = `${REFRESH_COOKIE_NAME}=${value}; Path=/api/auth; Max-Age=${REFRESH_MAX_AGE_SECONDS}; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.setHeader('Set-Cookie', cookie);
}

export function clearRefreshCookie(res: Response): void {
  const cookie = `${REFRESH_COOKIE_NAME}=; Path=/api/auth; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`;
  res.setHeader('Set-Cookie', cookie);
}

export function verifySameOriginRequest(req: Request): boolean {
  const origin = req.get('origin');
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      const forwardedHost = (req.get('x-forwarded-host') || '').split(',')[0].trim().toLowerCase();
      const host = (req.get('host') || '').trim().toLowerCase();
      return Boolean(
        (forwardedHost && originHost === forwardedHost) || (host && originHost === host),
      );
    } catch {
      return false;
    }
  }
  return req.get('x-requested-with') === 'OrbitSupport';
}
