import { z } from 'zod';
import { PlanCodeFormat, PlanExpiration, PlanStatus } from '@prisma/client';

const kbps = z.number().int().positive().max(1_000_000);
const minutes = z.number().int().positive().max(525_600); // ≤ 1 an
// Appareils simultanés (RouterOS shared-users) : entier >= 1, jamais d'« illimité » à ce stade.
const sharedUsers = z.number().int().min(1).max(1000);
const codePrefix = z
  .string()
  .trim()
  .max(12)
  .regex(/^[A-Za-z0-9]*$/, { message: 'Invalid prefix' });
// Plancher d'entropie : un code court se devine par force brute sur le portail hotspot.
export const MIN_CODE_LENGTH = { ALPHANUMERIC: 6, NUMERIC: 8 } as const;
const codeLength = z.number().int().min(6).max(12);
const numericNeedsLength = (v: { codeFormat?: PlanCodeFormat; codeLength?: number }) =>
  v.codeFormat !== 'NUMERIC' || v.codeLength === undefined || v.codeLength >= MIN_CODE_LENGTH.NUMERIC;
const numericMsg = { message: 'Un code numérique doit faire au moins 8 chiffres', path: ['codeLength'] };

export const createPlanSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().max(500).optional(),
  durationMinutes: minutes,
  priceXof: z.number().int().min(0).max(10_000_000),
  downloadKbps: kbps.nullable().optional(),
  uploadKbps: kbps.nullable().optional(),
  dataLimitMb: z.number().int().positive().max(1_000_000).nullable().optional(),
  // OBLIGATOIRE à la création : aucune valeur par défaut silencieuse.
  sharedUsers,
  expirationMode: z.nativeEnum(PlanExpiration).optional(),
  displayOrder: z.number().int().min(0).max(1000).optional(),
  codePrefix: codePrefix.nullable().optional(),
  codeLength: codeLength.optional(),
  codeFormat: z.nativeEnum(PlanCodeFormat).optional(),
}).refine(numericNeedsLength, numericMsg);
export type CreatePlanDto = z.infer<typeof createPlanSchema>;

export const updatePlanSchema = z
  .object({
    name: z.string().trim().min(2).max(100).optional(),
    description: z.string().max(500).nullable().optional(),
    durationMinutes: minutes.optional(),
    priceXof: z.number().int().min(0).max(10_000_000).optional(),
    downloadKbps: kbps.nullable().optional(),
    uploadKbps: kbps.nullable().optional(),
    dataLimitMb: z.number().int().positive().max(1_000_000).nullable().optional(),
    sharedUsers: sharedUsers.optional(),
    expirationMode: z.nativeEnum(PlanExpiration).optional(),
    displayOrder: z.number().int().min(0).max(1000).optional(),
    status: z.nativeEnum(PlanStatus).optional(),
    publicSaleEnabled: z.boolean().optional(),
    codePrefix: codePrefix.nullable().optional(),
    codeLength: codeLength.optional(),
    codeFormat: z.nativeEnum(PlanCodeFormat).optional(),
  })
  .strict()
  .refine(numericNeedsLength, numericMsg);
export type UpdatePlanDto = z.infer<typeof updatePlanSchema>;
