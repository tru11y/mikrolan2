// Gardes statiques : suppression d'un compte Google/Apple et purge du cache à la déconnexion.
//   node --test --experimental-strip-types src/lib/accountSession.static.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
const account = read('app/(tabs)/account.tsx');
const provider = read('src/providers/auth-provider.tsx');
const api = read('src/lib/api.ts');

test('api.deleteAccount accepte les preuves Google et Apple (nonce compris)', () => {
  const sig = /async deleteAccount\(opts: \{([^}]*)\}/.exec(api)?.[1] ?? '';
  for (const field of ['password', 'googleIdToken', 'appleIdentityToken', 'appleNonce']) {
    assert.ok(new RegExp(`\\b${field}\\?: string`).test(sig), field);
  }
});

test('compte sans mot de passe : suppression par ré-authentification Google ou Apple', () => {
  assert.ok(/googleIdToken: idToken/.test(account));
  assert.ok(/appleIdentityToken: credential\.identityToken, appleNonce: nonce/.test(account));
  assert.ok(/reauthenticateWithGoogle\(\)/.test(account));
  // Confirmation explicite avant de lancer la ré-authentification.
  assert.ok(/onPress=\{\(\) => setConfirmDeleteWith\('google'\)\}/.test(account));
  assert.ok(/onConfirm=\{deleteWithProvider\}/.test(account));
});

test('suppression : erreur EMAIL_NOT_VERIFIED toujours gérée, déconnexion après succès', () => {
  assert.ok(/errorCode === 'EMAIL_NOT_VERIFIED'/.test(account));
  assert.ok(/await api\.auth\.deleteAccount\(proof\);\s*await logout\(\);/.test(account));
});

test('ré-authentification Google : la réponse ne déclenche pas de connexion', () => {
  const effect = /useEffect\(\(\) => \{\s*if \(!googleResponse\) return;([\s\S]*?)\}, \[googleResponse\]\);/.exec(provider)?.[1] ?? '';
  const reauthIdx = effect.indexOf('googleReauthRef.current');
  const loginIdx = effect.indexOf('googleLogin(');
  assert.ok(reauthIdx >= 0 && loginIdx > reauthIdx);
  assert.ok(/resolveReauth\([\s\S]*?\);\s*return;/.test(effect));
});

test('déconnexion et session perdue vident le cache React Query', () => {
  const logout = /async function logout\(\): Promise<void> \{([\s\S]*?)\n  \}\n/.exec(provider)?.[1] ?? '';
  assert.ok(/finally \{[\s\S]*queryClient\.clear\(\);/.test(logout));
  assert.ok(/onUnauthorized: \(\) => \{\s*queryClient\.clear\(\);/.test(provider));
});
