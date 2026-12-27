/**
 * Regroupement des réglages d'un routeur.
 *
 * L'écran présentait dix entrées dans une seule liste : la configuration du
 * hotspot, les outils techniques réservés aux abonnés, et le redémarrage —
 * destructif — à un doigt de « Tickets ». Le classement est ici, pur et testé,
 * pour que l'écran ne fasse que l'afficher.
 */

export type RouterSettingsSectionKey = 'hotspot' | 'remote' | 'sensitive';

const SECTION_ORDER: RouterSettingsSectionKey[] = ['hotspot', 'remote', 'sensitive'];

const SECTION_BY_ID: Record<string, RouterSettingsSectionKey> = {
  lan_credentials: 'hotspot',
  anti_tethering: 'hotspot',
  dns_name: 'hotspot',
  ip_bindings: 'hotspot',
  users: 'hotspot',
  ticket_template: 'hotspot',
  webfig: 'remote',
  ssh: 'remote',
  winbox: 'remote',
  reboot: 'sensitive',
};

/** Section d'une entrée ; une entrée inconnue reste dans le hotspot, jamais dans la zone sensible. */
export function sectionOfSetting(id: string): RouterSettingsSectionKey {
  return SECTION_BY_ID[id] ?? 'hotspot';
}

export type RouterSettingsSection<T> = {
  key: RouterSettingsSectionKey;
  items: T[];
};

/** Groupe les entrées dans l'ordre des sections, en omettant les sections vides. */
export function groupRouterSettings<T extends { id: string }>(items: T[]): RouterSettingsSection<T>[] {
  return SECTION_ORDER.map((key) => ({
    key,
    items: items.filter((item) => sectionOfSetting(item.id) === key),
  })).filter((section) => section.items.length > 0);
}
