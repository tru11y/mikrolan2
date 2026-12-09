import { removeHotspotActiveByUser } from './hotspot.ops';
import type { ApiRow, RouterOsApiClient } from './routeros-api.client';

function makeClient(script: Record<number, ApiRow[]>) {
  const calls: string[][] = [];
  let i = 0;
  const command = jest.fn(async (words: string[]) => {
    calls.push(words);
    const res = script[i] ?? [];
    i += 1;
    return res;
  });
  return { client: { command } as unknown as RouterOsApiClient, calls };
}

describe('removeHotspotActiveByUser (API RouterOS /ip/hotspot/active/remove)', () => {
  it('retire la session active trouvée pour le user (print filtré → remove par .id)', async () => {
    const { client, calls } = makeClient({
      0: [{ '.id': '*5', user: 'ABC123' }],
    });
    const removed = await removeHotspotActiveByUser(client, 'ABC123');
    expect(removed).toBe(1);
    expect(calls[0]).toEqual([
      '/ip/hotspot/active/print',
      '=.proplist=.id,user',
      '?user=ABC123',
    ]);
    expect(calls[1]).toEqual(['/ip/hotspot/active/remove', '=.id=*5']);
  });

  it('idempotent : aucune session active → 0 remove, pas d’erreur', async () => {
    const { client, calls } = makeClient({ 0: [] });
    const removed = await removeHotspotActiveByUser(client, 'ABC123');
    expect(removed).toBe(0);
    expect(calls.some((c) => c[0] === '/ip/hotspot/active/remove')).toBe(false);
  });

  it('retire plusieurs sessions (multi-appareils) et ignore un autre user mal filtré', async () => {
    const { client, calls } = makeClient({
      0: [
        { '.id': '*1', user: 'ABC123' },
        { '.id': '*2', user: 'ABC123' },
        { '.id': '*3', user: 'OTHER' },
      ],
    });
    const removed = await removeHotspotActiveByUser(client, 'ABC123');
    expect(removed).toBe(2);
    const removes = calls.filter((c) => c[0] === '/ip/hotspot/active/remove');
    expect(removes).toEqual([
      ['/ip/hotspot/active/remove', '=.id=*1'],
      ['/ip/hotspot/active/remove', '=.id=*2'],
    ]);
  });
});
