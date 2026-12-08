import { Router } from 'express';
import { authRouter } from './auth.routes.js';
import { eventsRouter } from './events.routes.js';
import { bookingsRouter } from './bookings.routes.js';
import { supportRouter } from './support.routes.js';
import { demoRouter } from './demo.routes.js';
import { agentRouter } from './agent.routes.js';

export const router = Router();

router.use('/auth', authRouter);
router.use('/events', eventsRouter);
router.use('/bookings', bookingsRouter);
router.use('/support', supportRouter);
router.use('/demo', demoRouter);
router.use('/agent', agentRouter);
