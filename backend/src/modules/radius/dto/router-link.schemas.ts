import { z } from 'zod';
import { RouterLinkAuthMode } from '@prisma/client';

// Quota partagé en Mo : entier > 0, borné à 10 To (~10M Mo). null = illimité.
const linkQuotaMb = z.number().int().positive().max(10_000_000);

export const createRouterLinkSchema = z.object({
  name: z.string().trim().min(1).max(80),
  authMode: z.nativeEnum(RouterLinkAuthMode),
  routerIds: z.array(z.string().uuid()).min(1).max(50),
  linkQuotaMb: linkQuotaMb.nullish(),
});
export type CreateRouterLinkDto = z.infer<typeof createRouterLinkSchema>;

export const setLinkQuotaSchema = z.object({
  linkQuotaMb: linkQuotaMb.nullable(),
});
export type SetLinkQuotaDto = z.infer<typeof setLinkQuotaSchema>;

export const renameRouterLinkSchema = z.object({
  name: z.string().trim().min(1).max(80),
});
export type RenameRouterLinkDto = z.infer<typeof renameRouterLinkSchema>;

export const addMembersSchema = z.object({
  routerIds: z.array(z.string().uuid()).min(1).max(50),
});
export type AddMembersDto = z.infer<typeof addMembersSchema>;

export const setAuthModeSchema = z.object({
  authMode: z.nativeEnum(RouterLinkAuthMode),
});
export type SetAuthModeDto = z.infer<typeof setAuthModeSchema>;
