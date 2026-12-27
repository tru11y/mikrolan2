import { acceptLegalSchema, signupSchema } from './dto/auth.schemas';

/**
 * Non-régression : les applications déjà publiées envoient `termsVersion` et
 * `privacyVersion` sans `regulatoryAttestation`. Refuser ces requêtes rendait
 * l'inscription impossible depuis toute APK installée, et enfermait les comptes
 * existants sur l'écran de consentement, dont la seule sortie appelle
 * `/auth/legal-consent` — lui aussi refusé. Les deux schémas doivent rester
 * tolérants à l'absence de l'attestation.
 */
describe('compatibilité des clients publiés avant l’attestation', () => {
  const credentials = {
    tenantName: 'Kiosque Test',
    email: 'test@example.com',
    password: 'motdepasse-assez-long',
  };

  it('accepte une inscription sans attestation (client publié)', () => {
    const parsed = signupSchema.safeParse({
      ...credentials,
      termsVersion: '2026-12-15',
      privacyVersion: '2026-12-15',
    });
    expect(parsed.success).toBe(true);
  });

  it('accepte une inscription avec attestation (client à jour)', () => {
    const parsed = signupSchema.safeParse({
      ...credentials,
      termsVersion: '2026-12-15',
      privacyVersion: '2026-12-15',
      regulatoryAttestation: true,
    });
    expect(parsed.success).toBe(true);
  });

  it('accepte une inscription sans aucun champ légal (APK la plus ancienne)', () => {
    expect(signupSchema.safeParse(credentials).success).toBe(true);
  });

  it('refuse une version de texte isolée', () => {
    const parsed = signupSchema.safeParse({ ...credentials, termsVersion: '2026-12-15' });
    expect(parsed.success).toBe(false);
  });

  it('refuse une attestation explicitement décochée', () => {
    const parsed = signupSchema.safeParse({
      ...credentials,
      termsVersion: '2026-12-15',
      privacyVersion: '2026-12-15',
      regulatoryAttestation: false,
    });
    expect(parsed.success).toBe(false);
  });

  it('accepte un consentement sans attestation : sinon le client publié est enfermé', () => {
    const parsed = acceptLegalSchema.safeParse({
      termsVersion: '2026-12-15',
      privacyVersion: '2026-12-15',
    });
    expect(parsed.success).toBe(true);
  });

  it('refuse un consentement dont l’attestation est décochée', () => {
    const parsed = acceptLegalSchema.safeParse({
      termsVersion: '2026-12-15',
      privacyVersion: '2026-12-15',
      regulatoryAttestation: false,
    });
    expect(parsed.success).toBe(false);
  });
});
