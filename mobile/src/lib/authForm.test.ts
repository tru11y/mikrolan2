// node --test --experimental-strip-types src/lib/authForm.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authFormBlockers, canSubmitAuth, filterCountries, type AuthFormValues } from './authForm.ts';

function values(over: Partial<AuthFormValues> = {}): AuthFormValues {
  return { email: 'a@b.ci', password: 'motdepasse', tenantName: 'Mon ISP', acceptedLegal: true, ...over };
}

test('connexion : e-mail et mot de passe non vides suffisent', () => {
  assert.equal(canSubmitAuth('login', values({ password: 'x', tenantName: '', acceptedLegal: false })), true);
  assert.deepEqual(authFormBlockers('login', values({ email: 'a@b' })), ['email']);
  assert.deepEqual(authFormBlockers('login', values({ password: '' })), ['password']);
});

test("connexion : le nom d'organisation et le consentement ne sont pas demandés", () => {
  assert.deepEqual(authFormBlockers('login', values({ tenantName: '', acceptedLegal: false })), []);
});

test('inscription : organisation, e-mail, 10 caractères et consentement', () => {
  assert.equal(canSubmitAuth('signup', values()), true);
  assert.deepEqual(authFormBlockers('signup', values({ password: 'court' })), ['password']);
  assert.deepEqual(authFormBlockers('signup', values({ tenantName: ' A ' })), ['orgName']);
  assert.deepEqual(authFormBlockers('signup', values({ acceptedLegal: false })), ['legal']);
});

test('inscription : les manques sont listés dans l’ordre de l’écran', () => {
  assert.deepEqual(authFormBlockers('signup', { email: '', password: '', tenantName: '', acceptedLegal: false }), [
    'orgName',
    'email',
    'password',
    'legal',
  ]);
});

const COUNTRIES = [
  { code: 'CI', name: "Côte d'Ivoire" },
  { code: 'SN', name: 'Sénégal' },
  { code: 'ML', name: 'Mali' },
];

test('recherche de pays : insensible à la casse et aux accents', () => {
  assert.deepEqual(
    filterCountries(COUNTRIES, 'cote').map((c) => c.code),
    ['CI'],
  );
  assert.deepEqual(
    filterCountries(COUNTRIES, 'SENE').map((c) => c.code),
    ['SN'],
  );
  assert.deepEqual(
    filterCountries(COUNTRIES, 'ml').map((c) => c.code),
    ['ML'],
  );
});

test('recherche de pays : requête vide rend la liste entière', () => {
  assert.equal(filterCountries(COUNTRIES, '   ').length, 3);
  assert.equal(filterCountries(COUNTRIES, 'zzz').length, 0);
});
