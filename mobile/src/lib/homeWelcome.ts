/** « Bonjour » jusqu'à 18 h, « Bonsoir » ensuite (usage courant en Afrique francophone). */
export function greetingKey(hour: number): 'home.greetingMorning' | 'home.greetingEvening' {
  return hour < 18 ? 'home.greetingMorning' : 'home.greetingEvening';
}

/** Prénom à afficher : le premier mot du nom de la personne, sinon de la boutique. */
export function firstName(userName: string | null | undefined, tenantName: string | null | undefined): string {
  const source = (userName ?? '').trim() || (tenantName ?? '').trim();
  return source.split(/\s+/)[0] ?? '';
}

export type StartStep = { key: 'router' | 'plan' | 'sale'; done: boolean };

/** Les trois étapes « Bien démarrer », dans l'ordre où on les fait. */
export function startSteps(input: { routers: number; plans: number; hasSale: boolean }): StartStep[] {
  return [
    { key: 'router', done: input.routers > 0 },
    { key: 'plan', done: input.plans > 0 },
    { key: 'sale', done: input.hasSale },
  ];
}

/** Code tronqué pour l'accueil : assez pour le reconnaître, pas assez pour le revendre. */
export function shortCode(code: string): string {
  return code.length > 6 ? `${code.slice(0, 6)}…` : code;
}

export type Ago = { kind: 'now' } | { kind: 'min' | 'h'; count: number } | { kind: 'time' };

/** Ancienneté d'une vente : récente en minutes/heures, au-delà de 12 h on affiche l'heure. */
export function ago(iso: string, now: number): Ago {
  const minutes = Math.floor((now - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return { kind: 'now' };
  if (minutes < 60) return { kind: 'min', count: minutes };
  if (minutes < 12 * 60) return { kind: 'h', count: Math.floor(minutes / 60) };
  return { kind: 'time' };
}

/** 24 cases de ventes, une par heure, à partir de la liste partielle du serveur. */
export function hourlySales(peaks: readonly { hour: number; sales: number }[]): number[] {
  const out = new Array<number>(24).fill(0);
  for (const p of peaks) if (p.hour >= 0 && p.hour < 24) out[p.hour] += p.sales;
  return out;
}
