export type PlanSale = { planId: string; name: string; salesCount: number };

export type PlanSlice = {
  key: string;
  name: string;
  count: number;
  /** Rounded share of all tickets, 0–100. */
  percent: number;
  /** Categorical slot, or null for the folded "others" slice. */
  colorSlot: number | null;
};

/** Six slots pass the colour-blindness checks; a seventh plan folds into "others". */
export const MAX_SLICES = 6;

/**
 * Slices for the tickets-per-plan chart: largest first, planless sales dropped,
 * the tail folded into one "others" slice. A plan keeps the same colour whatever
 * the period, because its slot follows its id, not its rank.
 */
export function buildPlanSlices(plans: readonly PlanSale[], othersLabel: string): PlanSlice[] {
  const sold = plans.filter((p) => p.salesCount > 0);
  const total = sold.reduce((s, p) => s + p.salesCount, 0);
  if (!total) return [];

  const slotOf = new Map(
    [...sold].sort((a, b) => (a.planId < b.planId ? -1 : a.planId > b.planId ? 1 : 0)).map((p, i) => [p.planId, i]),
  );
  const ranked = [...sold].sort((a, b) => b.salesCount - a.salesCount);
  const fold = ranked.length > MAX_SLICES;
  const kept = fold ? ranked.slice(0, MAX_SLICES - 1) : ranked;
  const pct = (n: number) => Math.round((n / total) * 100);

  const slices: PlanSlice[] = kept.map((p) => ({
    key: p.planId,
    name: p.name,
    count: p.salesCount,
    percent: pct(p.salesCount),
    colorSlot: (slotOf.get(p.planId) ?? 0) % MAX_SLICES,
  }));
  if (fold) {
    const rest = ranked.slice(MAX_SLICES - 1).reduce((s, p) => s + p.salesCount, 0);
    slices.push({ key: '__others__', name: othersLabel, count: rest, percent: pct(rest), colorSlot: null });
  }
  return slices;
}
