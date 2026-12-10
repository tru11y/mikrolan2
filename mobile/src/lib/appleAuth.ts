import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';

export interface AppleCredential {
  identityToken: string;
  /** Nonce brut, à envoyer au serveur : il le hache et le compare au claim du jeton. */
  nonce: string;
  fullName?: string;
}

/**
 * Ouvre la feuille « Se connecter avec Apple ». Apple recopie tel quel le nonce reçu dans le
 * jeton : on lui passe donc le SHA-256 du nonce, et le serveur vérifie sha256(nonce brut).
 * Retourne `null` si l'utilisateur annule.
 */
export async function requestAppleCredential(): Promise<AppleCredential | null> {
  const nonce = Crypto.randomUUID();
  const hashedNonce = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, nonce);
  try {
    const credential = await AppleAuthentication.signInAsync({
      requestedScopes: [
        AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
        AppleAuthentication.AppleAuthenticationScope.EMAIL,
      ],
      nonce: hashedNonce,
    });
    if (!credential.identityToken) return null;
    const fullName = credential.fullName
      ? [credential.fullName.givenName, credential.fullName.familyName].filter(Boolean).join(' ')
      : '';
    return { identityToken: credential.identityToken, nonce, fullName: fullName || undefined };
  } catch (e) {
    if ((e as { code?: string } | null)?.code === 'ERR_REQUEST_CANCELED') return null;
    throw e;
  }
}
