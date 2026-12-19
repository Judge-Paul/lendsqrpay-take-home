import { z } from 'zod';

export const notificationsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(50),
});

export const notificationIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export type NotificationsQuery = z.infer<typeof notificationsQuerySchema>;
