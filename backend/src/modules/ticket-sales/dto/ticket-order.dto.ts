import { z } from 'zod';
import { JEKO_PAYMENT_METHODS } from '../jeko.client';

const DIRECT_ONLY_METHODS: readonly string[] = ['mtn', 'moov'];

/** Jetons publics (portail, commande) : base64url de 24 ou 32 octets. */
export const PUBLIC_TOKEN_REGEX = /^[A-Za-z0-9_-]{32,43}$/;

export const createTicketOrderSchema = z
  .object({
    planId: z.string().uuid(),
    paymentMethod: z.enum(JEKO_PAYMENT_METHODS),
    // Côte d'Ivoire : indicatif 225, préfixe opérateur 01/05/07, huit chiffres.
    payerPhone: z
      .string()
      .regex(/^\+?225(01|05|07)\d{8}$/)
      .optional(),
  })
  .strict()
  // MTN et Moov passent par une demande USSD, seule voie sans internet : numéro obligatoire.
  .refine((dto) => !DIRECT_ONLY_METHODS.includes(dto.paymentMethod) || dto.payerPhone !== undefined, {
    path: ['payerPhone'],
    message: 'Numéro Mobile Money requis pour ce moyen de paiement.',
  });

export type CreateTicketOrderDto = z.infer<typeof createTicketOrderSchema>;
