// Règles produit qui dépendent de la plateforme. Pur (l'OS est passé en argument) pour `node --test`.

/** Mises à jour par APK hébergé (`/releases/latest`, écran de téléchargement). Sur iOS, l'App Store s'en charge. */
export function usesApkReleases(os: string): boolean {
  return os !== 'ios';
}

/** Connexion Google : iOS exige son propre client OAuth, sans lui le bouton est masqué. */
export function googleSignInAvailable(os: string, ids: { web?: string; ios?: string }): boolean {
  return Boolean(ids.web) && (os !== 'ios' || Boolean(ids.ios));
}
