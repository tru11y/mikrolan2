import { removeHotspotUserByName } from './hotspot.ops';

const client = (rows: Array<Record<string, string>>, remove: () => Promise<unknown> = async () => []) => {
  const command = jest.fn(async (words: string[]) => (words[0]!.endsWith('/print') ? rows : remove()));
  return { command };
};

describe('removeHotspotUserByName', () => {
  it('ne retire que l’utilisateur portant exactement ce nom', async () => {
    const c = client([{ '.id': '*1', name: 'AUTRE' }, { '.id': '*2', name: 'ABC' }]);
    await removeHotspotUserByName(c as never, 'ABC');
    expect(c.command.mock.calls.map(([w]) => w)).toEqual([
      ['/ip/hotspot/user/print', '=.proplist=.id,name', '?name=ABC'],
      ['/ip/hotspot/user/remove', '=.id=*2'],
    ]);
  });

  it('utilisateur absent : aucune suppression', async () => {
    const c = client([]);
    await removeHotspotUserByName(c as never, 'ABC');
    expect(c.command).toHaveBeenCalledTimes(1);
  });

  it('disparu entre la lecture et le retrait : ignoré', async () => {
    const c = client([{ '.id': '*2', name: 'ABC' }], async () => { throw new Error('no such item'); });
    await expect(removeHotspotUserByName(c as never, 'ABC')).resolves.toBeUndefined();
  });

  it('autre refus du routeur : remonté', async () => {
    const c = client([{ '.id': '*2', name: 'ABC' }], async () => { throw new Error('not enough permissions'); });
    await expect(removeHotspotUserByName(c as never, 'ABC')).rejects.toThrow('not enough permissions');
  });
});
