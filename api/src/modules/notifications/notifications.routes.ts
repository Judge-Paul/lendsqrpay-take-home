import { Router } from 'express';
import { authenticate, requireUser } from '../../middleware/authenticate';
import { input, validate } from '../../middleware/validate';
import {
  getNotifications,
  getUnreadCount,
  readAllNotifications,
  readNotification,
} from './notification.service';
import {
  getPushPublicKey,
  removePushSubscription,
  savePushSubscription,
} from './push.service';
import {
  notificationIdParamsSchema,
  notificationsQuerySchema,
  pushSubscribeSchema,
  pushUnsubscribeSchema,
} from './notifications.schemas';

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

notificationsRouter.get('/push/key', (_req, res) => {
  res.json({ data: { publicKey: getPushPublicKey() } });
});

notificationsRouter.post('/push/subscribe', validate('body', pushSubscribeSchema), async (req, res) => {
  const body = input(req, 'body', pushSubscribeSchema);
  await savePushSubscription(requireUser(req), { ...body, userAgent: req.headers['user-agent'] ?? null });
  res.status(201).json({ data: { subscribed: true } });
});

notificationsRouter.post('/push/unsubscribe', validate('body', pushUnsubscribeSchema), async (req, res) => {
  const { endpoint } = input(req, 'body', pushUnsubscribeSchema);
  await removePushSubscription(requireUser(req), endpoint);
  res.json({ data: { subscribed: false } });
});

notificationsRouter.post('/:id/read', validate('params', notificationIdParamsSchema), async (req, res) => {
  const { id } = input(req, 'params', notificationIdParamsSchema);
  res.json({ data: await readNotification(requireUser(req), id) });
});
