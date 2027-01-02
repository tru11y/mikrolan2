import { cutHotspotUser } from './hotspot.ops';
import type { ApiRow, RouterOsApiClient } from './routeros-api.client';

function makeClient(handler: (words: string[]) => ApiRow[]) {
  const calls: string[] = [];
  const command = jest.fn(async (words: string[]) => {
    calls.push(words[0]!);
    return handler(words);
  });
  return { client: { command } as unknown as RouterOsApiClient, calls };
}

const rows = (words: string[]): ApiRow[] => {
  if (words[0] === '/ip/hotspot/user/print') return [{ '.id': '*5', name: 'ABC' }];
  return words[0]!.endsWith('/print') ? [{ '.id': '*1', user: 'ABC' }, { '.id': '*2', user: 'ABC' }] : [];
};

describe('cutHotspotUser', () => {
  it('retire l’utilisateur, puis toutes ses sessions, puis ses cookies', async () => {
    const { client, calls } = makeClient(rows);
    await cutHotspotUser(client, 'ABC', '*9');
    expect(calls).toEqual([
      '/ip/hotspot/user/print',
      '/ip/hotspot/user/remove',
      '/ip/hotspot/active/print',
      '/ip/hotspot/active/remove',
      '/ip/hotspot/active/remove',
      '/ip/hotspot/cookie/print',
      '/ip/hotspot/cookie/remove',
      '/ip/hotspot/cookie/remove',
    ]);
  });

  it('ne supprime jamais par le `.id` mémorisé, réattribuable à un autre client', async () => {
    const { client } = makeClient(rows);
    await cutHotspotUser(client, 'ABC', '*9');
    const command = client.command as jest.Mock;
    expect(command).toHaveBeenCalledWith(['/ip/hotspot/user/remove', '=.id=*5']);
    expect(command).not.toHaveBeenCalledWith(['/ip/hotspot/user/remove', '=.id=*9']);
  });

  it('utilisateur ou session déjà partis : la coupure continue', async () => {
    const { client, calls } = makeClient((words) => {
      if (words[0]!.endsWith('/remove')) throw new Error('no such item');
      return rows(words);
    });
    await expect(cutHotspotUser(client, 'ABC', '*9')).resolves.toBeUndefined();
    expect(calls.filter((c) => c === '/ip/hotspot/active/remove')).toHaveLength(2);
  });

  it('un cookie déjà parti n’empêche pas de retirer les suivants', async () => {
    const { client, calls } = makeClient((words) => {
      if (words[0] === '/ip/hotspot/cookie/remove' && words[1] === '=.id=*1') throw new Error('no such item');
      return rows(words);
    });
    await cutHotspotUser(client, 'ABC', '*9');
    expect(calls.filter((c) => c === '/ip/hotspot/cookie/remove')).toHaveLength(2);
  });

  it('sans `.id` mémorisé : l’utilisateur est quand même retiré par son nom', async () => {
    const { client } = makeClient(rows);
    await cutHotspotUser(client, 'ABC', null);
    expect(client.command as jest.Mock).toHaveBeenCalledWith(['/ip/hotspot/user/remove', '=.id=*5']);
  });

  it('session impossible à retirer : l’erreur remonte', async () => {
    const { client } = makeClient((words) => {
      if (words[0] === '/ip/hotspot/active/remove') throw new Error('timeout');
      return rows(words);
    });
    await expect(cutHotspotUser(client, 'ABC', null)).rejects.toThrow('timeout');
  });
});
