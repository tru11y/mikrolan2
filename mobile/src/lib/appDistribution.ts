// Canal de distribution du build courant. Piloté par `EXPO_PUBLIC_DISTRIBUTION` (voir `eas.json`).
// `play` = build Google Play (pas de MAJ APK hors-store, pas de vente in-app). `direct` = APK
// distribué hors store (défaut).

export type Distribution = 'direct' | 'play';

/** Pur et testable : résout une valeur brute en canal connu, défaut `direct`. */
export function resolveDistribution(raw: string | undefined): Distribution {
  return raw?.trim() === 'play' ? 'play' : 'direct';
}

/** Canal résolu une fois au chargement, depuis l'environnement de build. */
export const DISTRIBUTION: Distribution = resolveDistribution(process.env.EXPO_PUBLIC_DISTRIBUTION);
