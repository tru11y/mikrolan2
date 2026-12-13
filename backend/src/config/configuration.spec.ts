import { validateEnv } from './configuration';

const base = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
  JWT_ACCESS_SECRET: 'kJ8x2Qp7mWz4Tc1Rv6Ns3Lh9Bd5Fg0Ya',
  ROUTER_CRED_KEY: 'b2eae89fc5a4dd29d231c736af39c665fe08a5ece1c052afa0588ff375fafd41',
  RADIUS_INTERNAL_TOKEN: 'prod-radius-shared-secret',
  SMTP_HOST: 'smtp-relay.brevo.com',
  ALERT_EMAIL: 'ops@mikrolan.net',
};

describe('validateEnv (production)', () => {
  it('accepte une config valide', () => {
    expect(validateEnv(base).NODE_ENV).toBe('production');
  });
  it('refuse un RADIUS_INTERNAL_TOKEN vide quand RADIUS_ENABLED en production', () => {
    expect(() =>
      validateEnv({ ...base, RADIUS_ENABLED: 'true', RADIUS_INTERNAL_TOKEN: '' }),
    ).toThrow(/RADIUS_INTERNAL_TOKEN/);
  });
  it('tolère un RADIUS_INTERNAL_TOKEN vide quand le module est dark (RADIUS_ENABLED absent)', () => {
    expect(() => validateEnv({ ...base, RADIUS_INTERNAL_TOKEN: '' })).not.toThrow();
  });
  it('refuse le secret JWT d\'exemple', () => {
    expect(() =>
      validateEnv({ ...base, JWT_ACCESS_SECRET: 'change-me-access-32-chars-minimum-secret' }),
    ).toThrow(/JWT_ACCESS_SECRET/);
  });
  it('refuse la clé routeur à zéros', () => {
    expect(() => validateEnv({ ...base, ROUTER_CRED_KEY: '0'.repeat(64) })).toThrow(/ROUTER_CRED_KEY/);
  });
  it('refuse une clé routeur à motif trivial répété (faible entropie)', () => {
    expect(() => validateEnv({ ...base, ROUTER_CRED_KEY: 'ab'.repeat(32) })).toThrow(/ROUTER_CRED_KEY/);
  });
  it('refuse un secret JWT à caractère unique répété (faible entropie)', () => {
    expect(() => validateEnv({ ...base, JWT_ACCESS_SECRET: 'x'.repeat(40) })).toThrow(/JWT_ACCESS_SECRET/);
  });
  it('déclare TENANT_EXPORT_DIR avec un défaut relatif writable', () => {
    expect(validateEnv(base).TENANT_EXPORT_DIR).toBe('./exports');
  });
  it('refuse SASPAY_WEBHOOK_SECRET vide quand SASPAY_ENABLED en production (regression audit-p2 env)', () => {
    expect(() =>
      validateEnv({ ...base, SASPAY_ENABLED: 'true', SASPAY_API_KEY: 'sk_live_x', SASPAY_WEBHOOK_SECRET: '' }),
    ).toThrow(/SASPAY_WEBHOOK_SECRET/);
  });
  it('refuse SASPAY_API_KEY vide quand SASPAY_ENABLED (regression audit-p2 env)', () => {
    expect(() =>
      validateEnv({ ...base, SASPAY_ENABLED: 'true', SASPAY_API_KEY: '', SASPAY_WEBHOOK_SECRET: 'whsec_x' }),
    ).toThrow(/SASPAY_API_KEY/);
  });
  it('tolère SasPay off sans secret (module non activé) (regression audit-p2 env)', () => {
    expect(() => validateEnv({ ...base, SASPAY_WEBHOOK_SECRET: '' })).not.toThrow();
  });
  it('refuse WG_SERVER_PUBLIC_KEY / VPS_PUBLIC_IP vides quand WG_ENABLED (regression audit-p2 env)', () => {
    expect(() =>
      validateEnv({ ...base, WG_ENABLED: 'true', WG_SERVER_PUBLIC_KEY: '', VPS_PUBLIC_IP: '' }),
    ).toThrow(/WG_SERVER_PUBLIC_KEY/);
  });

  it('tolère les valeurs d\'exemple hors production', () => {
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'development', ROUTER_CRED_KEY: '0'.repeat(64) }),
    ).not.toThrow();
  });
  it('refuse un SMTP_HOST vide en production', () => {
    expect(() => validateEnv({ ...base, SMTP_HOST: '' })).toThrow(/SMTP_HOST/);
  });
  it('refuse un ALERT_EMAIL vide en production', () => {
    expect(() => validateEnv({ ...base, ALERT_EMAIL: '' })).toThrow(/ALERT_EMAIL/);
  });
  it('tolère SMTP_HOST et ALERT_EMAIL vides hors production', () => {
    expect(() =>
      validateEnv({ ...base, NODE_ENV: 'development', SMTP_HOST: '', ALERT_EMAIL: '' }),
    ).not.toThrow();
  });
});
