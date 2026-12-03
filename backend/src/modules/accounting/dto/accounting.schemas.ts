import { z } from 'zod';

// Validation à la frontière système (audit BASSE) : periodStart/periodEnd
// non validés laissaient passer `new Date('')` = Invalid Date → periodDays
// NaN. Dates ISO 8601 obligatoires, periodStart strictement antérieur à
// periodEnd. Jamais de tenantId côté client (dérivé du contexte).
export const generateInvoiceSchema = z
  .object({
    periodStart: z.string().datetime(),
    periodEnd: z.string().datetime(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (new Date(data.periodStart).getTime() >= new Date(data.periodEnd).getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'periodStart doit être strictement antérieur à periodEnd',
      });
    }
  });
export type GenerateInvoiceDto = z.infer<typeof generateInvoiceSchema>;
