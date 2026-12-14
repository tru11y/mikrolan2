import { z } from 'zod';

/**
 * Validation des query params comptables (comme le reste de l'API). Sans elle,
 * `Number('abc')` → NaN et `?page=0` → skip négatif provoquaient des erreurs
 * Prisma 500 au lieu d'un 400 propre.
 */
export const revenueByPeriodQuerySchema = z
  .object({
    months: z.coerce.number().int().min(1).max(24).default(12),
  })
  .strict();
export type RevenueByPeriodQueryDto = z.infer<typeof revenueByPeriodQuerySchema>;

const isoDate = z
  .string()
  .trim()
  .refine((s) => !Number.isNaN(Date.parse(s)), { message: 'date invalide' });

export const revenueByRouterQuerySchema = z
  .object({
    from: isoDate.optional(),
    to: isoDate.optional(),
  })
  .strict();
export type RevenueByRouterQueryDto = z.infer<typeof revenueByRouterQuerySchema>;

export const invoicesQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
export type InvoicesQueryDto = z.infer<typeof invoicesQuerySchema>;
