import { z } from 'zod';

export const transactionsQuerySchema = z.object({
  walletId: z.coerce.number().int().positive().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z
    .preprocess(
      (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value),
      z.enum(['asc', 'desc']),
    )
    .default('desc'),
});

export type TransactionsQuery = z.infer<typeof transactionsQuerySchema>;
