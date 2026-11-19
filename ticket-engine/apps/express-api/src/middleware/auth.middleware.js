import { verifyToken } from '@ticket-engine/core';

/**
 * Verifies the Bearer JWT and attaches the decoded user to req.user.
 */
export function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing or invalid Authorization header' });
  }

  const token = authHeader.slice(7);
  try {
    req.user = verifyToken(token);
    next();
  } catch (err) {
    res.status(err.statusCode ?? 401).json({ error: err.message });
  }
}

/**
 * Checks that the authenticated user has one of the required roles.
 * Must be used after requireAuth.
 *
 * @param {...string} roles
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Unauthenticated' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Requires one of roles: ${roles.join(', ')}`,
      });
    }
    next();
  };
}
