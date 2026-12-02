import { createHash, timingSafeEqual } from 'crypto';
import type { RequestHandler } from 'express';

/** Constant-time string compare (both sides hashed to equal length first). */
export function safeEqual(a: string, b: string): boolean {
  const d = (v: string) => createHash('sha256').update(v).digest();
  return timingSafeEqual(d(a), d(b));
}

/** No-op without a token. Else Bearer <token>, or (allowBasic) Basic with any user and password = token. */
export function authMiddleware(token: string | undefined, allowBasic: boolean): RequestHandler {
  if (!token) return (_req, _res, next) => next();
  return (req, res, next) => {
    const h = req.get('authorization') || '';
    const bearer = /^Bearer (.*)$/i.exec(h);
    const basic = allowBasic ? /^Basic (.*)$/i.exec(h) : null;
    let supplied: string | undefined = bearer?.[1];
    if (basic) {
      const decoded = Buffer.from(basic[1], 'base64').toString('utf8');
      const i = decoded.indexOf(':');
      supplied = i < 0 ? undefined : decoded.slice(i + 1);
    }
    if (supplied !== undefined && safeEqual(supplied, token)) return next();
    if (allowBasic) res.setHeader('WWW-Authenticate', 'Basic realm="obsurve"');
    res.status(401).json({ error: 'Unauthorized' });
  };
}
