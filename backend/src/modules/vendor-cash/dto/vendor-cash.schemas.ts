import { z } from 'zod';

// DTO stricts : aucun champ qui laisserait l'appelant choisir le tenant, le
// vendeur réel d'un ticket, les bornes de période ou la valeur attendue. Le
// service re-dérive tout cela du contexte authentifié et de la base.

/** XOF entier : aucune devise ni décimale nulle part dans l'application. */
const xofAmount = z.number().int().min(0).max(1_000_000_000);
/** Ajustement signé : un ticket offert réduit l'attendu. */
const xofAdjustment = z.number().int().min(-1_000_000_000).max(1_000_000_000);
const noteField = z.string().trim().min(1).max(500);
const ticketCode = z.string().trim().min(1).max(64);

export const handOutSchema = z
  .object({
    vendorId: z.string().uuid(),
    /** Omis = tout le reste du lot (cas par défaut proposé à l'écran). */
    quantity: z.number().int().positive().max(100_000).optional(),
  })
  .strict();
export type HandOutDto = z.infer<typeof handOutSchema>;

export const fixRangeSchema = z
  .object({
    codeFrom: ticketCode,
    codeTo: ticketCode,
  })
  .strict();
export type FixRangeDto = z.infer<typeof fixRangeSchema>;

export const recordRemittanceSchema = z
  .object({
    amountXof: xofAmount,
    // Idempotence : le client génère cet identifiant une fois par saisie et le
    // renvoie tel quel s'il retente après un timeout. Deux envois de la même
    // saisie donnent alors un seul reçu.
    clientRequestId: z.string().uuid().optional(),
    adjustmentXof: xofAdjustment.optional(),
    adjustmentNote: noteField.optional(),
    note: noteField.optional(),
  })
  .strict()
  // Un ajustement non nul sans motif n'est pas traçable : on l'exige.
  .refine((v) => !v.adjustmentXof || Boolean(v.adjustmentNote), {
    message: "Indiquez un motif pour l'ajustement.",
    path: ['adjustmentNote'],
  });
export type RecordRemittanceDto = z.infer<typeof recordRemittanceSchema>;
