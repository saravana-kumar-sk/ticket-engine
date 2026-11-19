import { verifyToken, DomainError } from '@ticket-engine/core';
import Boom from '@hapi/boom';

/**
 * Registers a custom JWT authentication scheme and strategy on the Hapi server.
 * Routes can then use:
 *   auth: { strategy: 'jwt', scope: ['ORGANIZER', 'ADMIN'] }
 */
export async function registerAuthPlugin(server) {
  // Define the custom scheme
  server.auth.scheme('custom-jwt', (_server, _options) => ({
    authenticate(request, h) {
      const authHeader = request.headers.authorization;

      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        throw Boom.unauthorized('Missing or invalid Authorization header');
      }

      const token = authHeader.slice(7);
      let credentials;
      try {
        credentials = verifyToken(token);
      } catch (err) {
        throw Boom.unauthorized(err instanceof DomainError ? err.message : 'Invalid token');
      }

      return h.authenticated({
        credentials: { ...credentials, scope: [credentials.role] },
        artifacts: {},
      });
    },
  }));

  // Register the strategy
  server.auth.strategy('jwt', 'custom-jwt');
}
