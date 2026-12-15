export const LAST_BATCH_KEY = 'mikrolan_last_batch';

export type LastBatchFormat = 'screen' | 'pdf';

/** What "Refaire le dernier lot" replays. Never holds a ticket code. */
export type LastBatch = {
  routerId: string;
  planId: string;
  quantity: number;
  format: LastBatchFormat;
};

const MAX_QUANTITY = 500;

export function parseLastBatch(raw: string | null | undefined): LastBatch | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  if (typeof o.routerId !== 'string' || !o.routerId) return null;
  if (typeof o.planId !== 'string' || !o.planId) return null;
  if (typeof o.quantity !== 'number' || !Number.isInteger(o.quantity)) return null;
  if (o.quantity < 1 || o.quantity > MAX_QUANTITY) return null;
  if (o.format !== 'screen' && o.format !== 'pdf') return null;
  return { routerId: o.routerId, planId: o.planId, quantity: o.quantity, format: o.format };
}

export function serializeLastBatch(b: LastBatch): string {
  return JSON.stringify({ routerId: b.routerId, planId: b.planId, quantity: b.quantity, format: b.format });
}
