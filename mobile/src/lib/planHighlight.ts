/** Forfait le plus vendu sur la période, s'il se détache vraiment du suivant. */
export function bestSellerId(
  sales: readonly { planId: string; salesCount: number }[],
  knownPlanIds: readonly string[],
): string | null {
  const ranked = sales
    .filter((s) => knownPlanIds.includes(s.planId) && s.salesCount > 0)
    .sort((a, b) => b.salesCount - a.salesCount);
  const [first, second] = ranked;
  if (!first) return null;
  if (second && second.salesCount === first.salesCount) return null;
  return first.planId;
}
