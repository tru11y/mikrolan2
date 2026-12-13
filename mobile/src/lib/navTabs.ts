export type NavTabKey = 'home' | 'tickets' | 'routers' | 'report' | 'account';

// Screens still pass the keys of the former bars. Router screens (dashboard,
// settings, sessions, hotspot…) passed 'index' for "router home": outside the
// Tabs navigator that now means the Routers tab, not the app's home.
const BY_ACTIVE: Record<string, NavTabKey> = {
  tickets: 'tickets',
  fichiers: 'tickets',
  routeurs: 'routers',
  plans: 'routers',
  rapport: 'report',
  account: 'account',
};

export function resolveNavTab(active: string | undefined, inTabs: boolean): NavTabKey | undefined {
  if (!active) return undefined;
  if (active === 'index') return inTabs ? 'home' : 'routers';
  return BY_ACTIVE[active];
}
