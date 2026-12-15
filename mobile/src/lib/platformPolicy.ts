// Règles produit qui dépendent de la plateforme. Pur (l'OS et la distribution sont passés en
// arguments) pour `node --test`.

/**
 * Mises à jour par APK hébergé (`/releases/latest`, écran de téléchargement). Sur iOS, l'App Store
 * s'en charge. Sur le build Google Play (`distribution === 'play'`) les mises à jour hors-store sont
 * interdites : c'est Play qui met à jour l'app.
 */
export function usesApkReleases(os: string, distribution = 'direct'): boolean {
  return distribution !== 'play' && os !== 'ios';
}

/**
 * Vente de l'abonnement dans l'app (grille de prix, paiement SasPay). Interdite sur iOS
 * (App Store 3.1.1) et sur le build Google Play (`distribution === 'play'`, Play Billing obligatoire
 * pour le numérique) : l'app n'y affiche que l'état de l'abonnement, sans prix ni lien d'achat.
 */
export function canPurchaseInApp(os: string, distribution = 'direct'): boolean {
  return distribution !== 'play' && os !== 'ios';
}

/** Connexion Google : iOS exige son propre client OAuth, sans lui le bouton est masqué. */
export function googleSignInAvailable(os: string, ids: { web?: string; ios?: string }): boolean {
  return Boolean(ids.web) && (os !== 'ios' || Boolean(ids.ios));
}
