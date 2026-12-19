import { z } from 'zod';

export const notificationsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(50),
});

export const notificationIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const pushSubscribeSchema = z.object({
  endpoint: z.string().url().max(512),
  keys: z.object({
    p256dh: z.string().min(1).max(255),
    auth: z.string().min(1).max(64),
  }),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().url().max(512),
});

export type NotificationsQuery = z.infer<typeof notificationsQuerySchema>;
