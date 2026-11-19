import Boom from '@hapi/boom';
import { DomainError } from '@ticket-engine/core';

/**
 * Hapi lifecycle extension: translates DomainError and plain errors
 * into proper Boom HTTP responses before they reach the client.
 */
export function onPreResponse(request, h) {
  const { response } = request;

  // Already a Boom error — let Hapi handle it
  if (response instanceof Boom.Boom) {
    return h.continue;
  }

  // Translate our DomainError
  if (response instanceof DomainError) {
    const boom = new Boom.Boom(response.message, { statusCode: response.statusCode });
    if (response.details) {
      boom.output.payload.details = response.details;
    }
    return boom;
  }

  // Unexpected errors
  if (response instanceof Error) {
    return Boom.internal(response.message);
  }

  return h.continue;
}
