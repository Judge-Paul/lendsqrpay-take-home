import { Router } from 'express';
import { authenticate, requireUser } from '../../middleware/authenticate';
import { input, validate } from '../../middleware/validate';
import {
  getNotifications,
  getUnreadCount,
  readAllNotifications,
  readNotification,
} from './notification.service';
import { notificationIdParamsSchema, notificationsQuerySchema } from './notifications.schemas';

export const notificationsRouter = Router();

notificationsRouter.use(authenticate);

notificationsRouter.get('/', validate('query', notificationsQuerySchema), async (req, res) => {
  const { page, limit } = input(req, 'query', notificationsQuerySchema);
  res.json({ data: await getNotifications(requireUser(req), page, limit) });
});

notificationsRouter.get('/unread-count', async (req, res) => {
  res.json({ data: await getUnreadCount(requireUser(req)) });
});

notificationsRouter.post('/read-all', async (req, res) => {
  res.json({ data: await readAllNotifications(requireUser(req)) });
});

notificationsRouter.post('/:id/read', validate('params', notificationIdParamsSchema), async (req, res) => {
  const { id } = input(req, 'params', notificationIdParamsSchema);
  res.json({ data: await readNotification(requireUser(req), id) });
});
