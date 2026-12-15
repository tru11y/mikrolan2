import { MerchantProvider } from '@prisma/client';
import { z } from 'zod';

const secret = z.string().trim().min(8).max(500);

export const upsertMerchantAccountSchema = z
  .object({
    provider: z.nativeEnum(MerchantProvider),
    storeId: z.string().uuid(),
    apiKeyId: secret,
    apiKey: secret,
    webhookSecret: secret,
  })
  .strict();
export type UpsertMerchantAccountDto = z.infer<typeof upsertMerchantAccountSchema>;
