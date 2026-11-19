import { ZodError } from 'zod';

/**
 * Zod validation middleware for Express 5.
 * Stores validated body on req.body, validated query on res.locals.query
 * (req.query is read-only in Express 5).
 *
 * @param {{ body?: import('zod').ZodTypeAny; query?: import('zod').ZodTypeAny; params?: import('zod').ZodTypeAny }} schemas
 */
export function validate(schemas) {
  return async (req, res, next) => {
    try {
      if (schemas.body) {
        req.body = schemas.body.parse(req.body);
      }
      if (schemas.query) {
        // Express 5: req.query is read-only; store validated query on res.locals
        res.locals.query = schemas.query.parse(Object.fromEntries(
          Object.entries(req.query).map(([k, v]) => [k, v])
        ));
      }
      if (schemas.params) {
        req.params = schemas.params.parse(req.params);
      }
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        return res.status(422).json({
          error: 'Validation failed',
          details: err.errors.map((e) => ({
            path: e.path.join('.'),
            message: e.message,
          })),
        });
      }
      next(err);
    }
  };
}
