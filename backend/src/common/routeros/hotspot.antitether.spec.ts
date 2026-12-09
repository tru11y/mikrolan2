import { setInternetSharingBlocked } from './hotspot.ops';
import type { ApiRow, RouterOsApiClient } from './routeros-api.client';

const COMMENT = 'mikrolan-antitether';

/**
 * Client simulé : répond au print du firewall avec `filterRows`, au print du
 * hotspot avec un serveur `mikrolan` lié à `bridge-hs`, et enregistre les
 * commandes add/remove pour vérifier l'idempotence PAR règle.
 */
function makeClient(filterRows: ApiRow[]) {
  const adds: string[][] = [];
  const removes: string[][] = [];
  const command = jest.fn(async (words: string[]): Promise<ApiRow[]> => {
    const path = words[0];
    if (path === '/ip/firewall/filter/print') return filterRows;
    if (path === '/ip/hotspot/print') return [{ '.id': '*s', name: 'mikrolan', interface: 'bridge-hs' }];
    if (path === '/ip/firewall/filter/add') adds.push(words);
    if (path === '/ip/firewall/filter/remove') removes.push(words);
    return [];
  });
  return { client: { command } as unknown as RouterOsApiClient, adds, removes };
}

const ttlOf = (addWords: string[]): string | undefined =>
  addWords.find((w) => w.startsWith('=ttl='))?.slice('=ttl='.length);

describe('setInternetSharingBlocked — idempotence par règle', () => {
  it('aucune règle présente : pose les deux (equal:63 + equal:127)', async () => {
    const { client, adds } = makeClient([]);
    await setInternetSharingBlocked(client, true);
    expect(adds.map(ttlOf).sort()).toEqual(['equal:127', 'equal:63']);
  });

  it('échec partiel (seul equal:63 posé) : recrée UNIQUEMENT equal:127', async () => {
    const { client, adds } = makeClient([{ '.id': '*1', comment: COMMENT, ttl: 'equal:63' }]);
    await setInternetSharingBlocked(client, true);
    expect(adds.map(ttlOf)).toEqual(['equal:127']);
  });

  it('les deux règles présentes : aucune écriture (idempotent)', async () => {
    const { client, adds } = makeClient([
      { '.id': '*1', comment: COMMENT, ttl: 'equal:63' },
      { '.id': '*2', comment: COMMENT, ttl: 'equal:127' },
    ]);
    await setInternetSharingBlocked(client, true);
    expect(adds).toHaveLength(0);
  });

  it('déblocage : supprime toutes nos règles, ignore celles des autres', async () => {
    const { client, removes } = makeClient([
      { '.id': '*1', comment: COMMENT, ttl: 'equal:63' },
      { '.id': '*2', comment: COMMENT, ttl: 'equal:127' },
      { '.id': '*9', comment: 'autre-regle', ttl: 'equal:63' },
    ]);
    await setInternetSharingBlocked(client, false);
    const removedIds = removes.map((w) => w.find((x) => x.startsWith('=.id='))?.slice('=.id='.length));
    expect(removedIds.sort()).toEqual(['*1', '*2']);
  });
});
