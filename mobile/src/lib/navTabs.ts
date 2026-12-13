export type NavTabKey = 'home' | 'network' | 'sell' | 'sales' | 'account';

// Screens still pass the keys of the former bars. Router screens (dashboard,
// settings, sessions, hotspot…) passed 'index' for "router home": outside the
// Tabs navigator that now means the Network tab, not the app's home.
const BY_ACTIVE: Record<string, NavTabKey> = {
  routeurs: 'network',
  plans: 'network',
  tickets: 'sell',
  rapport: 'sales',
  fichiers: 'sales',
  account: 'account',
};

export function resolveNavTab(active: string | undefined, inTabs: boolean): NavTabKey | undefined {
  if (!active) return undefined;
  if (active === 'index') return inTabs ? 'home' : 'network';
  return BY_ACTIVE[active];
}
