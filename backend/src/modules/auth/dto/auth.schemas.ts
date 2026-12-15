import { z } from 'zod';

// Versions des textes que l'utilisateur dit avoir lues — le serveur refuse
// toute version qui n'est plus la version publiée (preuve d'un consentement éclairé).
// `regulatoryAttestation` : déclaration distincte de l'acceptation des CGU — l'utilisateur
// atteste détenir les autorisations exigées par la réglementation de son pays d'exploitation.
// Littéral `true` : une case décochée ne peut pas passer pour une attestation.
const legalAcceptanceShape = {
  termsVersion: z.string().min(1).max(32),
  privacyVersion: z.string().min(1).max(32),
  regulatoryAttestation: z.literal(true),
};

// Transitoire : les APK publiées avant la collecte du consentement n'envoient aucun de ces
// champs ; celles publiées avant l'attestation envoient les deux versions sans
// `regulatoryAttestation`. Les deux cas doivent continuer à fonctionner, sinon toute
// application déjà installée se verrait refuser l'inscription. Les versions vont donc
// ensemble, mais l'attestation reste indépendante : absente, elle est marquée « legacy »
// et redemandée à la première ouverture d'une version qui sait la collecter.
export const signupSchema = z
  .object({
    tenantName: z.string().min(2).max(80),
    email: z.string().email().max(160),
    password: z.string().min(10).max(128),
    country: z.string().trim().min(1).max(80).optional(),
    termsVersion: legalAcceptanceShape.termsVersion.optional(),
    privacyVersion: legalAcceptanceShape.privacyVersion.optional(),
    regulatoryAttestation: legalAcceptanceShape.regulatoryAttestation.optional(),
  })
  .refine((d) => (d.termsVersion === undefined) === (d.privacyVersion === undefined), {
    message: 'termsVersion et privacyVersion vont ensemble.',
  });
export type SignupDto = z.infer<typeof signupSchema>;

// `regulatoryAttestation` optionnelle ici aussi : sans ça, une application publiée avant
// l'attestation resterait bloquée sur l'écran de consentement, sans aucune sortie.
export const acceptLegalSchema = z
  .object({
    ...legalAcceptanceShape,
    regulatoryAttestation: legalAcceptanceShape.regulatoryAttestation.optional(),
  })
  .strict();
export type AcceptLegalDto = z.infer<typeof acceptLegalSchema>;

export const loginSchema = z.object({
  email: z.string().email().max(160),
  password: z.string().min(1).max(128),
  totpCode: z.string().regex(/^\d{6}$/).optional(),
});
export type LoginDto = z.infer<typeof loginSchema>;

export const refreshSchema = z.object({
  refreshToken: z.string().min(20),
});
export type RefreshDto = z.infer<typeof refreshSchema>;

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(100).nullable().optional(),
    country: z.string().trim().min(1).max(80).nullable().optional(),
  })
  .strict();
export type UpdateProfileDto = z.infer<typeof updateProfileSchema>;

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: z.string().min(10).max(128),
  })
  .strict();
export type ChangePasswordDto = z.infer<typeof changePasswordSchema>;

export const verifyPasswordSchema = z
  .object({ password: z.string().min(1).max(128) })
  .strict();
export type VerifyPasswordDto = z.infer<typeof verifyPasswordSchema>;

// Changement d'e-mail (self-serve). Ré-auth par mot de passe + MFA si activée.
// Le code n'ira qu'à la NOUVELLE adresse → prouve son contrôle, l'ancienne boîte
// peut être inaccessible.
export const requestEmailChangeSchema = z
  .object({
    newEmail: z.string().email().max(160),
    password: z.string().min(1).max(128),
    totpCode: z.string().regex(/^\d{6}$/).optional(),
  })
  .strict();
export type RequestEmailChangeDto = z.infer<typeof requestEmailChangeSchema>;

export const confirmEmailChangeSchema = z
  .object({ code: z.string().regex(/^\d{6}$/) })
  .strict();
export type ConfirmEmailChangeDto = z.infer<typeof confirmEmailChangeSchema>;

export const updateNotificationsSchema = z
  .object({
    enabled: z.boolean(),
  })
  .strict();
export type UpdateNotificationsDto = z.infer<typeof updateNotificationsSchema>;

export const registerPushTokenSchema = z
  .object({
    token: z.string().min(10).max(200),
  })
  .strict();
export type RegisterPushTokenDto = z.infer<typeof registerPushTokenSchema>;

export const deleteAccountSchema = z
  .object({
    password: z.string().min(1).max(128).optional(),
    googleIdToken: z.string().min(20).max(4000).optional(),
    appleIdentityToken: z.string().min(20).max(4000).optional(),
    appleNonce: z.string().min(1).max(200).optional(),
    // Requis si la MFA est activée (même contrat que requestEmailChange).
    totpCode: z.string().regex(/^\d{6}$/).optional(),
  })
  .strict()
  .refine(
    (d) => d.password || d.googleIdToken || (d.appleIdentityToken && d.appleNonce),
    { message: 'Mot de passe, token Google ou token Apple (avec nonce) requis.' },
  );
export type DeleteAccountDto = z.infer<typeof deleteAccountSchema>;

export const setPasswordSchema = z
  .object({
    password: z.string().min(10).max(128),
  })
  .strict();
export type SetPasswordDto = z.infer<typeof setPasswordSchema>;

export const requestPasswordResetSchema = z
  .object({
    email: z.string().email().max(160),
  })
  .strict();
export type RequestPasswordResetDto = z.infer<typeof requestPasswordResetSchema>;

export const confirmPasswordResetSchema = z
  .object({
    email: z.string().email().max(160),
    code: z.string().length(6),
    newPassword: z.string().min(10).max(128),
  })
  .strict();
export type ConfirmPasswordResetDto = z.infer<typeof confirmPasswordResetSchema>;

export const verifyEmailSchema = z
  .object({
    email: z.string().email().max(160),
    code: z.string().regex(/^\d{6}$/),
  })
  .strict();
export type VerifyEmailDto = z.infer<typeof verifyEmailSchema>;

export const resendVerificationSchema = z
  .object({
    email: z.string().email().max(160),
  })
  .strict();
export type ResendVerificationDto = z.infer<typeof resendVerificationSchema>;

export const googleOAuthSchema = z
  .object({
    idToken: z.string().min(20).max(4000),
    nonce: z.string().min(1).max(200).optional(),
    totpCode: z.string().regex(/^\d{6}$/).optional(),
  })
  .strict();
export type GoogleOAuthDto = z.infer<typeof googleOAuthSchema>;

export const appleOAuthSchema = z
  .object({
    identityToken: z.string().min(20).max(4000),
    nonce: z.string().min(1).max(200).optional(),
    // Apple ne renvoie le nom qu'au tout premier login — le client doit le transmettre à cette occasion.
    fullName: z.string().min(1).max(200).optional(),
    totpCode: z.string().regex(/^\d{6}$/).optional(),
  })
  .strict();
export type AppleOAuthDto = z.infer<typeof appleOAuthSchema>;

export const mfaCodeSchema = z.object({ code: z.string().regex(/^\d{6}$/) }).strict();
export type MfaCodeDto = z.infer<typeof mfaCodeSchema>;

export const mfaDisableSchema = z
  .object({ code: z.string().regex(/^\d{6}$/), password: z.string().min(1).max(128).optional() })
  .strict();
export type MfaDisableDto = z.infer<typeof mfaDisableSchema>;
