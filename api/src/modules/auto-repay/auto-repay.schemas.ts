import { z } from 'zod';

export const autoRepaySchema = z.object({
  enabled: z.boolean(),
});

export const autoRepayAttemptsQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(50),
});

export type AutoRepayInput = z.infer<typeof autoRepaySchema>;
export type AutoRepayAttemptsQuery = z.infer<typeof autoRepayAttemptsQuerySchema>;
