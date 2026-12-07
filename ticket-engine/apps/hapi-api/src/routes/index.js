import { authRoutes } from './auth.routes.js';
import { eventRoutes } from './events.routes.js';
import { adminRoutes } from './admin.routes.js';
import { supportRoutes } from './support.routes.js';

export const allRoutes = [
  ...authRoutes,
  ...eventRoutes,
  ...adminRoutes,
  ...supportRoutes,
];
