export type DayGroup<T> = { day: 'today' | 'yesterday' | 'older'; date: Date; items: T[] };

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Regroupe par jour local (aujourd'hui, hier, puis un groupe par date), dans l'ordre reçu. */
export function groupByDay<T extends { createdAt: string }>(items: readonly T[], now: Date): DayGroup<T>[] {
  const today = startOfDay(now);
  const yesterday = today - 86_400_000;
  const groups: DayGroup<T>[] = [];
  for (const item of items) {
    const date = new Date(item.createdAt);
    const start = startOfDay(date);
    const last = groups[groups.length - 1];
    if (last && startOfDay(last.date) === start) {
      last.items.push(item);
      continue;
    }
    const day = start === today ? 'today' : start === yesterday ? 'yesterday' : 'older';
    groups.push({ day, date, items: [item] });
  }
  return groups;
}

/** Corps sur une ligne : sans la date déjà affichée à part, lignes jointes par « · ». */
export function oneLineBody(body: string): string {
  return body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\d{2}\/\d{2}\/\d{2}/.test(l))
    .join(' · ');
}
