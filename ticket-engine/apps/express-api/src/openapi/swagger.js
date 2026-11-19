import swaggerUi from 'swagger-ui-express';

const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Ticket Engine — Customer Booking API',
    version: '1.0.0',
    description: 'High-concurrency public booking API with idempotency and ACID guarantees.',
  },
  servers: [{ url: '/api/v1', description: 'Current server' }],
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
    },
    schemas: {
      Error: {
        type: 'object',
        properties: {
          error: { type: 'string' },
          details: { type: 'array', items: { type: 'object' } },
        },
      },
      User: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          email: { type: 'string', format: 'email' },
          role: { type: 'string', enum: ['CUSTOMER', 'ORGANIZER', 'ADMIN'] },
          created_at: { type: 'string', format: 'date-time' },
        },
      },
      Event: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          organizer_id: { type: 'string', format: 'uuid' },
          title: { type: 'string' },
          venue: { type: 'string' },
          event_date: { type: 'string', format: 'date-time' },
          total_seats: { type: 'integer' },
          available_seats: { type: 'integer' },
          price_paise: { type: 'integer' },
          created_at: { type: 'string', format: 'date-time' },
        },
      },
      Booking: {
        type: 'object',
        properties: {
          id: { type: 'string', format: 'uuid' },
          eventId: { type: 'integer' },
          userId: { type: 'string', format: 'uuid' },
          seatsBooked: { type: 'integer' },
          totalAmountPaise: { type: 'integer' },
          status: { type: 'string', enum: ['CONFIRMED', 'CANCELLED'] },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
  paths: {
    '/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new user',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  name: { type: 'string' },
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8 },
                  role: { type: 'string', enum: ['CUSTOMER', 'ORGANIZER'] },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'User registered successfully' },
          409: { description: 'Email already registered' },
          422: { description: 'Validation error' },
        },
      },
    },
    '/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Login and receive JWT',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Login successful, returns JWT token' },
          401: { description: 'Invalid credentials' },
        },
      },
    },
    '/events': {
      get: {
        tags: ['Events'],
        summary: 'List all events',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
        ],
        responses: {
          200: { description: 'Paginated event list' },
        },
      },
      post: {
        tags: ['Events'],
        summary: 'Create a new event (ORGANIZER/ADMIN)',
        security: [{ bearerAuth: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['title', 'venue', 'eventDate', 'totalSeats', 'pricePaise'],
                properties: {
                  title: { type: 'string' },
                  venue: { type: 'string' },
                  eventDate: { type: 'string', format: 'date-time' },
                  totalSeats: { type: 'integer' },
                  pricePaise: { type: 'integer' },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Event created' },
          403: { description: 'Forbidden' },
        },
      },
    },
    '/events/{id}': {
      get: {
        tags: ['Events'],
        summary: 'Get event by ID',
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }],
        responses: {
          200: { description: 'Event found' },
          404: { description: 'Event not found' },
        },
      },
    },
    '/bookings': {
      post: {
        tags: ['Bookings'],
        summary: 'Create a booking (requires Idempotency-Key header)',
        security: [{ bearerAuth: [] }],
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: true,
            schema: { type: 'string', maxLength: 128 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['eventId', 'seatsBooked'],
                properties: {
                  eventId: { type: 'integer' },
                  seatsBooked: { type: 'integer', minimum: 1, maximum: 20 },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Booking created' },
          200: { description: 'Idempotent replay (X-Idempotent-Replay: true)' },
          409: { description: 'Not enough seats available' },
          422: { description: 'Idempotency key reused with different payload' },
        },
      },
    },
    '/bookings/my': {
      get: {
        tags: ['Bookings'],
        summary: "List current user's bookings",
        security: [{ bearerAuth: [] }],
        responses: {
          200: { description: 'List of bookings' },
        },
      },
    },
    '/bookings/{id}': {
      delete: {
        tags: ['Bookings'],
        summary: 'Cancel a booking',
        security: [{ bearerAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }],
        responses: {
          200: { description: 'Booking cancelled' },
          403: { description: 'Forbidden' },
          404: { description: 'Booking not found' },
        },
      },
    },
  },
};

export function setupSwagger(app) {
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec, {
    customCss: '.swagger-ui .topbar { display: none }',
    customSiteTitle: 'Ticket Engine API Docs',
  }));
}
