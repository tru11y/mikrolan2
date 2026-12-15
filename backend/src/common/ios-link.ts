export const IOS_TESTFLIGHT_KEY = 'ios_testflight_url';

const ALLOWED_HOSTS = new Set(['testflight.apple.com', 'apps.apple.com']);

/**
 * URL de distribution iPhone saisie par le super admin → lien validé, ou `null`.
 * Restreint à TestFlight / App Store en HTTPS : la page de téléchargement publie ce lien tel quel,
 * un hôte arbitraire serait une redirection ouverte vers n'importe quel site.
 */
export function iosDistributionLink(raw: string | null | undefined): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !ALLOWED_HOSTS.has(url.hostname)) return null;
  return url.toString();
}
